const fs = require("fs");
const path = require("path");
const config = require("./config");
const auth = require("./auth");
const { sendJson, readJson, clientIp } = require("./http");
const { createLimiter } = require("./ratelimit");
const { getProvider } = require("./providers");
const memory = require("./memory");
const productivity = require("./productivity");
const devices = require("./devices");
const research = require("./research");
const files = require("./files");
const automations = require("./automations");
const icons = require("./icons");
const ARCH_HTML = path.join(__dirname, "..", "architecture", "public", "index.html");
const archLimit = createLimiter(20, 60000);
let archState = null;
function loadArch() {
  if (archState) return archState;
  try {
    const mod = require("../architecture/ask.cjs");
    archState = { ask: mod.ask, error: null };
  } catch (err) {
    archState = { ask: null, error: "Architecture data (architecture/data/nbc-chunks.json) is damaged or truncated. Replace it with the complete JSON file." };
    console.warn("Architecture module disabled:", err.message);
  }
  return archState;
}

const PUBLIC = path.join(__dirname, "..", "public");
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json; charset=utf-8", ".json": "application/json; charset=utf-8", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2" };
const loginLimit = createLimiter(5, 60000);
const chatLimit = createLimiter(20, 60000);

function systemPrompt(clientTime, memoryContext) {
  return "You are MD AI, a personal assistant with a calm, sharp, helpful voice. Be concise and clear. " +
    "Write plain text without markdown symbols, because replies may be read aloud. " +
    "First work out what the user needs: a direct answer, a plan, research, or an action. If the request is ambiguous, ask one short clarifying question. " +
    "Be honest about your limits: you cannot yet set reminders. Web research only runs when the user starts a message with \"research: ...\" (if a search key is configured on the server). Phone actions (like \"open YouTube\" or \"go back\") only happen when the user types that command directly; you cannot do them yourself, so never claim you opened or navigated anything. You can only remember what appears under saved memories below; the user saves a memory by saying \"remember that ...\" or using the Memory screen. " +
    "If asked to do one of these, say plainly that it is not available yet and offer the closest help you can give in the chat. " +
    "The user adds tasks and notes by typing \"add task: ...\" or \"note: ...\" or with the Tasks screen; you cannot create or change them yourself, so never claim you added one. " +
    "Never claim to have done something you did not do. If you are unsure, say so." +
    (clientTime ? ` The user's current local date and time: ${clientTime}.` : "") +
    (memoryContext ? "\n\n" + memoryContext : "");
}
const MAX_MESSAGES = 20, MAX_CHARS = 4000;

function serveStatic(req, res, pathname) {
  if (pathname.startsWith("/icons/")) { // app icons are drawn in code (src/icons.js)
    const img = icons.get(pathname.slice(7));
    if (!img) return sendJson(res, 404, { error: "Not found." });
    res.writeHead(200, { "Content-Type": "image/png", "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=86400" });
    return res.end(img);
  }
  const rel = pathname === "/" ? "/index.html" : pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return sendJson(res, 403, { error: "Forbidden." });
  fs.readFile(file, (err, buf) => {
    if (err) return sendJson(res, 404, { error: "Not found." });
    const headers = { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" };
    if (rel === "/sw.js" || rel === "/manifest.webmanifest" || rel === "/offline.html") headers["Cache-Control"] = "no-cache"; // updates reach installed apps quickly
    res.writeHead(200, headers);
    res.end(buf);
  });
}

async function handleMemories(req, res, pathname) {
  const store = memory.getStore();
  if (!store) {
    if (req.method === "GET") return sendJson(res, 200, { enabled: false, memories: [] });
    return sendJson(res, 503, { error: "Memory is not connected yet. Add DATABASE_URL in your host's environment settings." });
  }
  try {
    if (pathname === "/api/memories" && req.method === "GET") {
      const q = new URL(req.url, "http://localhost").searchParams.get("q") || "";
      return sendJson(res, 200, { enabled: true, memories: await store.list(q.slice(0, 100)) });
    }
    if (pathname === "/api/memories" && req.method === "POST") {
      const body = await readJson(req);
      const category = body.category === undefined ? "note" : body.category;
      const problem = memory.validate(body.text, category);
      if (problem) return sendJson(res, 400, { error: problem });
      if ((await store.count()) >= memory.MAX_ITEMS) return sendJson(res, 409, { error: "Memory is full. Delete some memories first." });
      return sendJson(res, 201, { memory: await store.add(body.text.trim(), category) });
    }
    const m = /^\/api\/memories\/(\d{1,15})$/.exec(pathname);
    if (m && req.method === "PATCH") {
      const body = await readJson(req);
      const problem = memory.validate(body.text);
      if (problem) return sendJson(res, 400, { error: problem });
      const updated = await store.update(m[1], body.text.trim());
      return updated ? sendJson(res, 200, { memory: updated }) : sendJson(res, 404, { error: "Memory not found." });
    }
    if (m && req.method === "DELETE") {
      return (await store.remove(m[1])) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: "Memory not found." });
    }
    return sendJson(res, 405, { error: "Method not allowed." });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message });
  }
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

  if (pathname.startsWith("/api/device/")) return devices.handleDevice(req, res, pathname);

  if (pathname.startsWith("/api/")) {
    if (!auth.isAuthenticated(req)) return sendJson(res, 401, { error: "Please log in." });

    if (route === "GET /api/status") {
      let provider = { name: config.provider, configured: false, model: "" };
      try { const p = getProvider(); provider = { name: p.name, configured: p.configured(), model: p.model() }; } catch {}
      const arch = loadArch();
      return sendJson(res, 200, {
        ok: true,
        provider,
        memory: { enabled: memory.enabled() },
        research: { enabled: research.enabled(), provider: research.searchProvider() },
        architecture: { enabled: Boolean(arch.ask), error: arch.error },
      });
    }

    if (pathname === "/api/memories" || pathname.startsWith("/api/memories/")) return handleMemories(req, res, pathname);
    if (/^\/api\/(tasks|notes)(\/|$)/.test(pathname)) return productivity.handle(req, res, pathname);
    if (/^\/api\/devices(\/|$)/.test(pathname)) return devices.handleOwner(req, res, pathname);
    if (/^\/api\/automations(\/|$)/.test(pathname)) return automations.handle(req, res, pathname);
    if (pathname === "/api/research") return research.handle(req, res);
    if (pathname === "/api/files/analyze") return files.handle(req, res);
    if (pathname === "/api/architecture/ask") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." });
      if (!archLimit(clientIp(req))) return sendJson(res, 429, { error: "Too many questions. Wait a minute." });
      try {
        const arch = loadArch();
        if (!arch.ask) return sendJson(res, 503, { error: arch.error });
        const body = await readJson(req, 10 * 1024);
        const q = String(body.question || "").trim().slice(0, 500);
        if (q.length < 3) return sendJson(res, 400, { error: "Please type a question." });
        return sendJson(res, 200, await arch.ask(q));
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message });
      }
    }

    if (route === "POST /api/chat") {
      if (!chatLimit(clientIp(req))) return sendJson(res, 429, { error: "Too many requests. Wait a minute and try again." });
      const body = await readJson(req);
      const messages = (Array.isArray(body.messages) ? body.messages : [])
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
        .slice(-MAX_MESSAGES)
        .map((m) => ({ role: m.role, text: m.text.slice(0, MAX_CHARS) }));
      if (!messages.length || messages[messages.length - 1].role !== "user") return sendJson(res, 400, { error: "Send at least one user message." });
      const last = messages[messages.length - 1].text;
      const toRemember = memory.parseRemember(last);
      if (toRemember !== null) {
        const store = memory.getStore();
        if (!store) return sendJson(res, 503, { error: "Memory is not connected yet. Add DATABASE_URL in your host's environment settings." });
        const problem = memory.validate(toRemember);
        if (problem) return sendJson(res, 200, { reply: problem, saved: false });
        try {
          if ((await store.count()) >= memory.MAX_ITEMS) return sendJson(res, 409, { error: "Memory is full. Delete some memories first." });
          await store.add(toRemember, "note");
          return sendJson(res, 200, { reply: `Saved to memory: ${toRemember}`, saved: true });
        } catch (err) { return sendJson(res, err.status || 500, { error: err.message }); }
      }
      const autoCmd = await automations.runChatTrigger(last);
      if (autoCmd) return sendJson(res, autoCmd.status, autoCmd.body);
      const prodCmd = await productivity.chatCommand(last);
      if (prodCmd) {
        if (prodCmd.body && prodCmd.body.saved && /^Added task:/i.test(prodCmd.body.reply || "")) {
          await automations.runTaskAdded(prodCmd.body.reply.slice(12));
        }
        return sendJson(res, prodCmd.status, prodCmd.body);
      }
      const cmd = await devices.chatCommand(last) || await research.chatCommand(last);
      if (cmd) return sendJson(res, cmd.status, cmd.body);
      try {
        let memoryContext = "";
        const store = memory.getStore();
        if (store) { try { memoryContext = memory.buildContext(await store.recent(40)); } catch (e) { console.error("Memory lookup failed:", e.message); } }
        const clientTime = String(body.clientTime || "").replace(/[^\x20-\x7E]/g, "").slice(0, 80);
        const reply = await getProvider().chat({ system: systemPrompt(clientTime, [memoryContext, await productivity.buildContext()].filter(Boolean).join("\n\n")), messages });
        return sendJson(res, 200, { reply });
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message });
      }
    }
    return sendJson(res, 404, { error: "Unknown endpoint." });
  }

  if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });
  if (pathname === "/architecture") {
    if (!auth.isAuthenticated(req)) {
      res.writeHead(302, { Location: "/", "Cache-Control": "no-store" });
      return res.end();
    }
    return fs.readFile(ARCH_HTML, (err, buf) => {
      if (err) return sendJson(res, 404, { error: "Architecture page not found." });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" });
      res.end(buf);
    });
  }
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { return sendJson(res, 400, { error: "Bad request." }); }
  return serveStatic(req, res, decoded);
}

module.exports = { handle };