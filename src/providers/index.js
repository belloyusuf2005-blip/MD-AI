// Provider registry with Gemini primary and optional Groq / OpenRouter fallbacks.
const config = require("../config");
const providers = {
  gemini: require("./gemini"),
  groq: require("./groq"),
  openrouter: require("./openrouter"),
};

function getProvider(name) {
  const key = (name || config.provider || "gemini").toLowerCase();
  const p = providers[key];
  if (!p) throw Object.assign(new Error(`Unknown AI_PROVIDER "${key}". Supported: ${Object.keys(providers).join(", ")}.`), { status: 500 });
  return p;
}

// Ordered list of providers to try: primary first, then configured fallbacks.
function candidateProviders() {
  const primary = (config.provider || "gemini").toLowerCase();
  const names = [primary];
  const fbRaw = (config.fallbackProvider || "").trim().toLowerCase();
  if (fbRaw === "none") return names.filter((n) => providers[n]).map((n) => providers[n]);
  const fbList = fbRaw
    ? fbRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : Object.keys(providers).filter((n) => n !== primary);
  for (const n of fbList) {
    if (providers[n] && !names.includes(n) && providers[n].configured()) names.push(n);
  }
  return names.filter((n) => providers[n]).map((n) => providers[n]);
}

async function chatWithFallback(args) {
  const list = candidateProviders();
  if (!list.length) throw Object.assign(new Error(`Unknown AI_PROVIDER "${config.provider}".`), { status: 500 });
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (!p.configured()) {
      lastErr = Object.assign(new Error(`No API key is set for ${p.name}.`), { status: 500 });
      continue;
    }
    try {
      const reply = await p.chat(args);
      return { reply, provider: p.name, model: p.model(), fallbackUsed: i > 0 };
    } catch (err) {
      lastErr = err;
      if (i < list.length - 1) console.warn(`Provider ${p.name} failed, trying fallback:`, err.message);
    }
  }
  throw lastErr || Object.assign(new Error("No AI provider is configured."), { status: 500 });
}

async function streamWithFallback({ onDelta, ...args }) {
  const list = candidateProviders();
  if (!list.length) throw Object.assign(new Error(`Unknown AI_PROVIDER "${config.provider}".`), { status: 500 });
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (!p.configured()) {
      lastErr = Object.assign(new Error(`No API key is set for ${p.name}.`), { status: 500 });
      continue;
    }
    let emitted = false;
    try {
      const fn = p.streamChat || p.chat;
      const reply = await fn({
        ...args,
        onDelta: (d) => { emitted = true; if (onDelta) onDelta(d); },
      });
      if (!emitted && onDelta && reply) onDelta(reply);
      return { reply, provider: p.name, model: p.model(), fallbackUsed: i > 0 };
    } catch (err) {
      lastErr = err;
      if (emitted) throw err; // never splice a second provider's stream onto a partial answer
      if (i < list.length - 1) console.warn(`Provider ${p.name} stream failed, trying fallback:`, err.message);
    }
  }
  throw lastErr || Object.assign(new Error("No AI provider is configured."), { status: 500 });
}

function providerSummary() {
  return Object.values(providers).map((p) => ({
    name: p.name,
    model: p.model(),
    configured: p.configured(),
    primary: p.name === (config.provider || "gemini").toLowerCase(),
  }));
}

module.exports = { getProvider, candidateProviders, chatWithFallback, streamWithFallback, providerSummary };
