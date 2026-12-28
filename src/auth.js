// Owner login using a signed, expiring, HttpOnly cookie.
// When DATABASE_URL is set, sessions are also tracked in Postgres (hashed IDs)
// so individual devices can be logged out ("Log out other devices").
const crypto = require("crypto");
const config = require("./config");
const { makeQuery } = require("./db");
const { isHttps } = require("./http");

const COOKIE = "mdai_session";
const b64 = (s) => Buffer.from(s).toString("base64url");
const mac = (data) => crypto.createHmac("sha256", config.sessionSecret).update(data).digest("base64url");
const hashSid = (sid) => crypto.createHash("sha256").update(sid).digest("hex");

function describeDevice(uaRaw) {
  const ua = String(uaRaw || "");
  if (!ua) return "Unknown device";
  const os = /Android/i.test(ua) ? "Android"
    : /iPhone|iPad/i.test(ua) ? "iOS"
    : /Windows/i.test(ua) ? "Windows"
    : /Mac OS X/i.test(ua) ? "macOS"
    : /Linux/i.test(ua) ? "Linux" : "Device";
  const br = /Edg\//i.test(ua) ? "Edge"
    : /Chrome\//i.test(ua) ? "Chrome"
    : /Firefox\//i.test(ua) ? "Firefox"
    : /Safari\//i.test(ua) ? "Safari" : "Browser";
  return `${os} ${br}`;
}

function createPgStore() {
  const q = makeQuery([
    "CREATE TABLE IF NOT EXISTS sessions (id BIGSERIAL PRIMARY KEY, sid_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ)",
    "CREATE INDEX IF NOT EXISTS sessions_active ON sessions (expires_at) WHERE revoked_at IS NULL",
  ]);
  const cols = "id, sid_hash, label, created_at, last_seen_at, expires_at";
  return {
    add: async (sidHash, label, ttlSec) => (await q(`INSERT INTO sessions (sid_hash, label, expires_at) VALUES ($1::text, $2::text, now() + ($3::int * interval '1 second')) RETURNING ${cols}`, [sidHash, label, ttlSec]))[0],
    findActive: async (sidHash) => (await q(`SELECT ${cols} FROM sessions WHERE sid_hash = $1::text AND revoked_at IS NULL AND expires_at > now()`, [sidHash]))[0] || null,
    touch: (sidHash) => q("UPDATE sessions SET last_seen_at = now() WHERE sid_hash = $1::text AND revoked_at IS NULL", [sidHash]),
    listActive: () => q("SELECT id, sid_hash, label, created_at, last_seen_at, expires_at FROM sessions WHERE revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC LIMIT 50", []),
    revokeByHash: (sidHash) => q("UPDATE sessions SET revoked_at = now() WHERE sid_hash = $1::text AND revoked_at IS NULL", [sidHash]),
    revokeOthers: async (keepHash) => (await q("UPDATE sessions SET revoked_at = now() WHERE sid_hash <> $1::text AND revoked_at IS NULL AND expires_at > now() RETURNING id", [keepHash])).length,
    revokeAll: async () => (await q("UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL AND expires_at > now() RETURNING id", [])).length,
  };
}

let store = null;
function getStore() { if (!store && config.databaseUrl) store = createPgStore(); return store; }
function setStore(s) { store = s; }

function passwordMatches(input) {
  const a = crypto.createHash("sha256").update(String(input)).digest();
  const b = crypto.createHash("sha256").update(config.ownerPassword).digest();
  return crypto.timingSafeEqual(a, b);
}

function issueToken(sid) {
  const payload = { exp: Date.now() + config.sessionDays * 86400000 };
  if (sid) payload.sid = sid;
  const body = b64(JSON.stringify(payload));
  return `${body}.${mac(body)}`;
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || "").split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  });
  return out;
}

function parseToken(req) {
  if (!config.authReady()) return null;
  const token = parseCookies(req)[COOKIE];
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const expected = mac(body);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return data && data.exp > Date.now() ? data : null;
  } catch { return null; }
}

function isAuthenticated(req) {
  return Boolean(parseToken(req));
}

async function verifyRequest(req) {
  const data = parseToken(req);
  if (!data) return null;
  const s = getStore();
  if (!s) return { persistent: false, sidHash: null };
  if (!data.sid) return null; // force re-login for legacy stateless cookies once DB sessions are active
  const sidHash = hashSid(data.sid);
  const row = await s.findActive(sidHash);
  if (!row) return null;
  // Best-effort last-seen update (do not block request on write failure).
  s.touch(sidHash).catch(() => {});
  return { persistent: true, sidHash, id: String(row.id) };
}

function cookieHeader(req, value, maxAgeSec) {
  return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${isHttps(req) ? "; Secure" : ""}`;
}

async function createLoginCookie(req) {
  const maxAge = config.sessionDays * 86400;
  const s = getStore();
  if (!s) return cookieHeader(req, issueToken(null), maxAge);
  const sid = crypto.randomBytes(32).toString("base64url");
  await s.add(hashSid(sid), describeDevice(req.headers["user-agent"]), maxAge);
  return cookieHeader(req, issueToken(sid), maxAge);
}

async function revokeCurrentSession(req) {
  const data = parseToken(req);
  const s = getStore();
  if (s && data && data.sid) {
    try { await s.revokeByHash(hashSid(data.sid)); } catch {}
  }
  return cookieHeader(req, "", 0);
}

async function listSessions(currentSidHash) {
  const s = getStore();
  if (!s) return { persistent: false, sessions: [] };
  const rows = await s.listActive();
  return {
    persistent: true,
    sessions: rows.map((r) => ({
      id: String(r.id),
      label: r.label || "Device",
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      expiresAt: r.expires_at,
      current: Boolean(currentSidHash && r.sid_hash === currentSidHash),
    })),
  };
}

async function revokeOtherSessions(currentSidHash) {
  const s = getStore();
  if (!s) return { ok: false, error: "Log out other devices requires DATABASE_URL (Neon Postgres)." };
  if (!currentSidHash) return { ok: false, error: "No active persistent session found. Log out and back in." };
  const revoked = await s.revokeOthers(currentSidHash);
  return { ok: true, revoked };
}

module.exports = {
  passwordMatches,
  isAuthenticated,
  verifyRequest,
  createLoginCookie,
  revokeCurrentSession,
  listSessions,
  revokeOtherSessions,
  loginCookie: (req) => cookieHeader(req, issueToken(null), config.sessionDays * 86400),
  logoutCookie: (req) => cookieHeader(req, "", 0),
  getStore,
  setStore,
  describeDevice,
};
