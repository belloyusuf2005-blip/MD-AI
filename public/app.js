const $ = (id) => document.getElementById(id);
const log = $("log"), input = $("input"), send = $("send"), orb = $("orb"), mic = $("mic");
const history = []; // current session only; saved memory arrives in a later phase
const LABELS = { idle: "Ready", listening: "Listening", thinking: "Thinking", speaking: "Responding", error: "Something went wrong" };
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const synth = window.speechSynthesis;

// ---------- Saved settings (this device only) ----------
function loadPrefs() { try { return JSON.parse(localStorage.getItem("mdai_prefs") || "{}"); } catch { return {}; } }
const prefs = Object.assign({ speak: false, rate: 1, voice: "", auto: false, lang: "" }, loadPrefs());
function savePrefs() { try { localStorage.setItem("mdai_prefs", JSON.stringify(prefs)); } catch {} }

// ---------- Star field (drawn once) ----------
(function stars() {
  const c = $("stars"), ctx = c.getContext("2d");
  function draw() {
    c.width = innerWidth; c.height = innerHeight;
    const n = Math.round((c.width * c.height) / 9000);
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = `rgba(${200 + Math.random() * 55},${190 + Math.random() * 60},255,${0.15 + Math.random() * 0.55})`;
      ctx.beginPath(); ctx.arc(Math.random() * c.width, Math.random() * c.height, Math.random() * 1.2 + 0.2, 0, 7); ctx.fill();
    }
  }
  draw(); addEventListener("resize", draw);
})();

function setState(s) { orb.dataset.state = s; $("state").textContent = LABELS[s]; }
function show(view) {
  if ($("waking")) $("waking").hidden = view !== "waking";
  $("login").hidden = view !== "login";
  $("app").hidden = view !== "app";
  if (view === "login") $("pw").focus();
}
function autosize() { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 140) + "px"; }

async function api(path, options) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  let data = {}; try { data = await r.json(); } catch {}
  if (r.status === 401 && path !== "/api/login") { show("login"); throw new Error("Please log in."); }
  if (!r.ok) throw new Error(data.error || "Request failed.");
  return data;
}

async function loadSessions() {
  const info = $("sessionsInfo"), btn = $("logoutOthers");
  if (!info || !btn) return;
  try {
    const data = await api("/api/sessions");
    if (!data.persistent) {
      info.textContent = "Multi-device session control needs DATABASE_URL (Neon Postgres).";
      btn.hidden = true;
      return;
    }
    const others = (data.sessions || []).filter((s) => !s.current);
    info.textContent = others.length
      ? `Active sessions: ${data.sessions.length} (${others.length} other device${others.length === 1 ? "" : "s"}).`
      : "Active sessions: only this device.";
    btn.hidden = others.length === 0;
  } catch {
    info.textContent = "Could not load active sessions.";
    btn.hidden = true;
  }
}

async function loadStatus(isInitial) {
  const chip = $("status");
  let wakeTimer = null;
  if (isInitial) {
    wakeTimer = setTimeout(() => {
      if ($("wakingRetry")) $("wakingRetry").hidden = true;
      show("waking");
    }, 1500);
  }
  try {
    const s = await api("/api/status");
    clearTimeout(wakeTimer);
    const { provider } = s;
    const fb = Array.isArray(s.fallbacks) && s.fallbacks.length ? ` • fallback: ${s.fallbacks.join(", ")}` : "";
    chip.textContent = provider.configured ? `${provider.name} key set` : `${provider.name} key missing`;
    chip.className = "chip " + (provider.configured ? "ok" : "bad");
    const box = $("sysStatus");
    if (box) {
      const lines = [
        `AI provider: ${provider.name} (${provider.model || "default"}) — ${provider.configured ? "key set" : "key missing"}${fb}`,
        `Database (memory/tasks/devices/sessions): ${s.memory && s.memory.enabled ? "connected" : "needs DATABASE_URL"}`,
        `Web research: ${s.research && s.research.enabled ? s.research.provider + " ready" : "add TAVILY_API_KEY or BRAVE_SEARCH_API_KEY"}`,
        `Note: scheduled tasks, briefings & background sync don't run while Render sleeps.`,
      ];
      box.textContent = lines.join("\n");
    }
    show("app");
    if (isInitial) input.focus();
  } catch (e) {
    clearTimeout(wakeTimer);
    if (e.message === "Please log in.") return;
    if (isInitial && $("waking")) {
      $("wakingMsg").textContent = "Could not reach the server yet. It may still be waking up.";
      if ($("wakingRetry")) $("wakingRetry").hidden = false;
      show("waking");
    } else {
      chip.textContent = "Server unreachable"; chip.className = "chip bad"; show("app");
    }
  }
}
if ($("wakingRetry")) $("wakingRetry").addEventListener("click", () => {
  $("wakingMsg").textContent = "Render's free server sleeps when idle. The first load usually takes 20–50 seconds.";
  $("wakingRetry").hidden = true;
  loadStatus(true);
});

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("loginErr").textContent = "";
  try { await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("pw").value }) }); $("pw").value = ""; loadStatus(); }
  catch (err) { $("loginErr").textContent = err.message; }
});
$("logout").addEventListener("click", async () => {
  stopAll(); await fetch("/api/logout", { method: "POST" }); history.length = 0;
  log.innerHTML = '<p class="empty" id="empty">Type or tap the microphone to begin.</p>';
  $("sheet").hidden = true; show("login");
});

// ---------- Messages ----------
function add(role, text) {
  const e = $("empty"); if (e) e.remove();
  const d = document.createElement("div"); d.className = "msg " + role; d.textContent = text;
  log.appendChild(d); log.scrollTop = log.scrollHeight; return d;
}
async function typeOut(el, text) {
  setState("speaking");
  const my = ++typeToken;
  if (matchMedia("(prefers-reduced-motion:reduce)").matches) { el.textContent = text; return; }
  const step = Math.max(1, Math.ceil(text.length / 180));
  for (let i = 0; i <= text.length; i += step) {
    if (my !== typeToken) { el.textContent = text; return; }
    el.textContent = text.slice(0, i); log.scrollTop = log.scrollHeight; await new Promise((r) => setTimeout(r, 16));
  }
  el.textContent = text;
}

// ---------- Speaking (text-to-speech) ----------
let speakToken = 0, speakFinish = null, askToken = 0, typeToken = 0;
function speak(text) {
  return new Promise((resolve) => {
    if (!prefs.speak || !synth) { resolve(false); return; }
    stopSpeaking();
    const my = ++speakToken;
    let done = false;
    const finish = (ok) => { if (done) return; done = true; clearTimeout(guard); if (speakFinish === finish) speakFinish = null; resolve(ok && my === speakToken); };
    speakFinish = finish;
    const clean = text.replace(/[*_`#>]/g, "").trim();
    if (!clean) { finish(true); return; }
    const chunks = clean.match(/[^.!?\n]+[.!?]*\s*/g) || [clean]; // short pieces avoid mobile cut-offs
    const voice = synth.getVoices().find((v) => v.name === prefs.voice);
    // Fallback timeout: some mobile browsers skip onend after long text or tab switches.
    const maxMs = Math.min(90000, Math.max(8000, Math.round((clean.length / Math.max(0.7, prefs.rate)) * 95)));
    const guard = setTimeout(() => finish(false), maxMs);
    chunks.forEach((c, i) => {
      const u = new SpeechSynthesisUtterance(c);
      u.rate = prefs.rate; if (voice) { u.voice = voice; u.lang = voice.lang; }
      if (i === chunks.length - 1) u.onend = () => finish(true);
      u.onerror = () => finish(false);
      synth.speak(u);
    });
  });
}
function stopSpeaking() {
  speakToken++;
  typeToken++;
  if (speakFinish) { const fn = speakFinish; speakFinish = null; fn(false); }
  if (synth) try { synth.cancel(); } catch {}
}

// ---------- Listening (speech-to-text) ----------
let rec = null, listening = false, noSpeechCount = 0, userStoppedMic = false;
function startListening(isRetry) {
  if (!SR || listening) return;
  if (send.disabled && orb.dataset.state !== "speaking") return;
  if (orb.dataset.state === "speaking") { askToken++; send.disabled = false; }
  stopSpeaking();
  userStoppedMic = false;
  if (!isRetry) noSpeechCount = 0;
  rec = new SR();
  rec.lang = prefs.lang || navigator.language || "en-US";
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = "", hadError = false;
  rec.onstart = () => { listening = true; setState("listening"); mic.classList.add("on"); };
  rec.onresult = (e) => {
    noSpeechCount = 0;
    let t = ""; for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript;
    input.value = t; autosize();
    if (e.results[e.results.length - 1].isFinal) finalText = t;
  };
  rec.onerror = (e) => {
    hadError = e.error;
    const msg = {
      "not-allowed": "Microphone permission was denied. Allow it in your browser's site settings, then try again.",
      "service-not-allowed": "Microphone permission was denied. Allow it in your browser's site settings, then try again.",
      "audio-capture": "No microphone was found.",
      "network": "Speech recognition needs an internet connection."
    }[e.error];
    if (msg) { userStoppedMic = true; add("err", msg); setState("error"); setTimeout(() => { if (orb.dataset.state === "error") setState("idle"); }, 3000); }
  };
  rec.onend = () => {
    listening = false; mic.classList.remove("on");
    const t = input.value.trim();
    if (finalText && t && !userStoppedMic) { noSpeechCount = 0; input.value = ""; autosize(); ask(t); return; }
    if (!userStoppedMic && prefs.auto && hadError === "no-speech" && noSpeechCount < 2 && !document.hidden) {
      noSpeechCount++;
      setTimeout(() => startListening(true), 350);
      return;
    }
    if (orb.dataset.state === "listening") setState("idle");
  };
  try { rec.start(); } catch (err) {
    listening = false; mic.classList.remove("on");
    add("err", "Could not start microphone: " + (err.message || "try tapping again."));
    setState("idle");
  }
}
function stopListening() { userStoppedMic = true; if (rec && listening) { try { rec.abort(); } catch {} } }
function stopAll() { askToken++; stopSpeaking(); stopListening(); }
document.addEventListener("visibilitychange", () => { if (document.hidden) stopAll(); });

// ---------- Asking ----------
async function ask(text) {
  let resume = false;
  const myAsk = ++askToken;
  history.push({ role: "user", text }); add("user", text); setState("thinking"); send.disabled = true;
  try {
    const r = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream, application/json" },
      body: JSON.stringify({ messages: history, clientTime: new Date().toString(), stream: true }),
    });
    if (r.status === 401) { show("login"); throw new Error("Please log in."); }
    const ct = r.headers.get("content-type") || "";
    let reply = "";
    if (ct.includes("text/event-stream") && r.body) {
      const el = add("ai", "");
      setState("speaking");
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "", eventName = "message";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (myAsk !== askToken) { reader.cancel().catch(() => {}); break; }
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, idx).replace(/\r$/, "");
          buf = buf.slice(idx + 1);
          if (line.startsWith("event:")) { eventName = line.slice(6).trim(); continue; }
          if (!line.startsWith("data:")) continue;
          const raw = line.slice(5).trim();
          if (!raw) continue;
          let payload = {}; try { payload = JSON.parse(raw); } catch { continue; }
          if (eventName === "delta" && payload.text) {
            reply += payload.text; el.textContent = reply; log.scrollTop = log.scrollHeight;
          } else if (eventName === "done") {
            if (payload.reply) reply = payload.reply;
            el.textContent = reply;
            if (payload.fallbackUsed && payload.provider) {
              el.title = `Answered by fallback provider: ${payload.provider} (${payload.model || ""})`;
            }
          } else if (eventName === "error") {
            throw new Error(payload.error || "Streaming error.");
          }
          eventName = "message";
        }
      }
      if (!reply) throw new Error("The AI returned an empty answer. Try rephrasing.");
      if (myAsk !== askToken) { history.push({ role: "assistant", text: reply }); return; }
      const finished = await speak(reply);
      history.push({ role: "assistant", text: reply });
      if (myAsk !== askToken) return;
      setState("idle");
      if (finished && prefs.auto && SR && !document.hidden) { resume = true; send.disabled = false; startListening(); }
    } else {
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "Request failed.");
      reply = data.reply;
      if (myAsk !== askToken) { history.push({ role: "assistant", text: reply }); return; }
      const spoken = speak(reply);
      await typeOut(add("ai", ""), reply);
      const finished = await spoken;
      history.push({ role: "assistant", text: reply });
      if (myAsk !== askToken) return;
      setState("idle");
      if (finished && prefs.auto && SR && !document.hidden) { resume = true; send.disabled = false; startListening(); }
    }
  } catch (err) {
    history.pop();
    if (myAsk === askToken) {
      add("err", err.message); setState("error");
      setTimeout(() => { if (orb.dataset.state === "error") setState("idle"); }, 4000);
    }
  } finally { if (myAsk === askToken) { send.disabled = false; if (!resume) input.focus(); } }
}

$("form").addEventListener("submit", (e) => {
  e.preventDefault(); const t = input.value.trim(); if (!t || send.disabled) return;
  stopAll(); input.value = ""; autosize(); ask(t);
});
input.addEventListener("input", autosize);
input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(hover:hover)").matches) { e.preventDefault(); $("form").requestSubmit(); } });

// Mic button and orb: tap to start, tap again to stop
if (SR) mic.hidden = false;
mic.addEventListener("click", () => { if (listening) stopListening(); else startListening(); });
function orbTap() { const s = orb.dataset.state; if (s === "listening" || s === "speaking") { stopAll(); send.disabled = false; setState("idle"); } }
orb.addEventListener("click", orbTap);
orb.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); orbTap(); } });

// ---------- Settings sheet ----------
function fillVoices() {
  if (!synth) return;
  const sel = $("optVoice"), lang = (navigator.language || "en").slice(0, 2).toLowerCase();
  const voices = synth.getVoices().slice().sort((a, b) => (b.lang.toLowerCase().startsWith(lang) - a.lang.toLowerCase().startsWith(lang)) || a.name.localeCompare(b.name));
  sel.innerHTML = '<option value="">Phone default</option>' + voices.map((v) => `<option value="${v.name.replace(/"/g, "&quot;")}">${v.name} (${v.lang})</option>`).join("");
  sel.value = prefs.voice;
}
if (synth) { fillVoices(); synth.addEventListener("voiceschanged", fillVoices); }
else { $("optSpeak").disabled = true; $("optVoice").disabled = true; $("optRate").disabled = true; $("testVoice").disabled = true; }
if (!SR) $("autoRow").hidden = true;

$("optSpeak").checked = prefs.speak; $("optAuto").checked = prefs.auto; $("optRate").value = prefs.rate; $("rateVal").textContent = prefs.rate + "x";
if ($("optLang")) { $("optLang").value = prefs.lang || ""; $("optLang").addEventListener("change", (e) => { prefs.lang = e.target.value; savePrefs(); }); }
$("optSpeak").addEventListener("change", (e) => { prefs.speak = e.target.checked; if (!prefs.speak) { prefs.auto = false; $("optAuto").checked = false; stopSpeaking(); } savePrefs(); });
$("optAuto").addEventListener("change", (e) => { prefs.auto = e.target.checked; if (prefs.auto && !prefs.speak) { prefs.speak = true; $("optSpeak").checked = true; } savePrefs(); });
$("optVoice").addEventListener("change", (e) => { prefs.voice = e.target.value; savePrefs(); });
$("optRate").addEventListener("input", (e) => { prefs.rate = Number(e.target.value); $("rateVal").textContent = prefs.rate + "x"; savePrefs(); });
$("testVoice").addEventListener("click", () => { const was = prefs.speak; prefs.speak = true; speak("Hello. This is how I will sound.").then(() => { prefs.speak = was; }); });
$("gear").addEventListener("click", () => { $("sheet").hidden = false; loadStatus(false); loadSessions(); });
if ($("logoutOthers")) $("logoutOthers").addEventListener("click", async () => {
  try {
    const out = await api("/api/sessions/revoke-others", { method: "POST" });
    $("sessionsInfo").textContent = `Logged out ${out.revoked || 0} other device${out.revoked === 1 ? "" : "s"}.`;
    $("logoutOthers").hidden = true;
  } catch (e) { $("sessionsInfo").textContent = e.message; }
});
$("closeSheet").addEventListener("click", () => { stopSpeaking(); $("sheet").hidden = true; });

loadStatus(true);