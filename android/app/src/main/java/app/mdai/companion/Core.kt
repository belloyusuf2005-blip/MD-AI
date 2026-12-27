package app.mdai.companion

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.SearchManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.Settings
import android.view.KeyEvent
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class ApiException(val status: Int, message: String) : Exception(message)

class Outcome(val ok: Boolean, val message: String)

// Saved pairing details (private to this app).
object Prefs {
    private fun p(c: Context) = c.getSharedPreferences("mdai", Context.MODE_PRIVATE)
    fun server(c: Context): String = p(c).getString("server", "") ?: ""
    fun token(c: Context): String = p(c).getString("token", "") ?: ""
    fun save(c: Context, server: String, token: String) {
        p(c).edit().putString("server", server).putString("token", token).apply()
    }
    fun clear(c: Context) {
        p(c).edit().remove("server").remove("token").apply()
    }
    fun paired(c: Context): Boolean = server(c).isNotEmpty() && token(c).isNotEmpty()
    fun askedNotif(c: Context): Boolean = p(c).getBoolean("asked_notif", false)
    fun markAskedNotif(c: Context) {
        p(c).edit().putBoolean("asked_notif", true).apply()
    }
}

// What the screen shows: real connection status and a short event log.
object AppState {
    @Volatile var foreground = false
    @Volatile var connected = false
    @Volatile var status = "Not connected"
    @Volatile var lastCheckIn = ""
    private val lines = ArrayList<String>()

    @Synchronized
    fun log(msg: String) {
        val time = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
        lines.add(0, "$time  $msg")
        while (lines.size > 40) lines.removeAt(lines.size - 1)
    }

    @Synchronized
    fun logText(): String = lines.joinToString("\n")
}

object Api {
    fun request(server: String, path: String, method: String, token: String?, body: JSONObject?): JSONObject {
        val conn = URL(server + path).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = 20000
            conn.readTimeout = 70000
            conn.setRequestProperty("Accept", "application/json")
            if (token != null) conn.setRequestProperty("Authorization", "Bearer $token")
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            val json = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
            if (code !in 200..299) throw ApiException(code, json.optString("error", "Server returned $code"))
            return json
        } finally {
            conn.disconnect()
        }
    }
}

// Tells the server what really happened with a command.
object Reporter {
    fun report(ctx: Context, id: String, outcome: Outcome) {
        try {
            val body = JSONObject().put("ok", outcome.ok).put("message", outcome.message)
            Api.request(Prefs.server(ctx), "/api/device/commands/$id/result", "POST", Prefs.token(ctx), body)
        } catch (e: Exception) {
            AppState.log("Could not report the result: " + (e.message ?: "error"))
        }
    }
}

object Notifier {
    const val CHANNEL = "mdai_messages"
    const val CHANNEL_SERVICE = "mdai_connection"
    private var nextId = 1000

    fun ensureChannels(ctx: Context) {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "MD AI messages", NotificationManager.IMPORTANCE_HIGH))
        nm.createNotificationChannel(NotificationChannel(CHANNEL_SERVICE, "MD AI connection", NotificationManager.IMPORTANCE_LOW))
    }

    fun canPost(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < 33) return true
        return ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    }

    fun show(ctx: Context, title: String, body: String): Outcome {
        if (!canPost(ctx)) return Outcome(false, "Notification permission is not granted on the phone")
        ensureChannels(ctx)
        val n = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .build()
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nextId += 1
        nm.notify(nextId, n)
        return Outcome(true, "Notification shown")
    }
}

// The approved actions. Each one reports what really happened.
object Actions {
    private val packages: Map<String, List<String>> = mapOf(
        "youtube" to listOf("com.google.android.youtube"),
        "chrome" to listOf("com.android.chrome"),
        "maps" to listOf("com.google.android.apps.maps"),
        "gmail" to listOf("com.google.android.gm"),
        "calculator" to listOf("com.google.android.calculator", "com.sec.android.app.popupcalculator", "com.android.calculator2"),
        "clock" to listOf("com.google.android.deskclock", "com.sec.android.app.clockpackage", "com.android.deskclock"),
        "photos" to listOf("com.google.android.apps.photos", "com.sec.android.gallery3d"),
        "spotify" to listOf("com.spotify.music"),
        "whatsapp" to listOf("com.whatsapp", "com.whatsapp.w4b")
    )

    enum class Safety { DIRECT, SAFE_REVERSIBLE, IRREVERSIBLE }

    val SUPPORTED_CAPABILITIES = listOf("open_app", "open_url", "navigate", "spotify", "whatsapp", "notify")

    fun safety(type: String, payload: JSONObject = JSONObject()): Safety = when (type) {
        "notify" -> Safety.DIRECT
        "open_app", "open_url", "navigate", "spotify" -> Safety.SAFE_REVERSIBLE
        "whatsapp" -> if (payload.optBoolean("autoSend", false)) Safety.IRREVERSIBLE else Safety.SAFE_REVERSIBLE
        else -> Safety.IRREVERSIBLE
    }

    fun describe(type: String, payload: JSONObject): String {
        return when (type) {
            "open_app" -> "open " + payload.optString("app")
            "open_url" -> "open a link"
            "navigate" -> "navigate " + payload.optString("target").replace("_", " ")
            "spotify" -> {
                val action = payload.optString("action")
                if (action == "search") "play \"${payload.optString("query")}\" on Spotify"
                else "Spotify: $action"
            }
            "whatsapp" -> {
                val verb = if (payload.optBoolean("autoSend", false)) "send WhatsApp message" else "open WhatsApp draft"
                "$verb to ${payload.optString("phone")}"
            }
            "notify" -> "show a notification"
            else -> type
        }
    }

    fun run(ctx: Context, type: String, payload: JSONObject): Outcome {
        return try {
            when (type) {
                "open_app" -> openApp(ctx, payload.optString("app"))
                "open_url" -> openUrl(ctx, payload.optString("url"))
                "navigate" -> MdaiAccessibilityService.navigate(payload.optString("target"))
                "spotify" -> spotify(ctx, payload.optString("action"), payload.optString("query"))
                "whatsapp" -> whatsapp(ctx, payload.optString("phone"), payload.optString("message"), payload.optBoolean("autoSend", false))
                "notify" -> Notifier.show(ctx, payload.optString("title"), payload.optString("body"))
                else -> Outcome(false, "Unknown command type")
            }
        } catch (e: Exception) {
            Outcome(false, "Error: " + (e.message ?: e.javaClass.simpleName))
        }
    }

    private fun launch(ctx: Context, intent: Intent): Outcome {
        val launcher = MdaiAccessibilityService.instance ?: ctx
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            launcher.startActivity(intent)
            Outcome(true, "Launched")
        } catch (e: ActivityNotFoundException) {
            Outcome(false, "No app on this phone can handle that")
        }
    }

    private fun openApp(ctx: Context, app: String): Outcome {
        if (app == "camera") return launch(ctx, Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA))
        if (app == "settings") return launch(ctx, Intent(Settings.ACTION_SETTINGS))
        val candidates = packages[app] ?: return Outcome(false, "That app is not on the approved list")
        for (pkg in candidates) {
            val intent = ctx.packageManager.getLaunchIntentForPackage(pkg)
            if (intent != null) return launch(ctx, intent)
        }
        return Outcome(false, "$app is not installed on this phone")
    }

    private fun openUrl(ctx: Context, url: String): Outcome {
        val uri = Uri.parse(url)
        if (uri.scheme != "https" && uri.scheme != "http") return Outcome(false, "Only http and https links are allowed")
        return launch(ctx, Intent(Intent.ACTION_VIEW, uri))
    }

    private fun spotify(ctx: Context, action: String, query: String): Outcome {
        val keyCode = when (action) {
            "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
            "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
            "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
            "previous" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            "search" -> null
            else -> return Outcome(false, "Unknown Spotify action")
        }
        if (keyCode != null) {
            val am = ctx.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                ?: return Outcome(false, "Audio service unavailable")
            am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
            am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
            return Outcome(true, "Sent media command: $action")
        }
        if (query.isBlank()) return Outcome(false, "Search query is empty")
        val searchIntent = Intent(MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH).apply {
            setPackage("com.spotify.music")
            putExtra(MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/*")
            putExtra(SearchManager.QUERY, query)
        }
        val first = launch(ctx, searchIntent)
        if (first.ok) return Outcome(true, "Searching and playing \"$query\" in Spotify")
        val fallback = Intent(Intent.ACTION_VIEW, Uri.parse("spotify:search:" + Uri.encode(query))).apply {
            setPackage("com.spotify.music")
        }
        val second = launch(ctx, fallback)
        return if (second.ok) Outcome(true, "Opened Spotify search for \"$query\"") else second
    }

    private fun whatsapp(ctx: Context, phone: String, message: String, autoSend: Boolean): Outcome {
        val digits = phone.replace(Regex("[^0-9]"), "")
        if (digits.length !in 7..15) return Outcome(false, "Invalid phone number (use 7-15 digits with country code)")
        if (autoSend && MdaiAccessibilityService.instance == null) {
            return Outcome(false, "Enable MD AI Accessibility in Settings to auto-send WhatsApp messages")
        }
        val uri = Uri.parse("https://api.whatsapp.com/send?phone=$digits&text=" + Uri.encode(message))
        val waIntent = Intent(Intent.ACTION_VIEW, uri)
        val pkg = listOf("com.whatsapp", "com.whatsapp.w4b").firstOrNull {
            ctx.packageManager.getLaunchIntentForPackage(it) != null
        }
        if (pkg != null) waIntent.setPackage(pkg)
        val opened = launch(ctx, waIntent)
        if (!opened.ok) return opened
        if (!autoSend) return Outcome(true, "Opened WhatsApp chat with pre-filled message")
        return if (MdaiAccessibilityService.clickWhatsAppSend(pkg ?: "com.whatsapp")) {
            Outcome(true, "Sent WhatsApp message")
        } else {
            Outcome(false, "Opened WhatsApp draft, but could not locate the Send button")
        }
    }
}

// Android only lets a background app open other apps after the user taps something.
// So when the app is not on screen, we ask for approval with a notification.
object Approvals {
    class Pending(val id: String, val type: String, val deadline: Long, val notifId: Int)

    private val pending = HashMap<String, Pending>()

    @Synchronized
    fun add(p: Pending) {
        pending[p.id] = p
    }

    @Synchronized
    fun take(id: String): Pending? = pending.remove(id)

    @Synchronized
    fun expired(now: Long): List<Pending> {
        val out = pending.values.filter { it.deadline < now }
        for (p in out) pending.remove(p.id)
        return out
    }

    @Synchronized
    fun count(): Int = pending.size

    @Synchronized
    fun drainAll(): List<Pending> {
        val out = pending.values.toList()
        pending.clear()
        return out
    }

    // Returns null when the approval notification is showing, or an Outcome describing why it could not be shown.
    fun ask(ctx: Context, id: String, type: String, payload: JSONObject): Outcome? {
        if (!Notifier.canPost(ctx)) {
            return Outcome(false, "The app is in the background and notification permission is off, so the phone cannot ask for your approval")
        }
        Notifier.ensureChannels(ctx)
        val notifId = 2000 + (id.hashCode() and 0xFFF)
        val intent = Intent(ctx, ApproveActivity::class.java)
        intent.putExtra("id", id)
        intent.putExtra("type", type)
        intent.putExtra("payload", payload.toString())
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val pi = PendingIntent.getActivity(ctx, notifId, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(ctx, Notifier.CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("MD AI wants to " + Actions.describe(type, payload))
            .setContentText("Tap to approve. This expires in about 90 seconds.")
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(notifId, n)
        add(Pending(id, type, System.currentTimeMillis() + 90000, notifId))
        return null
    }
}
