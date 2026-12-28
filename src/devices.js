// Phone pairing, device tokens and the command queue for the Android companion.
const crypto = require("crypto");
const config = require("./config");
const { makeQuery } = require("./db");
const { sendJson, readJson, clientIp } = require("./http");
const { createLimiter } = require("./ratelimit");

const APPS = ["youtube", "chrome", "maps", "gmail", "camera", "settings", "calculator", "clock", "photos", "spotify", "whatsapp"];
const NAV_TARGETS = ["back", "home", "recents", "notifications", "quick_settings"];
const SPOTIFY_ACTIONS = ["play", "pause", "next", "previous", "search"];
const CAPABILITIES = ["open_app", "open_url", "navigate", "spotify", "whatsapp", "notify"];
const ONLINE_SECONDS = 30, CODE_TTL_MS = 5 * 60 * 1000, COMMAND_TTL_SECONDS = 120;
const NO_DB = "Devices are not connected yet. Add DATABASE_URL in your host's environment settings.";
const pairLimit = createLimiter(5, 60000), pollLimit = createLimiter(40, 60000), cmdLimit = createLimiter(30, 60000);

// ---------- pure logic ----------
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no look-alike characters
const codes = new Map(); // in-memory fallback when DATABASE_URL is not configured
function makeCode() {
  let code = "";
  for (let i = 0; i < 8; i++) code += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return code;
}
function newPairCode() {
  const now = Date.now();
  for (const [c, exp] of codes) if (exp < now) codes.delete(c);
  const code = makeCode();
  codes.set(code, now + CODE_TTL_MS);
  return { code, expiresInSeconds: CODE_TTL_MS / 1000 };
}
function useCode(raw) { // single use
  const code = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const exp = codes.get(code);
  if (!exp) return false;
  codes.delete(code);
  return exp >= Date.now();
}
async function createPairCode(s) {
  if (!s || !s.codeAdd) return newPairCode();
  const code = makeCode();
  await s.codeAdd(hashToken(code), Math.round(CODE_TTL_MS / 1000));
  return { code, expiresInSeconds: CODE_TTL_MS / 1000 };
}
async function consumePairCode(s, raw) {
  if (!s || !s.codeConsume) return useCode(raw);
  const code = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!code) return false;
  return s.codeConsume(hashToken(code));
}
const hashToken = (t) => crypto.createHash("sha256").update(t).digest("hex");
const newToken = () => "mdai_" + crypto.randomBytes(32).toString("base64url");

function cleanCommand(type, payload, capabilities) {
  const p = payload && typeof payload === "object" ? payload : {};
  if (!CAPABILITIES.includes(type)) return { error: "Unknown command type." };
  if (capabilities && !capabilities.includes(type)) return { error: "This device doesn't support that action." };
  if (type === "open_app") { const app = String(p.app || "").toLowerCase(); return APPS.includes(app) ? { type, payload: { app } } : { error: "That app isn't on the approved list." }; }
  if (type === "open_url") {
    let u; try { u = new URL(String(p.url || "")); } catch { return { error: "That isn't a valid link." }; }
    if (!/^https?:$/.test(u.protocol) || String(p.url).length > 2000) return { error: "Only http and https links up to 2000 characters are allowed." };
    return { type, payload: { url: u.toString() } };
  }
  if (type === "navigate") {
    const target = String(p.target || "").toLowerCase().replace(/\s+/g, "_");
    return NAV_TARGETS.includes(target) ? { type, payload: { target } } : { error: "Unknown navigation action." };
  }
  if (type === "spotify") {
    const action = String(p.action || "").toLowerCase();
    if (!SPOTIFY_ACTIONS.includes(action)) return { error: "Unknown Spotify action." };
    if (action === "search") {
      const query = String(p.query || "").trim();
      if (!query || query.length > 150) return { error: "Spotify search needs a query (1 to 150 characters)." };
      return { type, payload: { action, query } };
    }
    return { type, payload: { action } };
  }
  if (type === "whatsapp") {
    const phone = String(p.phone || "").replace(/[^0-9]/g, "");
    const message = String(p.message || "").trim();
    if (phone.length < 7 || phone.length > 15) return { error: "WhatsApp needs a phone number with 7 to 15 digits (include country code)." };
    if (!message || message.length > 1000) return { error: "WhatsApp message must be 1 to 1000 characters." };
    return { type, payload: { phone, message, autoSend: p.autoSend === true } };
  }
  const title = String(p.title || "").trim(), body = String(p.body || "").trim();
  if (!title || title.length > 80 || !body || body.length > 300) return { error: "A notification needs a title (80 characters max) and text (300 max)." };
  return { type, payload: { title, body } };
}
const online = (d) => d.seen_ago !== null && d.seen_ago !== undefined && Number(d.seen_ago) <= ONLINE_SECONDS;
const publicDevice = (d) => ({ id: String(d.id), name: d.name, platform: d.platform, capabilities: d.capabilities ? d.capabilities.split(",") : [], online: online(d), seenAgoSeconds: d.seen_ago === null || d.seen_ago === undefined ? null : Number(d.seen_ago), pairedAt: d.created_at });

// ---------- Postgres store ----------
function createPgStore() {
  const q = makeQuery([
    "CREATE TABLE IF NOT EXISTS devices (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL DEFAULT 'android', capabilities TEXT NOT NULL DEFAULT '', token_hash TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ, revoked_at TIMESTAMPTZ)",
    "CREATE TABLE IF NOT EXISTS commands (id BIGSERIAL PRIMARY KEY, device_id BIGINT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending', result TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL, delivered_at TIMESTAMPTZ, completed_at TIMESTAMPTZ)",
    "CREATE INDEX IF NOT EXISTS commands_device_status ON commands (device_id, status)",
    "CREATE TABLE IF NOT EXISTS pair_codes (code_hash TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL)",
  ]);
  const dcols = "id, name, platform, capabilities, created_at, EXTRACT(EPOCH FROM (now() - last_seen))::int AS seen_ago";
  const ccols = "id, device_id, type, payload, status, result, created_at, expires_at";
  return {
    codeAdd: async (hash, ttlSec) => {
      await q("DELETE FROM pair_codes WHERE expires_at < now()", []);
      await q("INSERT INTO pair_codes (code_hash, expires_at) VALUES ($1::text, now() + ($2::int * interval '1 second'))", [hash, ttlSec]);
    },
    codeConsume: async (hash) => (await q("DELETE FROM pair_codes WHERE code_hash = $1::text AND expires_at > now() RETURNING code_hash", [hash])).length > 0,
    deviceAdd: async (d) => (await q(`INSERT INTO devices (name, platform, capabilities, token_hash, last_seen) VALUES ($1::text, $2::text, $3::text, $4::text, now()) RETURNING ${dcols}`, [d.name, d.platform, d.capabilities, d.tokenHash]))[0],
    deviceByToken: async (h) => (await q(`SELECT ${dcols} FROM devices WHERE token_hash = $1::text AND revoked_at IS NULL`, [h]))[0] || null,
    deviceTouch: (id) => q("UPDATE devices SET last_seen = now() WHERE id = $1::bigint", [id]),
    deviceList: () => q(`SELECT ${dcols} FROM devices WHERE revoked_at IS NULL ORDER BY last_seen DESC NULLS LAST`, []),
    deviceGet: async (id) => (await q(`SELECT ${dcols} FROM devices WHERE id = $1::bigint AND revoked_at IS NULL`, [id]))[0] || null,
    deviceRename: async (id, name) => (await q(`UPDATE devices SET name = $2::text WHERE id = $1::bigint AND revoked_at IS NULL RETURNING ${dcols}`, [id, name]))[0] || null,
    deviceRevoke: async (id) => {
      const r = await q("UPDATE devices SET revoked_at = now() WHERE id = $1::bigint AND revoked_at IS NULL RETURNING id", [id]);
      if (r.length) await q("UPDATE commands SET status = 'cancelled', completed_at = now() WHERE device_id = $1::bigint AND status IN ('pending', 'delivered')", [id]);
      return r.length > 0;
    },
    deviceRotate: async (id, hash) => (await q("UPDATE devices SET token_hash = $2::text WHERE id = $1::bigint AND revoked_at IS NULL RETURNING id", [id, hash])).length > 0,
    deviceSetCaps: (id, caps) => q("UPDATE devices SET capabilities = $2::text WHERE id = $1::bigint AND revoked_at IS NULL", [id, caps]),
    cmdAdd: async (c) => (await q(`INSERT INTO commands (device_id, type, payload, expires_at) VALUES ($1::bigint, $2::text, $3::text, now() + ($4::int * interval '1 second')) RETURNING ${ccols}`, [c.deviceId, c.type, JSON.stringify(c.payload), c.ttl]))[0],
    cmdExpire: () => q("UPDATE commands SET status = 'expired', completed_at = now() WHERE status IN ('pending', 'delivered') AND expires_at < now()", []),
    cmdClaim: async (deviceId) => (await q(`UPDATE commands SET status = 'delivered', delivered_at = now() WHERE id = (SELECT id FROM commands WHERE device_id = $1::bigint AND status = 'pending' AND expires_at > now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING ${ccols}`, [deviceId]))[0] || null,
    cmdComplete: async (id, deviceId, ok, message) => (await q("UPDATE commands SET status = $3::text, result = $4::text, completed_at = now() WHERE id = $1::bigint AND device_id = $2::bigint AND status = 'delivered' RETURNING id", [id, deviceId, ok ? "succeeded" : "failed", message])).length > 0,
    cmdGet: async (id) => (await q(`SELECT ${ccols} FROM commands WHERE id = $1::bigint`, [id]))[0] || null,
    cmdRecent: (deviceId, n) => q(`SELECT ${ccols} FROM commands WHERE device_id = $1::bigint ORDER BY id DESC LIMIT $2::int`, [deviceId, n]),
  };
}
let store = null;
function getStore() { if (!store && config.databaseUrl) store = createPgStore(); return store; }
function setStore(s) { store = s; } // used by tests
const publicCommand = (c) => ({ id: String(c.id), type: c.type, payload: typeof c.payload === "string" ? JSON.parse(c.payload) : c.payload, status: c.status, result: c.result || null, expiresAt: c.expires_at });

// ---------- Owner routes (logged-in web user): /api/devices ----------
async function handleOwner(req, res, pathname) {
  const s = getStore();
  if (!s) return req.method === "GET" ? sendJson(res, 200, { enabled: false, devices: [] }) : sendJson(res, 503, { error: NO_DB });
  try {
    if (pathname === "/api/devices" && req.method === "GET") { await s.cmdExpire(); return sendJson(res, 200, { enabled: true, devices: (await s.deviceList()).map(publicDevice) }); }
    if (pathname === "/api/devices/pair-code" && req.method === "POST") return sendJson(res, 200, await createPairCode(s));
    const m = /^\/api\/devices\/(\d{1,15})(\/commands)?$/.exec(pathname);
    if (!m) return sendJson(res, 404, { error: "Unknown endpoint." });
    const id = m[1];
    if (!m[2]) {
      if (req.method === "DELETE") return (await s.deviceRevoke(id)) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: "Device not found." });
      if (req.method === "PATCH") {
        const name = String((await readJson(req)).name || "").trim();
        if (!name || name.length > 40) return sendJson(res, 400, { error: "Device name must be 1 to 40 characters." });
        const d = await s.deviceRename(id, name); return d ? sendJson(res, 200, { device: publicDevice(d) }) : sendJson(res, 404, { error: "Device not found." });
      }
    } else {
      if (req.method === "GET") { await s.cmdExpire(); return sendJson(res, 200, { commands: (await s.cmdRecent(id, 10)).map(publicCommand) }); }
      if (req.method === "POST") {
        if (!cmdLimit("owner")) return sendJson(res, 429, { error: "Too many commands. Wait a minute." });
        const body = await readJson(req);
        const d = await s.deviceGet(id);
        if (!d) return sendJson(res, 404, { error: "Device not found." });
        if (!online(d)) return sendJson(res, 409, { error: "That device looks offline. Open the MD AI app on the phone and tap Connect." });
        const c = cleanCommand(body.type, body.payload, d.capabilities ? d.capabilities.split(",") : []);
        if (c.error) return sendJson(res, 400, { error: c.error });
        return sendJson(res, 201, { command: publicCommand(await s.cmdAdd({ deviceId: id, type: c.type, payload: c.payload, ttl: COMMAND_TTL_SECONDS })) });
      }
    }
    return sendJson(res, 405, { error: "Method not allowed." });
  } catch (err) { return sendJson(res, err.status || 500, { error: err.message }); }
}

// ---------- Device routes (the Android app, Bearer token): /api/device/... ----------
async function handleDevice(req, res, pathname) {
  const s = getStore();
  if (!s) return sendJson(res, 503, { error: NO_DB });
  try {
    if (pathname === "/api/device/pair" && req.method === "POST") {
      if (!pairLimit(clientIp(req))) return sendJson(res, 429, { error: "Too many attempts. Wait a minute." });
      const b = await readJson(req);
      if (!(await consumePairCode(s, b.code))) return sendJson(res, 400, { error: "That code is wrong or expired. Make a new one in the Devices screen." });
      const name = String(b.name || "Android phone").trim().slice(0, 40) || "Android phone";
      const caps = (Array.isArray(b.capabilities) ? b.capabilities : []).filter((c) => CAPABILITIES.includes(c));
      const token = newToken();
      const d = await s.deviceAdd({ name, platform: "android", capabilities: caps.join(","), tokenHash: hashToken(token) });
      return sendJson(res, 201, { token, device: publicDevice(d) });
    }
    const m = /^Bearer\s+(\S{20,200})$/.exec(req.headers.authorization || "");
    const device = m ? await s.deviceByToken(hashToken(m[1])) : null;
    if (!device) return sendJson(res, 401, { error: "Device not recognised. Pair it again." });
    if (!pollLimit(String(device.id))) return sendJson(res, 429, { error: "Slow down." });
    await s.deviceTouch(device.id);

    if (pathname === "/api/device/poll" && req.method === "GET") {
      await s.cmdExpire();
      const c = await s.cmdClaim(device.id);
      return sendJson(res, 200, { command: c ? publicCommand(c) : null });
    }
    const r = /^\/api\/device\/commands\/(\d{1,15})\/result$/.exec(pathname);
    if (r && req.method === "POST") {
      const b = await readJson(req);
      const ok = await s.cmdComplete(r[1], device.id, b.ok === true, String(b.message || "").slice(0, 200));
      return ok ? sendJson(res, 200, { ok: true }) : sendJson(res, 409, { error: "That command isn't waiting for a result (already finished, expired, or not yours)." });
    }
    if (pathname === "/api/device/capabilities" && req.method === "POST") {
      const b = await readJson(req);
      const caps = (Array.isArray(b.capabilities) ? b.capabilities : []).filter((c) => CAPABILITIES.includes(c));
      await s.deviceSetCaps(device.id, caps.join(","));
      return sendJson(res, 200, { ok: true, capabilities: caps });
    }
    if (pathname === "/api/device/renew" && req.method === "POST") {
      const token = newToken();
      return (await s.deviceRotate(device.id, hashToken(token))) ? sendJson(res, 200, { token }) : sendJson(res, 401, { error: "Device not recognised." });
    }
    return sendJson(res, 404, { error: "Unknown endpoint." });
  } catch (err) { return sendJson(res, err.status || 500, { error: err.message }); }
}

// ---------- Chat: "open YouTube", "play ... on spotify", "whatsapp +234...: hi" ----------
const OPEN_APP_RE = new RegExp("^\\s*(?:please\\s+)?open\\s+(?:the\\s+)?(" + APPS.join("|") + ")(?:\\s+app)?\\s*[.!]?\\s*$", "i");
const OPEN_URL_RE = /^\s*(?:please\s+)?open\s+(https?:\/\/\S+)\s*$/i;
const NAV_RE = /^\s*(?:please\s+)?(?:go\s+(back|home)|open\s+(recents|notifications|quick\s+settings))\s*[.!]?\s*$/i;
const SPOTIFY_SEARCH_RE = /^\s*(?:please\s+)?(?:play\s+(.{1,150}?)\s+on\s+spotify|search\s+spotify\s+for\s+(.{1,150}))\s*[.!]?\s*$/i;
const SPOTIFY_CTRL_RE = /^\s*(?:please\s+)?(?:(pause|play|resume)\s+(?:spotify|music)|(next|skip)\s+(?:track|song)|(previous)\s+(?:track|song))\s*[.!]?\s*$/i;
const WHATSAPP_RE = /^\s*(?:please\s+)?(?:(send\s+)?whatsapp(?:\s+now)?(?:\s+to)?)\s+(\+?[0-9][0-9\s\-]{5,20})\s*:\s*([\s\S]{1,1000})$/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function chatCommand(text, waitMs = 12000) {
  const raw = text || "";
  const a = OPEN_APP_RE.exec(raw);
  const u = a ? null : OPEN_URL_RE.exec(raw);
  const n = (a || u) ? null : NAV_RE.exec(raw);
  const ss = (a || u || n) ? null : SPOTIFY_SEARCH_RE.exec(raw);
  const sc = (a || u || n || ss) ? null : SPOTIFY_CTRL_RE.exec(raw);
  const wa = (a || u || n || ss || sc) ? null : WHATSAPP_RE.exec(raw);
  if (!a && !u && !n && !ss && !sc && !wa) return null;
  const s = getStore();
  if (!s) return { status: 503, body: { error: NO_DB } };
  try {
    let c, label;
    if (a) { c = cleanCommand("open_app", { app: a[1] }); label = `Opened ${a[1].toLowerCase()}`; }
    else if (u) { c = cleanCommand("open_url", { url: u[1] }); label = "Opened the link"; }
    else if (n) { const what = (n[1] || n[2]).toLowerCase().replace(/\s+/g, " "); c = cleanCommand("navigate", { target: what }); label = `Navigated (${what})`; }
    else if (ss) { const q = (ss[1] || ss[2]).trim(); c = cleanCommand("spotify", { action: "search", query: q }); label = `Sent "${q}" to Spotify`; }
    else if (sc) {
      const action = sc[1] ? (sc[1].toLowerCase() === "pause" ? "pause" : "play") : sc[2] ? "next" : "previous";
      c = cleanCommand("spotify", { action }); label = `Sent Spotify ${action}`;
    } else {
      const autoSend = /\bnow\b/i.test(raw.slice(0, 35));
      c = cleanCommand("whatsapp", { phone: wa[2], message: wa[3], autoSend });
      label = autoSend ? "Sent WhatsApp message" : "Opened WhatsApp draft";
    }
    if (c.error) return { status: 200, body: { reply: c.error, saved: false } };
    const onlineDevices = (await s.deviceList()).filter((d) => online(d));
    if (!onlineDevices.length) return { status: 200, body: { reply: "No phone is connected right now. Open the MD AI app on your phone and tap Connect, or pair it in the Devices screen.", saved: false } };
    const devices = onlineDevices.filter((d) => d.capabilities.split(",").includes(c.type));
    if (!devices.length) return { status: 200, body: { reply: "Your phone is connected, but it doesn't support that action yet. Update the MD AI app or re-pair it in the Devices screen.", saved: false } };
    const d = devices[0];
    const cmd = await s.cmdAdd({ deviceId: d.id, type: c.type, payload: c.payload, ttl: COMMAND_TTL_SECONDS });
    const end = Date.now() + waitMs; let cur = cmd;
    while (Date.now() < end) {
      await sleep(400); cur = await s.cmdGet(cmd.id);
      if (cur.status === "succeeded") return { status: 200, body: { reply: `Done. ${label} on ${d.name}.`, saved: true } };
      if (cur.status === "failed") return { status: 200, body: { reply: `Your phone reported a problem: ${cur.result || "no details"}.`, saved: false } };
      if (cur.status === "cancelled" || cur.status === "expired") break;
    }
    const where = cur && cur.status === "delivered" ? "received the command but hasn't confirmed yet" : "hasn't picked up the command yet";
    return { status: 200, body: { reply: `I sent it to ${d.name}, but it ${where}. Check the Devices screen for the result.`, saved: false } };
  } catch (err) { return { status: err.status || 500, body: { error: err.message } }; }
}

module.exports = { cleanCommand, newPairCode, useCode, hashToken, handleOwner, handleDevice, chatCommand, getStore, setStore, APPS };