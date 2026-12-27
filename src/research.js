// Web research with numbered citations, reusing the citation pattern from architecture/ask.cjs.
// Requires an optional search API key on the server (TAVILY_API_KEY or BRAVE_SEARCH_API_KEY).
const config = require("./config");
const { getProvider } = require("./providers");
const { sendJson, readJson, clientIp } = require("./http");
const { createLimiter } = require("./ratelimit");

const researchLimit = createLimiter(10, 60000);
const NO_KEY = "Web research is not configured yet. Add TAVILY_API_KEY or BRAVE_SEARCH_API_KEY in your host's environment settings.";

const SYSTEM = `You are the Research assistant inside MD AI. Answer the user's question using ONLY the web search excerpts provided below.
Rules:
- Base every factual claim on the excerpts. Cite sources inline like [1] or [2].
- If the excerpts do not contain enough information, say so plainly. Never invent facts, dates, or URLs.
- Write concise plain text without markdown symbols, because replies may be read aloud.
- Do not repeat the full source list; the app displays sources beneath your answer.`;

function searchProvider() {
  if (config.tavilyKey) return "tavily";
  if (config.braveKey) return "brave";
  return null;
}

function enabled() {
  return Boolean(searchProvider());
}

async function fetchTavily(query, fetchFn) {
  const r = await fetchFn("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: config.tavilyKey, query, max_results: 5, search_depth: "basic" }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw Object.assign(new Error(`Search provider error (${r.status}).`), { status: 502 });
  const data = await r.json();
  return (Array.isArray(data.results) ? data.results : []).slice(0, 5).map((x, i) => ({
    index: i + 1,
    title: String(x.title || "Untitled").slice(0, 140),
    url: String(x.url || ""),
    preview: String(x.content || "").replace(/\s+/g, " ").trim().slice(0, 320),
  })).filter((x) => /^https?:\/\//i.test(x.url));
}

async function fetchBrave(query, fetchFn) {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`;
  const r = await fetchFn(url, {
    method: "GET",
    headers: { "Accept": "application/json", "X-Subscription-Token": config.braveKey },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw Object.assign(new Error(`Search provider error (${r.status}).`), { status: 502 });
  const data = await r.json();
  const rows = (data.web && Array.isArray(data.web.results)) ? data.web.results : [];
  return rows.slice(0, 5).map((x, i) => ({
    index: i + 1,
    title: String(x.title || "Untitled").slice(0, 140),
    url: String(x.url || ""),
    preview: String(x.description || "").replace(/\s+/g, " ").trim().slice(0, 320),
  })).filter((x) => /^https?:\/\//i.test(x.url));
}

async function research(rawQuery, deps = {}) {
  const query = String(rawQuery || "").trim().slice(0, 400);
  if (query.length < 3) throw Object.assign(new Error("Please type a search question (at least 3 characters)."), { status: 400 });
  const kind = deps.providerName || searchProvider();
  if (!kind) throw Object.assign(new Error(NO_KEY), { status: 503 });
  const fetchFn = deps.fetch || fetch;
  const ai = deps.ai || getProvider();

  const sources = kind === "tavily" ? await fetchTavily(query, fetchFn) : await fetchBrave(query, fetchFn);
  if (!sources.length) return { answer: "No relevant web results were found. Try different wording.", sources: [], provider: kind };

  const context = sources.map((s) => `[${s.index}] ${s.title} (${s.url})\n${s.preview}`).join("\n\n");
  const answer = await ai.chat({
    system: SYSTEM,
    messages: [{ role: "user", text: `Question: ${query}\n\nWeb excerpts:\n${context}` }],
  });
  return { answer, sources, provider: kind };
}

function formatForChat(result) {
  if (!result.sources.length) return result.answer;
  const list = result.sources.map((s) => `[${s.index}] ${s.title} - ${s.url}`).join("\n");
  return `${result.answer}\n\nSources:\n${list}`;
}

const RESEARCH_RE = /^\s*(?:please\s+)?(?:research|search\s+(?:the\s+)?web(?:\s+for)?)\s*[:\-]?\s+([\s\S]{3,400})$/i;
async function chatCommand(text, deps) {
  const m = RESEARCH_RE.exec(text || "");
  if (!m) return null;
  try {
    const out = await research(m[1], deps);
    return { status: 200, body: { reply: formatForChat(out), sources: out.sources } };
  } catch (err) {
    return { status: err.status || 500, body: { error: err.message } };
  }
}

async function handle(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." });
  if (!researchLimit(clientIp(req))) return sendJson(res, 429, { error: "Too many research requests. Wait a minute." });
  try {
    const body = await readJson(req);
    return sendJson(res, 200, await research(body.query));
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message });
  }
}

module.exports = { enabled, searchProvider, research, formatForChat, chatCommand, handle };
