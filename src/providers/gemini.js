const config = require("../config");

function buildBody(system, messages) {
  return JSON.stringify({
    systemInstruction: { parts: [{ text: system }] },
    contents: messages.map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: Array.isArray(m.parts) ? m.parts : [{ text: m.text }],
    })),
  });
}

async function chat({ system, messages }) {
  if (!config.geminiKey) throw Object.assign(new Error("Server has no GEMINI_API_KEY set. Add it in your host's Secrets."), { status: 500 });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`;
  let r, data;
  try {
    r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": config.geminiKey },
      body: buildBody(system, messages),
      signal: AbortSignal.timeout(45000),
    });
    data = await r.json();
  } catch (err) {
    console.error("Gemini network failure:", err.message);
    throw Object.assign(new Error("Could not reach the AI provider. Check the connection and try again."), { status: 502 });
  }
  if (!r.ok) {
    const msg = (data.error && data.error.message) || "Gemini returned an error.";
    console.error("Gemini error:", r.status, msg);
    throw Object.assign(new Error(`AI provider error (${r.status}). ${msg}`), { status: 502 });
  }
  const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
  const reply = parts ? parts.map((p) => p.text || "").join("").trim() : "";
  if (!reply) throw Object.assign(new Error("The AI returned an empty answer. Try rephrasing."), { status: 502 });
  return reply;
}

async function streamChat({ system, messages, onDelta, signal }) {
  if (!config.geminiKey) throw Object.assign(new Error("Server has no GEMINI_API_KEY set. Add it in your host's Secrets."), { status: 500 });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:streamGenerateContent?alt=sse`;
  let r;
  try {
    r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream", "x-goog-api-key": config.geminiKey },
      body: buildBody(system, messages),
      signal: signal || AbortSignal.timeout(60000),
    });
  } catch (err) {
    console.error("Gemini stream network failure:", err.message);
    throw Object.assign(new Error("Could not reach Gemini."), { status: 502 });
  }
  if (!r.ok || !r.body) {
    let msg = "Gemini returned an error.";
    try { const d = await r.json(); msg = (d && d.error && d.error.message) || msg; } catch {}
    console.error("Gemini stream error:", r.status, msg);
    throw Object.assign(new Error(`AI provider error (${r.status}). ${msg}`), { status: 502 });
  }
  const decoder = new TextDecoder();
  let buf = "", full = "";
  for await (const chunk of r.body) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      const raw = line.slice(5).trim();
      if (!raw || raw === "[DONE]") continue;
      try {
        const data = JSON.parse(raw);
        const parts = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
        const delta = parts ? parts.map((p) => p.text || "").join("") : "";
        if (delta) { full += delta; if (onDelta) onDelta(delta); }
      } catch {}
    }
  }
  const reply = full.trim();
  if (!reply) throw Object.assign(new Error("The AI returned an empty answer. Try rephrasing."), { status: 502 });
  return reply;
}

module.exports = { name: "gemini", model: () => config.geminiModel, configured: () => Boolean(config.geminiKey), chat, streamChat };
