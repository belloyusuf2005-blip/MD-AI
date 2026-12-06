const fs = require("fs");
const path = require("path");
const config = require("./config");
const auth = require("./auth");
const { sendJson, readJson, clientIp } = require("./http");
const { createLimiter } = require("./ratelimit");
const { getProvider } = require("./providers");

const PUBLIC = path.join(__dirname, "..", "public");
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
const loginLimit = createLimiter(5, 60000);
const chatLimit = createLimiter(20, 60000);

function systemPrompt(clientTime) {
  return "You are MD AI, a personal assistant with a calm, sharp, helpful voice. Be concise and clear. " +
    "Write plain text without markdown symbols, because replies may be read aloud. " +
    "First work out what the user needs: a direct answer, a plan, research, or an action. If the request is ambiguous, ask one short clarifying question. " +
    "Be honest about your limits: you cannot yet browse the internet, remember across conversations, set reminders, open apps, or access files or the phone. " +
    "If asked to do one of these, say plainly that it is not available yet and offer the closest help you can give in the chat. " +
    "Never claim to have done something you did not do. If you are unsure, say so." +
    (clientTime ? ` The user's current local date and time: ${clientTime}.` : "");
}
const MAX_MESSAGES = 20, MAX_CHARS = 4000;

function serveStatic(req, res, pathname) {
  const rel = pathname === "/" ? "/index.html" : pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return sendJson(res, 403, { error: "Forbidden." });
  fs.readFile(file, (err, buf) => {
    if (err) return sendJson(res, 404, { error: "Not found." });
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "X-Content-Type-Options": "nosniff" });
    res.end(buf);
  });
}

async function handle(req, res) {
  const { pathname } = new URL(req.url, "http://localhost");
  const route = `${req.method} ${pathname}`;

  if (route === "GET /api/health") return sendJson(res, 200, { ok: true });

  if (route === "POST /api/login") {
    if (!config.authReady()) return sendJson(res, 503, { error: "Server is not configured. Set OWNER_PASSWORD and SESSION_SECRET (32+ characters) in Secrets." });
    if (!loginLimit(clientIp(req))) return sendJson(res, 429, { error: "Too many attempts. Wait a minute and try again." });
    const body = await readJson(req);
    if (typeof body.password !== "string" || !auth.passwordMatches(body.password)) return sendJson(res, 401, { error: "Wrong password." });
    return sendJson(res, 200, { ok: true }, { "Set-Cookie": auth.loginCookie(req) });
  }

  if (route === "POST /api/logout") return sendJson(res, 200, { ok: true }, { "Set-Cookie": auth.logoutCookie(req) });

  if (pathname.startsWith("/api/")) {
    if (!auth.isAuthenticated(req)) return sendJson(res, 401, { error: "Please log in." });

    if (route === "GET /api/status") {
      let provider = { name: config.provider, configured: false, model: "" };
      try { const p = getProvider(); provider = { name: p.name, configured: p.configured(), model: p.model() }; } catch {}
      return sendJson(res, 200, { ok: true, provider });
    }

    if (route === "POST /api/chat") {
      if (!chatLimit(clientIp(req))) return sendJson(res, 429, { error: "Too many requests. Wait a minute and try again." });
      const body = await readJson(req);
      const messages = (Array.isArray(body.messages) ? body.messages : [])
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
        .slice(-MAX_MESSAGES)
        .map((m) => ({ role: m.role, text: m.text.slice(0, MAX_CHARS) }));
      if (!messages.length || messages[messages.length - 1].role !== "user") return sendJson(res, 400, { error: "Send at least one user message." });
      try {
        const clientTime = String(body.clientTime || "").replace(/[^\x20-\x7E]/g, "").slice(0, 80);
        const reply = await getProvider().chat({ system: systemPrompt(clientTime), messages });
        return sendJson(res, 200, { reply });
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message });
      }
    }
    return sendJson(res, 404, { error: "Unknown endpoint." });
  }

  if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });
  return serveStatic(req, res, decodeURIComponent(pathname));
}

module.exports = { handle };