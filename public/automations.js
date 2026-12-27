// Automations sheet: simple "when X happens, do Y" rules.
(function () {
  const settingsSheet = document.getElementById("sheet");
  const logoutBtn = document.getElementById("logout");
  if (!settingsSheet || !logoutBtn) return;

  const openBtn = document.createElement("button");
  openBtn.type = "button"; openBtn.id = "autoOpenBtn"; openBtn.className = "alt"; openBtn.textContent = "Automations";
  logoutBtn.parentNode.insertBefore(openBtn, logoutBtn);

  const sheet = document.createElement("div");
  sheet.className = "sheet"; sheet.hidden = true;
  sheet.innerHTML =
    '<div class="card" role="dialog" aria-label="Automations"><h2>Automations</h2>' +
    '<p class="note" id="aNote"></p>' +
    '<form id="aForm" style="display:flex;flex-direction:column;gap:8px">' +
    '<input id="aName" placeholder="Name (e.g. Focus mode)" maxlength="60" required>' +
    '<select id="aTrigger"><option value="chat_phrase">When I type this phrase in chat</option><option value="task_added">When a task is added (optional keyword)</option></select>' +
    '<input id="aTrigVal" placeholder="Trigger phrase or keyword" maxlength="120">' +
    '<select id="aAction"><option value="add_task">Add a task</option><option value="add_note">Save a note</option><option value="device_command">Run phone action (Spotify play)</option></select>' +
    '<input id="aActVal" placeholder="Task or note text" maxlength="200">' +
    '<button type="submit">Add automation</button></form>' +
    '<div class="mem-list" id="aList"></div>' +
    '<button type="button" id="aClose" class="alt">Close</button></div>';
  document.body.appendChild(sheet);

  const $ = (id) => document.getElementById(id);
  const say = (m) => { $("aNote").textContent = m || ""; };
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  async function call(path, method, body) {
    const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) { location.reload(); throw new Error("Please log in."); }
    if (!r.ok) throw new Error(data.error || "Request failed.");
    return data;
  }

  $("aAction").addEventListener("change", () => {
    const act = $("aAction").value;
    $("aActVal").hidden = act === "device_command";
    $("aActVal").placeholder = act === "add_task" ? "Task title" : "Note text";
  });

  async function load() {
    try {
      const { enabled, items } = await call("/api/automations", "GET");
      $("aForm").hidden = !enabled;
      const list = $("aList"); list.replaceChildren();
      if (!enabled) { say("Not connected. Add DATABASE_URL in your host's environment settings."); return; }
      if (!items.length) { list.append(el("p", "mem-empty", "No automations yet.")); return; }
      items.forEach((it) => {
        const box = el("div", "mem-item");
        box.append(el("p", "item-title", it.name + (it.enabled ? "" : " (paused)")));
        box.append(el("p", "note", `When ${it.trigger_type.replace("_", " ")}${it.trigger_value ? ` "${it.trigger_value}"` : ""} -> ${it.action_type.replace("_", " ")}`));
        const row = el("div", "btn-row");
        const run = el("button", "small alt", "Run"); run.type = "button";
        run.onclick = async () => { try { const r = await call(`/api/automations/${it.id}/run`, "POST"); say(r.message); } catch (e) { say(e.message); } };
        const tog = el("button", "small alt", it.enabled ? "Pause" : "Enable"); tog.type = "button";
        tog.onclick = async () => { try { await call(`/api/automations/${it.id}`, "PATCH", { enabled: !it.enabled }); load(); } catch (e) { say(e.message); } };
        const del = el("button", "small alt danger", "Delete"); del.type = "button";
        del.onclick = async () => { try { await call(`/api/automations/${it.id}`, "DELETE"); load(); } catch (e) { say(e.message); } };
        row.append(run, tog, del); box.append(row); list.append(box);
      });
    } catch (e) { say(e.message); }
  }

  $("aForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const action_type = $("aAction").value;
    const text = $("aActVal").value.trim();
    const action_payload = action_type === "add_task" ? { title: text } : action_type === "add_note" ? { body: text } : { type: "spotify", payload: { action: "play" } };
    try {
      await call("/api/automations", "POST", {
        name: $("aName").value.trim(),
        trigger_type: $("aTrigger").value,
        trigger_value: $("aTrigVal").value.trim(),
        action_type,
        action_payload,
      });
      $("aName").value = ""; $("aTrigVal").value = ""; $("aActVal").value = "";
      say("Automation saved."); load();
    } catch (err) { say(err.message); }
  });

  openBtn.addEventListener("click", () => { settingsSheet.hidden = true; sheet.hidden = false; say(""); load(); });
  $("aClose").addEventListener("click", () => { sheet.hidden = true; });
})();
