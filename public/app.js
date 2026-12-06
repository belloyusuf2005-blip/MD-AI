const $ = (id) => document.getElementById(id);
const log = $("log"), input = $("input"), send = $("send"), orb = $("orb");
const history = []; // current session only; saved memory arrives in a later phase
const LABELS = { idle: "Ready", thinking: "Thinking", speaking: "Responding", error: "Something went wrong" };

// Quiet star field, drawn once (no animation).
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
function show(view) { $("login").hidden = view !== "login"; $("app").hidden = view !== "app"; if (view === "login") $("pw").focus(); }

async function api(path, options) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...options });
  let data = {}; try { data = await r.json(); } catch {}
  if (r.status === 401 && path !== "/api/login") { show("login"); throw new Error("Please log in."); }
  if (!r.ok) throw new Error(data.error || "Request failed.");
  return data;
}

async function loadStatus() {
  const chip = $("status");
  try {
    const { provider } = await api("/api/status");
    chip.textContent = provider.configured ? `${provider.name} key set` : `${provider.name} key missing`;
    chip.className = "chip " + (provider.configured ? "ok" : "bad");
    show("app"); input.focus();
  } catch (e) {
    if (e.message !== "Please log in.") { chip.textContent = "Server unreachable"; chip.className = "chip bad"; show("app"); }
  }
}

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("loginErr").textContent = "";
  try { await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("pw").value }) }); $("pw").value = ""; loadStatus(); }
  catch (err) { $("loginErr").textContent = err.message; }
});
$("logout").addEventListener("click", async () => { await fetch("/api/logout", { method: "POST" }); history.length = 0; log.innerHTML = '<p class="empty" id="empty">Type a command to begin.</p>'; show("login"); });

function add(role, text) {
  const e = $("empty"); if (e) e.remove();
  const d = document.createElement("div"); d.className = "msg " + role; d.textContent = text;
  log.appendChild(d); log.scrollTop = log.scrollHeight; return d;
}
async function typeOut(el, text) {
  setState("speaking");
  if (matchMedia("(prefers-reduced-motion:reduce)").matches) { el.textContent = text; return; }
  const step = Math.max(1, Math.ceil(text.length / 180));
  for (let i = 0; i <= text.length; i += step) { el.textContent = text.slice(0, i); log.scrollTop = log.scrollHeight; await new Promise((r) => setTimeout(r, 16)); }
  el.textContent = text;
}
async function ask(text) {
  history.push({ role: "user", text }); add("user", text); setState("thinking"); send.disabled = true;
  try {
    const { reply } = await api("/api/chat", { method: "POST", body: JSON.stringify({ messages: history }) });
    await typeOut(add("ai", ""), reply); history.push({ role: "assistant", text: reply }); setState("idle");
  } catch (err) {
    history.pop(); add("err", err.message); setState("error");
    setTimeout(() => { if (orb.dataset.state === "error") setState("idle"); }, 4000);
  } finally { send.disabled = false; input.focus(); }
}
$("form").addEventListener("submit", (e) => {
  e.preventDefault(); const t = input.value.trim(); if (!t || send.disabled) return;
  input.value = ""; input.style.height = "auto"; ask(t);
});
input.addEventListener("input", () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 140) + "px"; });
input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && matchMedia("(hover:hover)").matches) { e.preventDefault(); $("form").requestSubmit(); } });

loadStatus();
