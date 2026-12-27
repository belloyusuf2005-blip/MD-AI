const config = require("../config");

async function chat({ system, messages }) {
  if (!config.geminiKey) throw Object.assign(new Error("Server has no GEMINI_API_KEY set. Add it in your host's Secrets."), { status: 500 });
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent`;
  let r, data;
  try {
    r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": config.geminiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: messages.map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: Array.isArray(m.parts) ? m.parts : [{ text: m.text }],
        })),
      }),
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

module.exports = { name: "gemini", model: () => config.geminiModel, configured: () => Boolean(config.geminiKey), chat };
