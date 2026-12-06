// Provider registry. Add new providers here (one file each) in later phases.
const config = require("../config");
const providers = { gemini: require("./gemini") };

function getProvider() {
  const p = providers[config.provider];
  if (!p) throw Object.assign(new Error(`Unknown AI_PROVIDER "${config.provider}". Supported: ${Object.keys(providers).join(", ")}.`), { status: 500 });
  return p;
}
module.exports = { getProvider };
