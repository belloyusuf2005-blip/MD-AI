// Devices screen: pair phones, see real connection state, send approved commands.
(function () {
  const header = document.querySelector("header"), gear = document.getElementById("gear");
  if (!header || !gear) return;

  const btn = document.createElement("button");
  btn.id = "devBtn"; btn.className = "iconbtn"; btn.type = "button"; btn.setAttribute("aria-label", "Devices");
  btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18h2"/></svg>';
  header.insertBefore(btn, gear);

  const sheet = document.createElement("div");
  sheet.className = "sheet"; sheet.hidden = true;
  sheet.innerHTML =
    '<div class="card" role="dialog" aria-label="Devices"><h2>Devices</h2><p class="note" id="dNote"></p>' +
    '<div class="btn-row"><button type="button" id="dPair" class="small">Pair a new phone</button><button type="button" id="dRefresh" class="small alt">Refresh</button></div>' +
    '<div id="dCode" hidden><div class="pair-code" id="dCodeText"></div><p class="note" id="dCodeNote"></p></div>' +
    '<div class="mem-list" id="dList"></div>' +
    '<p class="note">Status comes from the phone checking in with the server. A phone stays online while MD AI is connected (even in the background with its status notification).</p>' +
    '<button type="button" id="dClose" class="alt">Close</button></div>';
  document.body.appendChild(sheet);
  const $ = (id) => document.getElementById(id);
  const say = (m) => { $("dNote").textContent = m || ""; };

  async function call(path, method, body) {
    const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await r.json(); } catch {}
    if (r.status === 401) { location.reload(); throw new Error("Please log in."); }
    if (!r.ok) throw new Error(data.error || "Request failed.");
    return data;
  }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function button(label, cls, fn) { const b = el("button", "small " + cls, label); b.type = "button"; b.onclick = fn; return b; }

  const statusText = new Map(); // device id -> last command status line
  const historyCache = new Map(); // device id -> recent commands array
  const openHistory = new Set(); // device ids with history expanded
  let timer = null, codeTimer = null;

  function summarizeCmd(c) {
    const p = c.payload || {};
    if (c.type === "open_app") return "Open " + (p.app || "app");
    if (c.type === "open_url") return "Open link";
    if (c.type === "navigate") return "Navigate " + String(p.target || "").replace(/_/g, " ");
    if (c.type === "spotify") return p.action === "search" ? `Spotify: "${p.query || ""}"` : `Spotify ${p.action || ""}`;
    if (c.type === "whatsapp") return (p.autoSend ? "WhatsApp send" : "WhatsApp draft") + (p.phone ? ` (${p.phone})` : "");
    if (c.type === "notify") return "Notify: " + (p.title || "");
    return c.type;
  }

  async function loadHistory(devId) {
    try {
      const { commands } = await call(`/api/devices/${devId}/commands`, "GET");
      historyCache.set(devId, commands || []);
      render();
    } catch (e) { statusText.set(devId, e.message); render(); }
  }

  async function watch(devId, cmdId) {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const { commands } = await call(`/api/devices/${devId}/commands`, "GET");
        historyCache.set(devId, commands || []);
        const c = commands.find((x) => x.id === cmdId); if (!c) continue;
        const label = { pending: "Waiting for the phone to pick it up...", delivered: "Phone received it, waiting for confirmation...", succeeded: "Done. The phone confirmed it worked.", failed: "The phone reported a problem: " + (c.result || "no details"), expired: "Expired. The phone never answered.", cancelled: "Cancelled." }[c.status] || c.status;
        statusText.set(devId, label); render();
        if (!["pending", "delivered"].includes(c.status)) return;
      } catch (e) { statusText.set(devId, e.message); render(); return; }
    }
    statusText.set(devId, "No answer yet. Check the phone."); render();
  }
  async function send(d, type, payload) {
    try { statusText.set(d.id, "Sending..."); render(); const { command } = await call(`/api/devices/${d.id}/commands`, "POST", { type, payload }); watch(d.id, command.id); }
    catch (e) { statusText.set(d.id, e.message); render(); }
  }

  let devices = [];
  function card(d) {
    const box = el("div", "mem-item");
    box.append(el("p", "item-title", d.name));
    const pills = el("div");
    pills.append(el("span", "pill " + (d.online ? "on" : "off"), d.online ? "online" : "offline"));
    pills.append(el("span", "pill", d.seenAgoSeconds === null ? "never seen" : "seen " + (d.seenAgoSeconds < 90 ? d.seenAgoSeconds + "s" : Math.round(d.seenAgoSeconds / 60) + " min") + " ago"));
    d.capabilities.forEach((c) => pills.append(el("span", "pill", c.replace("_", " "))));
    box.append(pills);
    const row = el("div", "btn-row");
    if (d.online) {
      if (d.capabilities.includes("open_app")) { row.append(button("Open YouTube", "alt", () => send(d, "open_app", { app: "youtube" }))); row.append(button("Open Chrome", "alt", () => send(d, "open_app", { app: "chrome" }))); }
      if (d.capabilities.includes("navigate")) { row.append(button("Back", "alt", () => send(d, "navigate", { target: "back" }))); row.append(button("Home", "alt", () => send(d, "navigate", { target: "home" }))); row.append(button("Recents", "alt", () => send(d, "navigate", { target: "recents" }))); }
      if (d.capabilities.includes("spotify")) { row.append(button("Play", "alt", () => send(d, "spotify", { action: "play" }))); row.append(button("Pause", "alt", () => send(d, "spotify", { action: "pause" }))); row.append(button("Next", "alt", () => send(d, "spotify", { action: "next" }))); }
      if (d.capabilities.includes("notify")) row.append(button("Test notification", "alt", () => send(d, "notify", { title: "MD AI", body: "Test notification from your command centre." })));
    }
    let armed = null; const del = button("Disconnect", "alt", async () => {
      if (!armed) { del.textContent = "Tap again to disconnect"; del.classList.add("danger"); armed = setTimeout(() => { armed = null; del.textContent = "Disconnect"; del.classList.remove("danger"); }, 3000); return; }
      clearTimeout(armed); try { await call("/api/devices/" + d.id, "DELETE"); say("Disconnected."); load(); } catch (e) { say(e.message); }
    });
    row.append(del); box.append(row);
    const st = statusText.get(d.id); if (st) box.append(el("p", "cmd-status", st));
    const histToggle = button(openHistory.has(d.id) ? "Hide history" : "Recent commands", "alt", () => {
      if (openHistory.has(d.id)) { openHistory.delete(d.id); render(); }
      else { openHistory.add(d.id); loadHistory(d.id); }
    });
    row.append(histToggle);
    if (openHistory.has(d.id)) {
      const hist = el("div", "cmd-history");
      const items = historyCache.get(d.id);
      if (!items) hist.append(el("p", "note", "Loading..."));
      else if (!items.length) hist.append(el("p", "note", "No commands sent yet."));
      else items.forEach((c) => {
        const line = el("div", "cmd-hist-row");
        line.append(el("span", "pill st-" + c.status, c.status));
        const desc = el("span", "cmd-hist-text", summarizeCmd(c) + (c.result ? " — " + c.result : ""));
        line.append(desc);
        hist.append(line);
      });
      box.append(hist);
    }
    return box;
  }
  function render() {
    const list = $("dList"); list.replaceChildren();
    if (!devices.length) list.append(el("p", "mem-empty", "No phones paired yet."));
    devices.forEach((d) => list.append(card(d)));
  }
  async function load() {
    try {
      const { enabled, devices: ds } = await call("/api/devices", "GET");
      $("dPair").hidden = !enabled;
      if (!enabled) { say("Not connected. Add DATABASE_URL in Render's environment settings."); $("dList").replaceChildren(); return; }
      devices = ds; render();
    } catch (e) { say(e.message); }
  }

  $("dPair").addEventListener("click", async () => {
    try {
      const { code, expiresInSeconds } = await call("/api/devices/pair-code", "POST");
      $("dCode").hidden = false; $("dCodeText").textContent = code.slice(0, 4) + " " + code.slice(4);
      let left = expiresInSeconds; clearInterval(codeTimer);
      const tick = () => { if (left <= 0) { clearInterval(codeTimer); $("dCodeText").textContent = "expired"; $("dCodeNote").textContent = "Tap Pair a new phone for a new code."; return; } $("dCodeNote").textContent = "Enter this code in the MD AI Android app. Expires in " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + "."; left--; };
      tick(); codeTimer = setInterval(tick, 1000);
    } catch (e) { say(e.message); }
  });
  $("dRefresh").addEventListener("click", () => { load(); openHistory.forEach((id) => loadHistory(id)); });
  btn.addEventListener("click", () => { sheet.hidden = false; say(""); load(); clearInterval(timer); timer = setInterval(() => { load(); openHistory.forEach((id) => loadHistory(id)); }, 5000); });
  $("dClose").addEventListener("click", () => { sheet.hidden = true; clearInterval(timer); clearInterval(codeTimer); $("dCode").hidden = true; });
})();