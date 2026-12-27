// File intelligence: analyze uploaded PDF, text, or image files with Gemini.
// Files live only in memory for the single request — never written to disk, never logged.
const path = require("path");
const { getProvider } = require("./providers");
const { sendJson, readJson, clientIp } = require("./http");
const { createLimiter } = require("./ratelimit");

const MAX_FILE_BYTES = 4 * 1024 * 1024; // 4 MB raw file
const MAX_JSON_BYTES = 6 * 1024 * 1024; // headroom for base64 encoding + question
const fileLimit = createLimiter(10, 60000);

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const DOC_TYPES = ["application/pdf"];
const TEXT_TYPES = ["text/plain", "text/markdown", "text/csv", "application/json"];
const ALLOWED_TYPES = new Set([...IMAGE_TYPES, ...DOC_TYPES, ...TEXT_TYPES]);

const SYSTEM = "You are MD AI analyzing a file provided by the user. Answer accurately using only what is in the file and the user's question. Write concise plain text without markdown symbols. If the file is unreadable or lacks the answer, say so plainly.";

function cleanName(raw) {
  return path.basename(String(raw || "file")).replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, "_").slice(0, 120) || "file";
}

function validateFile(body) {
  const b = body && typeof body === "object" ? body : {};
  const mimeType = String(b.mimeType || "").toLowerCase().split(";")[0].trim();
  if (!ALLOWED_TYPES.has(mimeType)) {
    return { error: "Unsupported file type. Allowed: PDF, PNG, JPEG, WebP, GIF, TXT, MD, CSV, JSON." };
  }
  const data = String(b.data || "").replace(/\s+/g, "");
  if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { error: "Invalid file data." };
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const byteLength = Math.floor((data.length * 3) / 4) - padding;
  if (byteLength <= 0) return { error: "The file is empty." };
  if (byteLength > MAX_FILE_BYTES) return { error: "File is too large. Maximum size is 4 MB." };
  const question = String(b.question || "Summarize this file.").trim().slice(0, 1000) || "Summarize this file.";
  return { name: cleanName(b.name), mimeType, data, byteLength, question };
}

async function analyze(body, deps = {}) {
  const f = validateFile(body);
  if (f.error) throw Object.assign(new Error(f.error), { status: 400 });
  const ai = deps.ai || getProvider();
  if (ai.name !== "gemini") {
    throw Object.assign(new Error("File analysis currently requires the Gemini provider."), { status: 501 });
  }
  let parts;
  if (TEXT_TYPES.includes(f.mimeType)) {
    const text = Buffer.from(f.data, "base64").toString("utf8").slice(0, 120000);
    parts = [{ text: `File: ${f.name} (${f.mimeType})\n\nContents:\n${text}\n\nQuestion: ${f.question}` }];
  } else {
    parts = [
      { inlineData: { mimeType: f.mimeType, data: f.data } },
      { text: `File: ${f.name}\nQuestion: ${f.question}` },
    ];
  }
  const reply = await ai.chat({ system: SYSTEM, messages: [{ role: "user", parts, text: f.question }] });
  return { reply, file: { name: f.name, mimeType: f.mimeType, bytes: f.byteLength } };
}

async function handle(req, res) {
  if (req.method !== "POST") return sendJson(res, 405, { error: "Method not allowed." });
  if (!fileLimit(clientIp(req))) return sendJson(res, 429, { error: "Too many file requests. Wait a minute." });
  try {
    const body = await readJson(req, MAX_JSON_BYTES);
    return sendJson(res, 200, await analyze(body));
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message });
  }
}

module.exports = { MAX_FILE_BYTES, validateFile, analyze, handle, ALLOWED_TYPES: [...ALLOWED_TYPES] };
