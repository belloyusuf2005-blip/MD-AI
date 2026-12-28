// Shared helper for OpenAI-compatible chat APIs (Groq, OpenRouter).
// Zero external dependencies; uses Node 18+ built-in fetch and Web Streams.

function toMessages(system, messages) {
  const out = [];
  if (system) out.push({ role: "system", content: system });
  for (const m of messages) {
    out.push({ role: m.role === "assistant" ? "assistant" : "user", content: m.text || "" });
  }
  return out;
}

async function callJson({ url, key, model, system, messages, extraHeaders = {}, label }) {
  let r, data;
  try {
    r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...extraHeaders },
      body: JSON.stringify({ model, messages: toMessages(system, messages), stream: false }),
      signal: AbortSignal.timeout(45000),
    });
    data = await r.json();
  } catch (err) {
    console.error(`${label} network failure:`, err.message);
    throw Object.assign(new Error(`Could not reach ${label}. Check the connection and try again.`), { status: 502 });
  }
  if (!r.ok) {
    const msg = (data && data.error && data.error.message) || `${label} returned an error.`;
    console.error(`${label} error:`, r.status, msg);
    throw Object.assign(new Error(`${label} error (${r.status}). ${msg}`), { status: 502 });
  }
  const reply = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "").trim();
  if (!reply) throw Object.assign(new Error(`${label} returned an empty answer. Try rephrasing.`), { status: 502 });
  return reply;
}

async function callStream({ url, key, model, system, messages, extraHeaders = {}, label, onDelta, signal }) {
  let r;
  try {
    r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream", Authorization: `Bearer ${key}`, ...extraHeaders },
      body: JSON.stringify({ model, messages: toMessages(system, messages), stream: true }),
      signal: signal || AbortSignal.timeout(60000),
    });
  } catch (err) {
    console.error(`${label} stream network failure:`, err.message);
    throw Object.assign(new Error(`Could not reach ${label}.`), { status: 502 });
  }
  if (!r.ok || !r.body) {
    let msg = `${label} returned an error.`;
    try { const d = await r.json(); msg = (d && d.error && d.error.message) || msg; } catch {}
    console.error(`${label} stream error:`, r.status, msg);
    throw Object.assign(new Error(`${label} error (${r.status}). ${msg}`), { status: 502 });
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
        const json = JSON.parse(raw);
        const delta = json.choices && json.choices[0] && json.choices[0].delta && json.choices[0].delta.content;
        if (delta) { full += delta; if (onDelta) onDelta(delta); }
      } catch {}
    }
  }
  const reply = full.trim();
  if (!reply) throw Object.assign(new Error(`${label} returned an empty answer.`), { status: 502 });
  return reply;
}

module.exports = { callJson, callStream };
