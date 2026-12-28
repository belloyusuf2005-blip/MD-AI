const config = require("../config");
const { callJson, callStream } = require("./openaiCompat");

const URL = "https://openrouter.ai/api/v1/chat/completions";

function ensureKey() {
  if (!config.openrouterKey) throw Object.assign(new Error("Server has no OPENROUTER_API_KEY set."), { status: 500 });
}

module.exports = {
  name: "openrouter",
  model: () => config.openrouterModel,
  configured: () => Boolean(config.openrouterKey),
  chat({ system, messages }) {
    ensureKey();
    return callJson({
      url: URL,
      key: config.openrouterKey,
      model: config.openrouterModel,
      system,
      messages,
      extraHeaders: { "X-Title": "MD AI" },
      label: "OpenRouter",
    });
  },
  streamChat({ system, messages, onDelta, signal }) {
    ensureKey();
    return callStream({
      url: URL,
      key: config.openrouterKey,
      model: config.openrouterModel,
      system,
      messages,
      extraHeaders: { "X-Title": "MD AI" },
      label: "OpenRouter",
      onDelta,
      signal,
    });
  },
};
