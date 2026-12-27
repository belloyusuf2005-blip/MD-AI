package app.mdai.companion

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Activity
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.text.InputType
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

// Enables notification-free safe/reversible actions (opening apps, links, navigating screens)
// while the app is in the background. Irreversible actions still require tapping a confirmation notification.
class MdaiAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile
        var instance: MdaiAccessibilityService? = null
            private set

        fun isEnabledInSettings(ctx: Context): Boolean {
            val am = ctx.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager ?: return false
            val list = am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
            return list.any {
                val si = it.resolveInfo?.serviceInfo
                si != null && si.packageName == ctx.packageName && si.name == MdaiAccessibilityService::class.java.name
            }
        }

        fun navigate(target: String): Outcome {
            val svc = instance
                ?: return Outcome(false, "Enable MD AI Accessibility in Android Settings to navigate screens")
            val global = when (target) {
                "back" -> GLOBAL_ACTION_BACK
                "home" -> GLOBAL_ACTION_HOME
                "recents" -> GLOBAL_ACTION_RECENTS
                "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
                "quick_settings" -> GLOBAL_ACTION_QUICK_SETTINGS
                else -> return Outcome(false, "Unknown navigation action: $target")
            }
            return if (svc.performGlobalAction(global)) Outcome(true, "Navigated: $target")
            else Outcome(false, "Android did not allow that navigation action")
        }

        // Only invoked after the user explicitly taps an approval notification for WhatsApp auto-send.
        fun clickWhatsAppSend(pkg: String): Boolean {
            val svc = instance ?: return false
            val deadline = System.currentTimeMillis() + 6000L
            while (System.currentTimeMillis() < deadline) {
                try { Thread.sleep(400) } catch (_: InterruptedException) { return false }
                val root = svc.rootInActiveWindow ?: continue
                try {
                    val rootPkg = root.packageName?.toString() ?: ""
                    if (rootPkg == pkg || rootPkg.startsWith("com.whatsapp")) {
                        val byId = root.findAccessibilityNodeInfosByViewId("$rootPkg:id/send")
                        val target = byId.firstOrNull { it.isClickable && it.isEnabled }
                            ?: findClickableByDesc(root, "send")
                        if (target != null) {
                            return target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                        }
                    }
                } finally {
                    try { root.recycle() } catch (_: Exception) {}
                }
            }
            return false
        }

        private fun findClickableByDesc(node: AccessibilityNodeInfo?, desc: String): AccessibilityNodeInfo? {
            if (node == null) return null
            val cd = node.contentDescription?.toString()?.trim()?.lowercase()
            if (cd == desc && node.isClickable && node.isEnabled) return node
            for (i in 0 until node.childCount) {
                val found = findClickableByDesc(node.getChild(i), desc)
                if (found != null) return found
            }
            return null
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        AppState.log("Accessibility service active (safe actions run without confirmation)")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Screen content is not read.
    }

    override fun onInterrupt() {
    }

    override fun onUnbind(intent: Intent?): Boolean {
        if (instance === this) instance = null
        AppState.log("Accessibility service turned off")
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }
}

// Keeps the phone checking in with the server and runs approved commands.
class ConnectionService : Service() {
    @Volatile
    private var running = false
    @Volatile
    private var disconnectedByServer = false
    private var worker: Thread? = null
    private var expiryScheduler: ScheduledExecutorService? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!Prefs.paired(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        Notifier.ensureChannels(this)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, Notifier.CHANNEL_SERVICE)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("MD AI is connected")
            .setContentText("Waiting for commands from your command centre")
            .setOngoing(true)
            .setContentIntent(open)
            .build()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(1, n)
        }
        if (!running) {
            running = true
            disconnectedByServer = false
            AppState.connected = true
            AppState.status = "Connecting..."
            AppState.log("Connecting to the server")
            val sched = Executors.newSingleThreadScheduledExecutor()
            expiryScheduler = sched
            sched.scheduleWithFixedDelay({
                try {
                    expirePending()
                } catch (_: Exception) {
                }
            }, 5, 5, TimeUnit.SECONDS)
            val t = Thread { loop() }
            worker = t
            t.start()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        AppState.connected = false
        if (!disconnectedByServer) AppState.status = "Not connected"
        expiryScheduler?.shutdownNow()
        expiryScheduler = null
        worker?.interrupt()
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val stale = Approvals.drainAll()
        for (p in stale) nm.cancel(p.notifId)
        if (stale.isNotEmpty() && !disconnectedByServer && Prefs.paired(this)) {
            val app = applicationContext
            Thread {
                for (p in stale) Reporter.report(app, p.id, Outcome(false, "Disconnected on the phone before approval"))
            }.start()
        }
        super.onDestroy()
    }

    private fun pause(ms: Long) {
        try {
            Thread.sleep(ms)
        } catch (e: InterruptedException) {
            running = false
        }
    }

    private fun syncCapabilities(): Boolean {
        return try {
            val body = JSONObject().put("capabilities", JSONArray(Actions.SUPPORTED_CAPABILITIES))
            Api.request(Prefs.server(this), "/api/device/capabilities", "POST", Prefs.token(this), body)
            true
        } catch (e: ApiException) {
            // Stop retrying if an older server does not expose this endpoint yet.
            e.status == 404
        } catch (_: Exception) {
            false
        }
    }

    private fun loop() {
        var failures = 0
        var capsSynced = false
        while (running) {
            try {
                val res = Api.request(Prefs.server(this), "/api/device/poll", "GET", Prefs.token(this), null)
                if (failures > 0 || AppState.status != "Connected") AppState.log("Connected")
                failures = 0
                AppState.status = "Connected"
                AppState.lastCheckIn = java.text.SimpleDateFormat("HH:mm:ss", java.util.Locale.US).format(java.util.Date())
                if (!capsSynced) capsSynced = syncCapabilities()
                val cmd = res.optJSONObject("command")
                if (cmd != null) handle(cmd)
                pause(4000)
            } catch (e: ApiException) {
                if (e.status == 401) {
                    disconnectedByServer = true
                    AppState.log("The server no longer recognises this phone. Pair it again.")
                    AppState.status = "Disconnected by the server"
                    Prefs.clear(this)
                    break
                }
                failures += 1
                AppState.status = "Server problem"
                AppState.log("Server said: " + (e.message ?: "error"))
                pause(minOf(30000L, 4000L * failures))
            } catch (e: Exception) {
                failures += 1
                AppState.status = "Waiting for network"
                AppState.log("Network problem: " + (e.message ?: "unknown"))
                pause(minOf(30000L, 4000L * failures))
            }
        }
        running = false
        stopSelf()
    }

    private fun handle(cmd: JSONObject) {
        val id = cmd.optString("id")
        val type = cmd.optString("type")
        val payload = cmd.optJSONObject("payload") ?: JSONObject()
        AppState.log("Command: " + Actions.describe(type, payload))
        val safety = Actions.safety(type, payload)
        if (safety == Actions.Safety.DIRECT) {
            val outcome = Actions.run(applicationContext, type, payload)
            AppState.log("Result: " + outcome.message)
            Reporter.report(this, id, outcome)
            return
        }
        if (safety == Actions.Safety.SAFE_REVERSIBLE) {
            if (type == "navigate" && MdaiAccessibilityService.instance == null) {
                val outcome = Outcome(false, "Enable MD AI Accessibility in Android Settings to navigate screens")
                AppState.log("Blocked: " + outcome.message)
                Reporter.report(this, id, outcome)
                return
            }
            if (type == "spotify" && payload.optString("action") != "search") {
                val outcome = Actions.run(applicationContext, type, payload)
                AppState.log("Result: " + outcome.message)
                Reporter.report(this, id, outcome)
                return
            }
            if (AppState.foreground || MdaiAccessibilityService.instance != null) {
                val outcome = Actions.run(applicationContext, type, payload)
                AppState.log("Result: " + outcome.message)
                Reporter.report(this, id, outcome)
                return
            }
        }
        if (type == "whatsapp" && payload.optBoolean("autoSend", false) && MdaiAccessibilityService.instance == null) {
            val outcome = Outcome(false, "Enable MD AI Accessibility in Android Settings to auto-send WhatsApp messages")
            AppState.log("Blocked: " + outcome.message)
            Reporter.report(this, id, outcome)
            return
        }
        val blocked = Approvals.ask(applicationContext, id, type, payload)
        if (blocked != null) {
            AppState.log("Could not ask for approval: " + blocked.message)
            Reporter.report(this, id, blocked)
        } else {
            AppState.log("Waiting for your approval (check the notification)")
        }
    }

    private fun expirePending() {
        val expired = Approvals.expired(System.currentTimeMillis())
        if (expired.isEmpty()) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        for (p in expired) nm.cancel(p.notifId)
        for (p in expired) {
            if (Prefs.paired(this)) {
                Reporter.report(this, p.id, Outcome(false, "Not approved on the phone in time"))
            }
            AppState.log("Not approved in time")
        }
    }
}

// Opens when you tap an approval notification, runs the command, and reports the result.
class ApproveActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra("id") ?: ""
        val type = intent.getStringExtra("type") ?: ""
        val payload = try {
            JSONObject(intent.getStringExtra("payload") ?: "{}")
        } catch (e: Exception) {
            JSONObject()
        }
        val pending = Approvals.take(id)
        if (pending == null) {
            finish()
            return
        }
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.cancel(pending.notifId)
        val outcome = if (type == "whatsapp" && payload.optBoolean("autoSend", false)) {
            Outcome(true, "Approved; sending in background")
        } else {
            Actions.run(this, type, payload)
        }
        AppState.log("Approved: " + Actions.describe(type, payload) + (if (type == "whatsapp" && payload.optBoolean("autoSend", false)) "" else " -> " + outcome.message))
        val app = applicationContext
        if (type == "whatsapp" && payload.optBoolean("autoSend", false)) {
            Thread {
                val res = Actions.run(app, type, payload)
                AppState.log("Result: " + res.message)
                Reporter.report(app, id, res)
            }.start()
        } else {
            Thread { Reporter.report(app, id, outcome) }.start()
        }
        finish()
    }
}

class MainActivity : Activity() {
    companion object {
        private const val ID_SERVER_FIELD = 1001
        private const val ID_CODE_FIELD = 1002
        private const val ID_NAME_FIELD = 1003
        private const val REQ_POST_NOTIFICATIONS = 1
    }

    private lateinit var serverField: EditText
    private lateinit var codeField: EditText
    private lateinit var nameField: EditText
    private lateinit var pairBox: LinearLayout
    private lateinit var infoView: TextView
    private lateinit var statusView: TextView
    private lateinit var accessibilityStatusView: TextView
    private lateinit var logView: TextView
    private lateinit var pairButton: Button
    private lateinit var connectButton: Button
    private lateinit var forgetButton: Button
    private val handler = Handler(Looper.getMainLooper())

    private val ticker = object : Runnable {
        override fun run() {
            refresh()
            handler.postDelayed(this, 1000)
        }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun makeLabel(text: String): TextView {
        val t = TextView(this)
        t.text = text
        t.setTextColor(Color.parseColor("#9D93C9"))
        t.textSize = 14f
        t.setPadding(0, dp(12), 0, dp(4))
        return t
    }

    private fun makeField(hint: String): EditText {
        val e = EditText(this)
        e.hint = hint
        e.setTextColor(Color.parseColor("#ECE7FF"))
        e.setHintTextColor(Color.parseColor("#6F6699"))
        e.setSingleLine(true)
        e.setBackgroundColor(Color.parseColor("#1A1040"))
        e.setPadding(dp(12), dp(12), dp(12), dp(12))
        return e
    }

    private fun makeButton(text: String): Button {
        val b = Button(this)
        b.text = text
        b.isAllCaps = false
        return b
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = dp(18)
        val root = LinearLayout(this)
        root.orientation = LinearLayout.VERTICAL
        root.setPadding(pad, pad + dp(24), pad, pad)

        val title = TextView(this)
        title.text = "MD AI"
        title.setTextColor(Color.parseColor("#ECE7FF"))
        title.textSize = 26f
        root.addView(title)

        statusView = TextView(this)
        statusView.setTextColor(Color.parseColor("#B9F3D0"))
        statusView.textSize = 16f
        statusView.setPadding(0, dp(8), 0, 0)
        root.addView(statusView)

        infoView = TextView(this)
        infoView.setTextColor(Color.parseColor("#9D93C9"))
        infoView.textSize = 14f
        root.addView(infoView)

        pairBox = LinearLayout(this)
        pairBox.orientation = LinearLayout.VERTICAL
        pairBox.addView(makeLabel("Server address (the https link of your MD AI app)"))
        serverField = makeField("https://your-app.onrender.com")
        serverField.id = ID_SERVER_FIELD
        serverField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        pairBox.addView(serverField)
        pairBox.addView(makeLabel("Pairing code (from Devices in the web app)"))
        codeField = makeField("ABCD EFGH")
        codeField.id = ID_CODE_FIELD
        codeField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
        pairBox.addView(codeField)
        pairBox.addView(makeLabel("Name for this phone"))
        nameField = makeField("My phone")
        nameField.id = ID_NAME_FIELD
        if (savedInstanceState == null) nameField.setText(Build.MODEL)
        pairBox.addView(nameField)
        pairButton = makeButton("Pair this phone")
        pairBox.addView(pairButton)
        root.addView(pairBox)

        connectButton = makeButton("Connect")
        root.addView(connectButton)
        val why = TextView(this)
        why.text = "Notifications are used to ask for your approval when this app is in the background, because Android only lets apps open other apps after you tap. While connected, a small notification stays visible."
        why.setTextColor(Color.parseColor("#9D93C9"))
        why.textSize = 13f
        why.setPadding(0, dp(6), 0, dp(6))
        root.addView(why)
        forgetButton = makeButton("Forget this phone")
        root.addView(forgetButton)

        root.addView(makeLabel("Accessibility & confirmation rules"))
        accessibilityStatusView = TextView(this)
        accessibilityStatusView.setTextColor(Color.parseColor("#B9F3D0"))
        accessibilityStatusView.textSize = 14f
        accessibilityStatusView.setPadding(0, dp(2), 0, dp(6))
        root.addView(accessibilityStatusView)

        val setupSteps = TextView(this)
        setupSteps.text = "How to enable Accessibility (optional, for automatic safe actions):\n" +
            "1. If installed via APK (not Play Store) on Android 13+: tap Open App info -> tap the 3-dot menu -> Allow restricted settings.\n" +
            "2. Tap Open Accessibility settings -> Installed apps -> MD AI -> turn On."
        setupSteps.setTextColor(Color.parseColor("#9D93C9"))
        setupSteps.textSize = 13f
        setupSteps.setPadding(0, 0, 0, dp(8))
        root.addView(setupSteps)

        val a11yRow = LinearLayout(this)
        a11yRow.orientation = LinearLayout.HORIZONTAL
        val openA11yBtn = makeButton("Accessibility settings")
        val openAppInfoBtn = makeButton("Open App info")
        val btnParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        a11yRow.addView(openA11yBtn, btnParams)
        a11yRow.addView(openAppInfoBtn, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        root.addView(a11yRow)

        val rulesDoc = TextView(this)
        rulesDoc.text = "Which actions need confirmation:\n" +
            "- No confirmation needed (when Accessibility is On): opening approved apps, opening http/https links, navigating screens (Back, Home, Recents, Notifications, Quick settings), WhatsApp pre-filled drafts, Spotify controls/search, and showing notifications.\n" +
            "- Always requires tapping a notification: irreversible actions (WhatsApp auto-send, sending messages, posting content, deleting items), plus opening apps/links/drafts from the background when Accessibility is Off."
        rulesDoc.setTextColor(Color.parseColor("#9D93C9"))
        rulesDoc.textSize = 13f
        rulesDoc.setPadding(0, dp(8), 0, dp(6))
        root.addView(rulesDoc)

        root.addView(makeLabel("Recent activity"))
        logView = TextView(this)
        logView.setTextColor(Color.parseColor("#ECE7FF"))
        logView.textSize = 13f
        root.addView(logView)

        val scroll = ScrollView(this)
        scroll.setBackgroundColor(Color.parseColor("#07040F"))
        scroll.addView(root)
        setContentView(scroll)

        if (savedInstanceState == null) serverField.setText(Prefs.server(this))
        pairButton.setOnClickListener { doPair() }
        connectButton.setOnClickListener { toggleConnect() }
        forgetButton.setOnClickListener {
            stopService(Intent(this, ConnectionService::class.java))
            Prefs.clear(this)
            AppState.log("Forgot this phone. Also disconnect it in the Devices screen of the web app.")
            refresh()
        }
        openA11yBtn.setOnClickListener {
            try {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            } catch (_: Exception) {
                Toast.makeText(this, "Open Android Settings -> Accessibility manually", Toast.LENGTH_LONG).show()
            }
        }
        openAppInfoBtn.setOnClickListener {
            try {
                val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))
                startActivity(intent)
            } catch (_: Exception) {
                Toast.makeText(this, "Open Android Settings -> Apps -> MD AI manually", Toast.LENGTH_LONG).show()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        AppState.foreground = true
        handler.post(ticker)
    }

    override fun onPause() {
        AppState.foreground = false
        handler.removeCallbacks(ticker)
        super.onPause()
    }

    private fun doPair() {
        val server = serverField.text.toString().trim().trimEnd('/')
        val code = codeField.text.toString().trim()
        val name = nameField.text.toString().trim().ifEmpty { "Android phone" }
        if (!server.startsWith("https://")) {
            Toast.makeText(this, "The server address must start with https://", Toast.LENGTH_LONG).show()
            return
        }
        if (code.isEmpty()) {
            Toast.makeText(this, "Enter the pairing code", Toast.LENGTH_LONG).show()
            return
        }
        pairButton.isEnabled = false
        AppState.log("Pairing (the first request can take up to a minute while the server wakes up)")
        Thread {
            var message = ""
            try {
                val body = JSONObject()
                body.put("code", code)
                body.put("name", name)
                body.put("capabilities", JSONArray(Actions.SUPPORTED_CAPABILITIES))
                val res = Api.request(server, "/api/device/pair", "POST", null, body)
                Prefs.save(this, server, res.getString("token"))
                AppState.status = "Not connected"
                message = "Paired. Tap Connect to start."
            } catch (e: ApiException) {
                message = "Pairing failed: " + (e.message ?: "error")
            } catch (e: Exception) {
                message = "Pairing failed: " + (e.message ?: "network problem")
            }
            runOnUiThread {
                AppState.log(message)
                Toast.makeText(this, message, Toast.LENGTH_LONG).show()
                pairButton.isEnabled = true
                refresh()
            }
        }.start()
    }

    private fun toggleConnect() {
        if (AppState.connected) {
            stopService(Intent(this, ConnectionService::class.java))
            return
        }
        if (Build.VERSION.SDK_INT >= 33 && !Notifier.canPost(this) && !Prefs.askedNotif(this)) {
            Prefs.markAskedNotif(this)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_POST_NOTIFICATIONS)
            return
        }
        startConnection()
    }

    private fun startConnection() {
        startForegroundService(Intent(this, ConnectionService::class.java))
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_POST_NOTIFICATIONS) return
        val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        if (!granted) AppState.log("Notification permission was denied. Enable notifications in Android Settings for background approvals.")
        startConnection()
    }

    private fun refresh() {
        val paired = Prefs.paired(this)
        pairBox.visibility = if (paired) android.view.View.GONE else android.view.View.VISIBLE
        connectButton.visibility = if (paired) android.view.View.VISIBLE else android.view.View.GONE
        forgetButton.visibility = if (paired) android.view.View.VISIBLE else android.view.View.GONE
        connectButton.text = if (AppState.connected) "Disconnect" else "Connect"
        statusView.text = when {
            paired -> AppState.status
            AppState.status == "Disconnected by the server" -> AppState.status
            else -> "Not paired"
        }
        infoView.text = if (paired) {
            val check = if (AppState.lastCheckIn.isNotEmpty() && AppState.connected) " • last check-in ${AppState.lastCheckIn}" else ""
            val wait = Approvals.count()
            val pendingTxt = if (wait > 0) " • $wait awaiting approval" else ""
            "Paired with " + Prefs.server(this) + check + pendingTxt
        } else "Enter your server address and a pairing code to link this phone."
        val a11yActive = MdaiAccessibilityService.instance != null
        val a11ySetting = MdaiAccessibilityService.isEnabledInSettings(this)
        accessibilityStatusView.text = when {
            a11yActive -> "Accessibility: Active (safe actions run without a tap)"
            a11ySetting -> "Accessibility: Enabled in Settings (waiting for service to bind)"
            else -> "Accessibility: Off (background app/link opens need a notification tap)"
        }
        accessibilityStatusView.setTextColor(Color.parseColor(if (a11yActive) "#B9F3D0" else "#FCD34D"))
        logView.text = AppState.logText()
    }
}
