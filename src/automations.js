// Simple "when X happens, do Y" automations built on existing tasks, notes, and device commands.
const config = require("./config");
const { makeQuery } = require("./db");
const { sendJson, readJson } = require("./http");
const { looksSecret } = require("./memory");
const productivity = require("./productivity");
const devices = require("./devices");

const TRIGGERS = ["chat_phrase", "task_added"];
const ACTIONS = ["add_task", "add_note", "device_command"];
const MAX_ITEMS = 50;
const NO_DB = "Automations are not connected yet. Add DATABASE_URL in your host's environment settings.";

function cleanAutomation(b, partial) {
  const input = b && typeof b === "object" ? b : {};
  const f = {};
  if (!partial || "name" in input) {
    const name = String(input.name || "").trim();
    if (!name || name.length > 60) return { error: "Automation name must be 1 to 60 characters." };
    if (looksSecret(name)) return { error: "That looks like a secret, so I won't store it." };
    f.name = name;
  }
  if (!partial || "trigger_type" in input) {
    const tt = String(input.trigger_type || "").toLowerCase();
    if (!TRIGGERS.includes(tt)) return { error: "Trigger must be chat_phrase or task_added." };
    f.trigger_type = tt;
  }
  if (!partial || "trigger_value" in input) {
    const tv = String(input.trigger_value || "").trim().slice(0, 120);
    if ((f.trigger_type || input.trigger_type) === "chat_phrase" && tv.length < 2) {
      return { error: "A chat phrase trigger needs at least 2 characters." };
    }
    f.trigger_value = tv;
  }
  if (!partial || "action_type" in input || "action_payload" in input) {
    const at = String(input.action_type || "").toLowerCase();
    if (!ACTIONS.includes(at)) return { error: "Action must be add_task, add_note, or device_command." };
    const ap = input.action_payload && typeof input.action_payload === "object" ? input.action_payload : {};
    if (at === "add_task") {
      const c = productivity.cleanTask(ap, false);
      if (c.error) return { error: c.error };
      f.action_type = at; f.action_payload = c.fields;
    } else if (at === "add_note") {
      const c = productivity.cleanNote(ap, false);
      if (c.error) return { error: c.error };
      f.action_type = at; f.action_payload = c.fields;
    } else {
      const c = devices.cleanCommand(ap.type, ap.payload);
      if (c.error) return { error: c.error };
      f.action_type = at; f.action_payload = c;
    }
  }
  if ("enabled" in input) f.enabled = Boolean(input.enabled);
  else if (!partial) f.enabled = true;
  if (partial && !Object.keys(f).length) return { error: "Nothing to change." };
  return { fields: f };
}

function createPgStore() {
  const q = makeQuery([
    "CREATE TABLE IF NOT EXISTS automations (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, trigger_type TEXT NOT NULL, trigger_value TEXT NOT NULL DEFAULT '', action_type TEXT NOT NULL, action_payload JSONB NOT NULL DEFAULT '{}'::jsonb, enabled BOOLEAN NOT NULL DEFAULT true, last_run_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  ]);
  const cols = "id, name, trigger_type, trigger_value, action_type, action_payload, enabled, last_run_at, created_at";
  return {
    list: () => q(`SELECT ${cols} FROM automations ORDER BY id DESC LIMIT 100`, []),
    get: async (id) => (await q(`SELECT ${cols} FROM automations WHERE id = $1::bigint`, [id]))[0] || null,
    count: async () => Number((await q("SELECT count(*) AS n FROM automations", []))[0].n),
    add: async (f) => (await q(`INSERT INTO automations (name, trigger_type, trigger_value, action_type, action_payload, enabled) VALUES ($1::text, $2::text, $3::text, $4::text, $5::jsonb, $6::boolean) RETURNING ${cols}`, [f.name, f.trigger_type, f.trigger_value, f.action_type, JSON.stringify(f.action_payload), f.enabled]))[0],
    update: async (id, f) => {
      const params = [id], sets = [];
      for (const k of ["name", "trigger_type", "trigger_value", "action_type"]) if (k in f) { params.push(f[k]); sets.push(`${k} = $${params.length}::text`); }
      if ("action_payload" in f) { params.push(JSON.stringify(f.action_payload)); sets.push(`action_payload = $${params.length}::jsonb`); }
      if ("enabled" in f) { params.push(f.enabled); sets.push(`enabled = $${params.length}::boolean`); }
      return (await q(`UPDATE automations SET ${sets.join(", ")} WHERE id = $1::bigint RETURNING ${cols}`, params))[0] || null;
    },
    markRun: (id) => q("UPDATE automations SET last_run_at = now() WHERE id = $1::bigint", [id]),
    remove: async (id) => (await q("DELETE FROM automations WHERE id = $1::bigint RETURNING id", [id])).length > 0,
  };
}

let store = null;
function getStore() { if (!store && config.databaseUrl) store = createPgStore(); return store; }
function setStore(s) { store = s; }

function parsePayload(p) { return typeof p === "string" ? JSON.parse(p) : (p || {}); }

async function executeAction(rule) {
  const payload = parsePayload(rule.action_payload);
  if (rule.action_type === "add_task") {
    const ps = productivity.getStore();
    if (!ps) return { ok: false, message: "Tasks database is not configured." };
    await ps.taskAdd(payload);
    return { ok: true, message: `Added task: ${payload.title}` };
  }
  if (rule.action_type === "add_note") {
    const ps = productivity.getStore();
    if (!ps) return { ok: false, message: "Notes database is not configured." };
    await ps.noteAdd(payload);
    return { ok: true, message: `Saved note: ${(payload.title || payload.body).slice(0, 60)}` };
  }
  const ds = devices.getStore();
  if (!ds) return { ok: false, message: "Devices database is not configured." };
  const online = (await ds.deviceList()).filter((d) => d.seen_ago !== null && d.seen_ago !== undefined && Number(d.seen_ago) <= 30 && d.capabilities.split(",").includes(payload.type));
  if (!online.length) return { ok: false, message: "No online phone supports that command right now." };
  await ds.cmdAdd({ deviceId: online[0].id, type: payload.type, payload: payload.payload, ttl: 120 });
  return { ok: true, message: `Queued ${payload.type} on ${online[0].name}` };
}

async function runChatTrigger(text) {
  const s = getStore();
  if (!s) return null;
  const clean = String(text || "").trim().toLowerCase();
  if (!clean) return null;
  try {
    const rules = (await s.list()).filter((r) => r.enabled && r.trigger_type === "chat_phrase" && r.trigger_value.trim().toLowerCase() === clean);
    if (!rules.length) return null;
    const lines = [];
    for (const r of rules) {
      const res = await executeAction(r);
      await s.markRun(r.id);
      lines.push(`${r.name}: ${res.message}`);
    }
    return { status: 200, body: { reply: lines.join("\n"), saved: true } };
  } catch (err) {
    return { status: err.status || 500, body: { error: err.message } };
  }
}

async function runTaskAdded(taskTitle) {
  const s = getStore();
  if (!s) return [];
  const lower = String(taskTitle || "").toLowerCase();
  const out = [];
  try {
    const rules = (await s.list()).filter((r) => r.enabled && r.trigger_type === "task_added" && (!r.trigger_value || lower.includes(r.trigger_value.toLowerCase())));
    for (const r of rules) {
      const res = await executeAction(r);
      await s.markRun(r.id);
      out.push({ name: r.name, ...res });
    }
  } catch (err) { console.error("Automation task_added error:", err.message); }
  return out;
}

async function handle(req, res, pathname) {
  const s = getStore();
  if (!s) return req.method === "GET" ? sendJson(res, 200, { enabled: false, items: [] }) : sendJson(res, 503, { error: NO_DB });
  try {
    if (pathname === "/api/automations" && req.method === "GET") return sendJson(res, 200, { enabled: true, items: await s.list() });
    if (pathname === "/api/automations" && req.method === "POST") {
      if ((await s.count()) >= MAX_ITEMS) return sendJson(res, 409, { error: "Automation limit reached (50)." });
      const c = cleanAutomation(await readJson(req), false);
      if (c.error) return sendJson(res, 400, { error: c.error });
      return sendJson(res, 201, { item: await s.add(c.fields) });
    }
    const m = /^\/api\/automations\/(\d{1,15})(\/run)?$/.exec(pathname);
    if (!m) return sendJson(res, 404, { error: "Unknown endpoint." });
    if (m[2] && req.method === "POST") {
      const rule = await s.get(m[1]);
      if (!rule) return sendJson(res, 404, { error: "Automation not found." });
      const out = await executeAction(rule);
      await s.markRun(rule.id);
      return sendJson(res, out.ok ? 200 : 409, out);
    }
    if (!m[2] && req.method === "PATCH") {
      const c = cleanAutomation(await readJson(req), true);
      if (c.error) return sendJson(res, 400, { error: c.error });
      const item = await s.update(m[1], c.fields);
      return item ? sendJson(res, 200, { item }) : sendJson(res, 404, { error: "Automation not found." });
    }
    if (!m[2] && req.method === "DELETE") {
      return (await s.remove(m[1])) ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: "Automation not found." });
    }
    return sendJson(res, 405, { error: "Method not allowed." });
  } catch (err) { return sendJson(res, err.status || 500, { error: err.message }); }
}

module.exports = { cleanAutomation, runChatTrigger, runTaskAdded, handle, getStore, setStore };
