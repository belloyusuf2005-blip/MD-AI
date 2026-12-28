const config = require("../config");
const { callJson, callStream } = require("./openaiCompat");

const URL = "https://api.groq.com/openai/v1/chat/completions";

function ensureKey() {
  if (!config.groqKey) throw Object.assign(new Error("Server has no GROQ_API_KEY set."), { status: 500 });
}

module.exports = {
  name: "groq",
  model: () => config.groqModel,
  configured: () => Boolean(config.groqKey),
  chat({ system, messages }) {
    ensureKey();
    return callJson({ url: URL, key: config.groqKey, model: config.groqModel, system, messages, label: "Groq" });
  },
  streamChat({ system, messages, onDelta, signal }) {
    ensureKey();
    return callStream({ url: URL, key: config.groqKey, model: config.groqModel, system, messages, label: "Groq", onDelta, signal });
  },
};
