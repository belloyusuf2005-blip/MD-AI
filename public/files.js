// File attachment button for analyzing PDF, text, or image files via /api/files/analyze.
(function () {
  const form = document.getElementById("form");
  const input = document.getElementById("input");
  const log = document.getElementById("log");
  if (!form || !input || !log) return;

  const MAX_BYTES = 4 * 1024 * 1024;
  const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.gif,.txt,.md,.csv,.json";

  const picker = document.createElement("input");
  picker.type = "file"; picker.accept = ACCEPT; picker.hidden = true;
  document.body.appendChild(picker);

  const attachBtn = document.createElement("button");
  attachBtn.id = "fileBtn"; attachBtn.type = "button"; attachBtn.className = "mic";
  attachBtn.setAttribute("aria-label", "Attach a file to analyze");
  attachBtn.title = "Attach PDF, text, or image (max 4 MB)";
  attachBtn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
  form.insertBefore(attachBtn, input);

  const bar = document.createElement("div");
  bar.id = "fileBar"; bar.hidden = true;
  bar.style.cssText = "max-width:760px;width:100%;margin:0 auto;padding:6px 16px 0;display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dim)";
  const barName = document.createElement("span");
  barName.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
  const barSend = document.createElement("button");
  barSend.type = "button"; barSend.className = "small"; barSend.textContent = "Analyze";
  barSend.style.cssText = "min-height:32px;padding:0 12px;font-size:13px";
  const barClear = document.createElement("button");
  barClear.type = "button"; barClear.className = "small alt"; barClear.textContent = "Remove";
  barClear.style.cssText = "min-height:32px;padding:0 10px;font-size:13px";
  bar.append(barName, barSend, barClear);
  form.parentNode.insertBefore(bar, form);

  let selected = null;
  function clear() { selected = null; picker.value = ""; bar.hidden = true; }
  function addMsg(cls, text) {
    const empty = document.getElementById("empty"); if (empty) empty.remove();
    const d = document.createElement("div"); d.className = "msg " + cls; d.textContent = text;
    log.appendChild(d); log.scrollTop = log.scrollHeight;
  }
  function inferMime(file) {
    if (file.type) return file.type;
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    return { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json" }[ext] || "";
  }

  attachBtn.addEventListener("click", () => picker.click());
  barClear.addEventListener("click", clear);
  picker.addEventListener("change", () => {
    const f = picker.files && picker.files[0];
    if (!f) return;
    if (f.size > MAX_BYTES) { addMsg("err", "File is too large. Maximum size is 4 MB."); clear(); return; }
    selected = f;
    barName.textContent = `Attached: ${f.name} (${Math.max(1, Math.round(f.size / 1024))} KB)`;
    bar.hidden = false;
    input.placeholder = "Ask about this file (or tap Analyze)";
  });

  barSend.addEventListener("click", async () => {
    if (!selected) return;
    const f = selected;
    const question = input.value.trim() || "Summarize this file.";
    barSend.disabled = true;
    addMsg("user", `[File: ${f.name}] ${question}`);
    input.value = "";
    try {
      const buf = await f.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      const data = btoa(bin);
      const r = await fetch("/api/files/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: f.name, mimeType: inferMime(f), data, question }),
      });
      const out = await r.json().catch(() => ({}));
      if (r.status === 401) { location.reload(); return; }
      if (!r.ok) throw new Error(out.error || "Could not analyze file.");
      addMsg("ai", out.reply);
    } catch (e) {
      addMsg("err", e.message);
    } finally {
      barSend.disabled = false;
      input.placeholder = "Message MD AI";
      clear();
    }
  });
})();
