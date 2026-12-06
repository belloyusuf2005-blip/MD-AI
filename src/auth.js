// Owner login using a signed, expiring, HttpOnly cookie. No passwords are stored.
const crypto = require("crypto");
const config = require("./config");
const { isHttps } = require("./http");

const COOKIE = "mdai_session";
const b64 = (s) => Buffer.from(s).toString("base64url");
const mac = (data) => crypto.createHmac("sha256", config.sessionSecret).update(data).digest("base64url");

function passwordMatches(input) {
  const a = crypto.createHash("sha256").update(String(input)).digest();
  const b = crypto.createHash("sha256").update(config.ownerPassword).digest();
  return crypto.timingSafeEqual(a, b);
}

function issueToken() {
  const body = b64(JSON.stringify({ exp: Date.now() + config.sessionDays * 86400000 }));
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

function isAuthenticated(req) {
  if (!config.authReady()) return false;
  const token = parseCookies(req)[COOKIE];
  if (!token || !token.includes(".")) return false;
  const [body, sig] = token.split(".");
  const expected = mac(body);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false;
  try { return JSON.parse(Buffer.from(body, "base64url").toString("utf8")).exp > Date.now(); }
  catch { return false; }
}

function cookieHeader(req, value, maxAgeSec) {
  return `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${isHttps(req) ? "; Secure" : ""}`;
}

module.exports = {
  passwordMatches, isAuthenticated,
  loginCookie: (req) => cookieHeader(req, issueToken(), config.sessionDays * 86400),
  logoutCookie: (req) => cookieHeader(req, "", 0),
};
