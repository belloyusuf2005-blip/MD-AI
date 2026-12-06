// Tasks and notes screen.
(function () {
  const header = document.querySelector("header"), gear = document.getElementById("gear");
  if (!header || !gear) return;

  const btn = document.createElement("button");
  btn.id = "taskBtn"; btn.className = "iconbtn"; btn.type = "button"; btn.setAttribute("aria-label", "Tasks and notes");
  btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>';
  if (!document.getElementById("memBtn")) btn.style.marginLeft = "auto";
  header.insertBefore(btn, gear);

  const sheet = document.createElement("div");
  sheet.className = "sheet"; sheet.hidden = true;
  sheet.innerHTML =
    '<div class="card" role="dialog" aria-label="Tasks and notes"><h2>Tasks and notes</h2>' +
    '<div class="tabs"><button type="button" id="tabTasks" class="on">Tasks</button><button type="button" id="tabNotes">Notes</button></div>' +
    '<p class="note" id="pNote"></p>' +
    '<div id="paneTasks"><select id="tFilter" aria-label="Show"><option value="open">Open tasks</option><option value="done">Done</option><option value="all">All</option></select>' +
    '<div class="mem-list" id="tList"></div>' +
    '<div class="mem-add" id="tAdd"><input id="tTitle" maxlength="200" placeholder="New task" aria-label="New task">' +
    '<div class="row2"><select id="tPri" aria-label="Priority"><option value="normal">Normal</option><option value="high">High</option><option value="low">Low</option></select><input id="tDue" type="date" aria-label="Due date"></div>' +
    '<button type="button" id="tSave">Add task</button></div></div>' +
    '<div id="paneNotes" hidden><input id="nSearch" type="search" placeholder="Search notes" aria-label="Search notes">' +
    '<div class="mem-list" id="nList"></div>' +
    '<div class="mem-add" id="nAdd"><input id="nTitle" maxlength="100" placeholder="Title (optional)" aria-label="Note title"><textarea id="nBody" rows="3" maxlength="5000" placeholder="Write a note" aria-label="Note text"></textarea>' +
    '<button type="button" id="nSave">Save note</button></div></div>' +
    '<p class="note">Tip: in chat, say "add task: ..." or "note: ...". Passwords and keys are never stored.</p>' +
    '<button type="button" id="pClose" class="alt">Close</button></div>';
  document.body.appendChild(sheet);
  const $ = (id) => document.getElementById(id);

  async function call(path, method, body) {
    const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await r.json(); } catch {}
    if (r.status === 401) { location.reload(); throw new Error("Please log in."); }
    if (!r.ok) throw new Error(data.error || "Request failed.");
    return data;
  }
  const say = (m) => { $("pNote").textContent = m || ""; };
  const today = () => new Date().toLocaleDateString("en-CA");
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function button(label, cls, fn) { const b = el("button", "small " + cls, label); b.type = "button"; b.onclick = fn; return b; }
  function twoTapDelete(path, after) {
    let armed = null; const b = button("Delete", "alt", async () => {
      if (!armed) { b.textContent = "Tap again to delete"; b.classList.add("danger"); armed = setTimeout(() => { armed = null; b.textContent = "Delete"; b.classList.remove("danger"); }, 3000); return; }
      clearTimeout(armed); try { await call(path, "DELETE"); say("Deleted."); after(); } catch (e) { say(e.message); }
    }); return b;
  }

  // ----- Tasks -----
  function taskItem(t) {
    const box = el("div", "mem-item"), done = t.status === "done";
    box.append(el("p", "item-title" + (done ? " done-text" : ""), t.title));
    const pills = el("div");
    if (t.priority !== "normal") pills.append(el("span", "pill" + (t.priority === "high" ? " high" : ""), t.priority + " priority"));
    if (t.due_date) pills.append(el("span", "pill" + (!done && t.due_date < today() ? " late" : ""), (!done && t.due_date < today() ? "overdue " : "due ") + t.due_date));
    if (pills.children.length) box.append(pills);
    const actions = el("div", "mem-actions");
    actions.append(
      button(done ? "Reopen" : "Done", "alt", async () => { try { await call("/api/tasks/" + t.id, "PATCH", { status: done ? "open" : "done" }); loadTasks(); } catch (e) { say(e.message); } }),
      button("Edit", "alt", () => editTask(box, t)),
      twoTapDelete("/api/tasks/" + t.id, loadTasks));
    box.append(actions); return box;
  }
  function editTask(box, t) {
    const title = el("input"); title.value = t.title; title.maxLength = 200;
    const pri = el("select"); ["normal", "high", "low"].forEach((p) => { const o = el("option", "", p); o.value = p; pri.append(o); }); pri.value = t.priority;
    const due = el("input"); due.type = "date"; due.value = t.due_date || "";
    const row = el("div", "row2"); row.append(pri, due);
    const actions = el("div", "mem-actions");
    actions.append(button("Save", "", async () => { try { await call("/api/tasks/" + t.id, "PATCH", { title: title.value, priority: pri.value, due_date: due.value || null }); say("Updated."); loadTasks(); } catch (e) { say(e.message); } }), button("Cancel", "alt", loadTasks));
    box.replaceChildren(title, row, actions); title.focus();
  }
  async function loadTasks() {
    try {
      const { enabled, items } = await call("/api/tasks?status=" + $("tFilter").value, "GET");
      $("tAdd").hidden = !enabled; $("tFilter").hidden = !enabled;
      const list = $("tList"); list.replaceChildren();
      if (!enabled) { say("Not connected. Add DATABASE_URL in Render's environment settings."); return; }
      if (!items.length) list.append(el("p", "mem-empty", "Nothing here yet."));
      items.forEach((t) => list.append(taskItem(t)));
    } catch (e) { say(e.message); }
  }
  $("tFilter").addEventListener("change", loadTasks);
  $("tSave").addEventListener("click", async () => {
    const title = $("tTitle").value.trim(); if (!title) return;
    try { await call("/api/tasks", "POST", { title, priority: $("tPri").value, due_date: $("tDue").value || null }); $("tTitle").value = ""; $("tDue").value = ""; $("tPri").value = "normal"; say("Task added."); loadTasks(); } catch (e) { say(e.message); }
  });

  // ----- Notes -----
  function noteItem(n) {
    const box = el("div", "mem-item");
    if (n.title) box.append(el("p", "item-title", n.title));
    box.append(el("p", "", n.body));
    const actions = el("div", "mem-actions");
    actions.append(button("Edit", "alt", () => editNote(box, n)), twoTapDelete("/api/notes/" + n.id, loadNotes));
    box.append(actions); return box;
  }
  function editNote(box, n) {
    const title = el("input"); title.value = n.title; title.maxLength = 100;
    const body = el("textarea"); body.value = n.body; body.rows = 4; body.maxLength = 5000;
    const actions = el("div", "mem-actions");
    actions.append(button("Save", "", async () => { try { await call("/api/notes/" + n.id, "PATCH", { title: title.value, body: body.value }); say("Updated."); loadNotes(); } catch (e) { say(e.message); } }), button("Cancel", "alt", loadNotes));
    box.replaceChildren(title, body, actions); body.focus();
  }
  async function loadNotes() {
    try {
      const { enabled, items } = await call("/api/notes?q=" + encodeURIComponent($("nSearch").value.trim()), "GET");
      $("nAdd").hidden = !enabled; $("nSearch").hidden = !enabled;
      const list = $("nList"); list.replaceChildren();
      if (!enabled) { say("Not connected. Add DATABASE_URL in Render's environment settings."); return; }
      if (!items.length) list.append(el("p", "mem-empty", $("nSearch").value ? "No matches." : "No notes yet."));
      items.forEach((n) => list.append(noteItem(n)));
    } catch (e) { say(e.message); }
  }
  let t; $("nSearch").addEventListener("input", () => { clearTimeout(t); t = setTimeout(loadNotes, 300); });
  $("nSave").addEventListener("click", async () => {
    const body = $("nBody").value.trim(); if (!body) return;
    try { await call("/api/notes", "POST", { title: $("nTitle").value, body }); $("nTitle").value = ""; $("nBody").value = ""; say("Note saved."); loadNotes(); } catch (e) { say(e.message); }
  });

  // ----- Tabs and open/close -----
  function tab(which) {
    $("paneTasks").hidden = which !== "tasks"; $("paneNotes").hidden = which !== "notes";
    $("tabTasks").classList.toggle("on", which === "tasks"); $("tabNotes").classList.toggle("on", which === "notes");
    say(""); which === "tasks" ? loadTasks() : loadNotes();
  }
  $("tabTasks").addEventListener("click", () => tab("tasks"));
  $("tabNotes").addEventListener("click", () => tab("notes"));
  btn.addEventListener("click", () => { sheet.hidden = false; tab("tasks"); });
  $("pClose").addEventListener("click", () => { sheet.hidden = true; });
})();