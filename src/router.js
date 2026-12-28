const fs = require("fs");
const path = require("path");
const config = require("./config");
const auth = require("./auth");
const { sendJson, readJson, clientIp } = require("./http");
const { createLimiter } = require("./ratelimit");
const { getProvider, chatWithFallback, streamWithFallback, providerSummary } = require("./providers");
const memory = require("./memory");
const productivity = require("./productivity");
const devices = require("./devices");
const research = require("./research");
const files = require("./files");
const automations = require("./automations");
const icons = require("./icons");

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

function sseEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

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
    if (rel === "/sw.js" || rel === "/manifest.webmanifest" || rel === "/offline.html") headers["Cache-Control"] = "no-cache";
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
    const cookie = await auth.createLoginCookie(req);
    return sendJson(res, 200, { ok: true }, { "Set-Cookie": cookie });
  }

  if (route === "POST /api/logout") {
    const cookie = await auth.revokeCurrentSession(req);
    return sendJson(res, 200, { ok: true }, { "Set-Cookie": cookie });
  }

  if (pathname.startsWith("/api/device/")) return devices.handleDevice(req, res, pathname);

  if (pathname.startsWith("/api/")) {
    const session = await auth.verifyRequest(req);
    if (!session) return sendJson(res, 401, { error: "Please log in." });

    if (route === "GET /api/status") {
      let provider = { name: config.provider, configured: false, model: "" };
      try { const p = getProvider(); provider = { name: p.name, configured: p.configured(), model: p.model() }; } catch {}
      const fallbacks = providerSummary().filter((p) => !p.primary && p.configured).map((p) => p.name);
      return sendJson(res, 200, {
        ok: true,
        provider,
        fallbacks,
        providers: providerSummary(),
        memory: { enabled: memory.enabled() },
        research: { enabled: research.enabled(), provider: research.searchProvider() },
        sessions: { persistent: Boolean(session.persistent) },
      });
    }

    if (route === "GET /api/sessions") {
      return sendJson(res, 200, await auth.listSessions(session.sidHash));
    }

    if (route === "POST /api/sessions/revoke-others") {
      const out = await auth.revokeOtherSessions(session.sidHash);
      return sendJson(res, out.ok ? 200 : 503, out);
    }

    if (pathname === "/api/memories" || pathname.startsWith("/api/memories/")) return handleMemories(req, res, pathname);
    if (/^\/api\/(tasks|notes)(\/|$)/.test(pathname)) return productivity.handle(req, res, pathname);
    if (/^\/api\/devices(\/|$)/.test(pathname)) return devices.handleOwner(req, res, pathname);
    if (/^\/api\/automations(\/|$)/.test(pathname)) return automations.handle(req, res, pathname);
    if (pathname === "/api/research") return research.handle(req, res);
    if (pathname === "/api/files/analyze") return files.handle(req, res);

    if (route === "POST /api/chat") {
      if (!chatLimit(clientIp(req))) return sendJson(res, 429, { error: "Too many requests. Wait a minute and try again." });
      const body = await readJson(req);
      const wantStream = body.stream === true || String(req.headers.accept || "").includes("text/event-stream");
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

      let memoryContext = "";
      const store = memory.getStore();
      if (store) { try { memoryContext = memory.buildContext(await store.recent(40)); } catch (e) { console.error("Memory lookup failed:", e.message); } }
      const clientTime = String(body.clientTime || "").replace(/[^\x20-\x7E]/g, "").slice(0, 80);
      const system = systemPrompt(clientTime, [memoryContext, await productivity.buildContext()].filter(Boolean).join("\n\n"));

      if (wantStream) {
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        const ac = new AbortController();
        req.on("close", () => ac.abort());
        try {
          const out = await streamWithFallback({
            system,
            messages,
            signal: ac.signal,
            onDelta: (text) => { if (!res.writableEnded) sseEvent(res, "delta", { text }); },
          });
          if (!res.writableEnded) sseEvent(res, "done", out);
        } catch (err) {
          if (!res.writableEnded) sseEvent(res, "error", { error: err.message });
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      try {
        const out = await chatWithFallback({ system, messages });
        return sendJson(res, 200, out);
      } catch (err) {
        return sendJson(res, err.status || 500, { error: err.message });
      }
    }
    return sendJson(res, 404, { error: "Unknown endpoint." });
  }

  if (req.method !== "GET") return sendJson(res, 405, { error: "Method not allowed." });
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { return sendJson(res, 400, { error: "Bad request." }); }
  return serveStatic(req, res, decoded);
}

module.exports = { handle };
