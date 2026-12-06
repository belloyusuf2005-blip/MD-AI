// Memory screen: view, search, add, edit and delete saved memories.
(function () {
  const CATS = ["note", "preference", "instruction", "project", "workflow", "fact"];
  const header = document.querySelector("header"), gear = document.getElementById("gear");
  if (!header || !gear) return;

  const btn = document.createElement("button");
  btn.id = "memBtn"; btn.className = "iconbtn"; btn.type = "button"; btn.setAttribute("aria-label", "Memory");
  btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16M4 12h16M4 19h10"/></svg>';
  header.insertBefore(btn, gear);

  const sheet = document.createElement("div");
  sheet.className = "sheet"; sheet.hidden = true;
  sheet.innerHTML =
    '<div class="card" role="dialog" aria-label="Memory">' +
    '<h2>Memory</h2><p class="note" id="memNote"></p>' +
    '<input id="memSearch" type="search" placeholder="Search memories" aria-label="Search memories">' +
    '<div class="mem-list" id="memList"></div>' +
    '<div class="mem-add" id="memAdd"><textarea id="memText" rows="2" maxlength="500" placeholder="Something to remember" aria-label="New memory"></textarea>' +
    '<select id="memCat" aria-label="Category"></select><button type="button" id="memSave">Save memory</button></div>' +
    '<p class="note">Tip: in chat, say "remember that ..." to save one. Passwords and keys are never stored.</p>' +
    '<button type="button" id="memClose" class="alt">Close</button></div>';
  document.body.appendChild(sheet);

  const $ = (id) => document.getElementById(id);
  $("memCat").innerHTML = CATS.map((c) => `<option value="${c}">${c}</option>`).join("");

  async function call(path, method, body) {
    const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await r.json(); } catch {}
    if (r.status === 401) { location.reload(); throw new Error("Please log in."); }
    if (!r.ok) throw new Error(data.error || "Request failed.");
    return data;
  }
  function say(msg) { $("memNote").textContent = msg || ""; }

  function item(m) {
    const el = document.createElement("div"); el.className = "mem-item";
    const p = document.createElement("p"); p.textContent = m.text;
    const tag = document.createElement("span"); tag.className = "mem-tag"; tag.textContent = m.category;
    const actions = document.createElement("div"); actions.className = "mem-actions";
    const edit = document.createElement("button"); edit.type = "button"; edit.className = "small alt"; edit.textContent = "Edit";
    const del = document.createElement("button"); del.type = "button"; del.className = "small alt"; del.textContent = "Delete";
    let armed = null;
    del.onclick = async () => {
      if (!armed) { del.textContent = "Tap again to delete"; del.classList.add("danger"); armed = setTimeout(() => { armed = null; del.textContent = "Delete"; del.classList.remove("danger"); }, 3000); return; }
      clearTimeout(armed);
      try { await call("/api/memories/" + m.id, "DELETE"); say("Deleted."); load(); } catch (e) { say(e.message); }
    };
    edit.onclick = () => {
      const ta = document.createElement("textarea"); ta.value = m.text; ta.rows = 3; ta.maxLength = 500;
      const save = document.createElement("button"); save.type = "button"; save.className = "small"; save.textContent = "Save";
      const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "small alt"; cancel.textContent = "Cancel";
      save.onclick = async () => { try { await call("/api/memories/" + m.id, "PATCH", { text: ta.value }); say("Updated."); load(); } catch (e) { say(e.message); } };
      cancel.onclick = load;
      el.replaceChildren(ta, Object.assign(document.createElement("div"), { className: "mem-actions" }));
      el.lastChild.append(save, cancel); ta.focus();
    };
    actions.append(edit, del);
    el.append(tag, p, actions);
    return el;
  }

  async function load() {
    try {
      const { enabled, memories } = await call("/api/memories?q=" + encodeURIComponent($("memSearch").value.trim()), "GET");
      $("memAdd").hidden = !enabled; $("memSearch").hidden = !enabled;
      const list = $("memList"); list.replaceChildren();
      if (!enabled) { say("Memory is not connected. Add DATABASE_URL in Render's environment settings."); return; }
      if (!memories.length) { const p = document.createElement("p"); p.className = "mem-empty"; p.textContent = $("memSearch").value ? "No matches." : "Nothing saved yet."; list.append(p); }
      memories.forEach((m) => list.append(item(m)));
    } catch (e) { say(e.message); }
  }

  let t; $("memSearch").addEventListener("input", () => { clearTimeout(t); t = setTimeout(load, 300); });
  $("memSave").addEventListener("click", async () => {
    const text = $("memText").value.trim(); if (!text) return;
    try { await call("/api/memories", "POST", { text, category: $("memCat").value }); $("memText").value = ""; say("Saved."); load(); } catch (e) { say(e.message); }
  });
  btn.addEventListener("click", () => { sheet.hidden = false; say(""); load(); });
  $("memClose").addEventListener("click", () => { sheet.hidden = true; });
})();