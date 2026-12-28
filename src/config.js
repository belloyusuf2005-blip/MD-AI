// All settings come from environment variables (host Secrets). Nothing secret lives in code.
const env = process.env;
module.exports = {
  port: Number(env.PORT) || 3000,
  ownerPassword: env.OWNER_PASSWORD || "",
  sessionSecret: env.SESSION_SECRET || "",
  provider: (env.AI_PROVIDER || "gemini").toLowerCase(),
  fallbackProvider: (env.FALLBACK_PROVIDER || "").toLowerCase(),
  geminiKey: env.GEMINI_API_KEY || "",
  geminiModel: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  groqKey: env.GROQ_API_KEY || "",
  groqModel: env.GROQ_MODEL || "llama-3.3-70b-versatile",
  openrouterKey: env.OPENROUTER_API_KEY || "",
  openrouterModel: env.OPENROUTER_MODEL || "meta-llama/llama-3.3-70b-instruct:free",
  tavilyKey: env.TAVILY_API_KEY || "",
  braveKey: env.BRAVE_SEARCH_API_KEY || "",
  databaseUrl: env.DATABASE_URL || "",
  sessionDays: 7,
  problems() {
    const p = [];
    if (!this.ownerPassword) p.push("OWNER_PASSWORD is not set. Login is disabled.");
    if (this.sessionSecret.length < 32) p.push("SESSION_SECRET must be at least 32 characters. Login is disabled.");
    if (!this.geminiKey && !this.groqKey && !this.openrouterKey) {
      p.push("No AI API key is set (GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY). Chat will return an error.");
    }
    return p;
  },
  authReady() {
    return Boolean(this.ownerPassword) && this.sessionSecret.length >= 32;
  },
};