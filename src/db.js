// Shared Postgres access for the device features (retries once when Neon wakes up).
const config = require("./config");
let pool = null;
function getPool() {
  if (pool) return pool;
  let Pool; try { ({ Pool } = require("pg")); } catch { throw new Error("The 'pg' library is missing. Check that package.json lists it and redeploy."); }
  const url = config.databaseUrl;
  pool = new Pool({ connectionString: url, ssl: /sslmode=/.test(url) ? undefined : { rejectUnauthorized: true }, max: 3, idleTimeoutMillis: 10000, connectionTimeoutMillis: 20000 });
  pool.on("error", (e) => console.error("Database idle error:", e.message));
  return pool;
}
async function run(sql, params, retried) {
  try { return (await getPool().query(sql, params)).rows; }
  catch (err) {
    if (!/^[0-9A-Z]{5}$/.test(err.code || "") && !retried) return run(sql, params, true);
    console.error("Database error:", err.message);
    throw Object.assign(new Error("Could not reach the database. Try again in a moment."), { status: 503 });
  }
}
// Returns a query function that creates the tables (ddl) once before the first query.
function makeQuery(ddl) {
  let ready = null;
  return async (sql, params) => {
    if (!ready) ready = (async () => { for (const d of ddl) await run(d, []); })().catch((e) => { ready = null; throw e; });
    await ready;
    return run(sql, params);
  };
}
module.exports = { makeQuery };