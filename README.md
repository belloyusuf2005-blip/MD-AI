# MD AI

A cloud-based personal AI assistant built to run on **Render (free tier) + Neon Postgres (free tier)** and be edited from an Android phone with Termux. Works from any phone or PC browser even when Termux is off.

**Current status:** Phase 1 complete locally (Building Code feature removed, shared Postgres pool, DB-backed sessions with "log out other devices", persistent pairing codes, Gemini + optional Groq/OpenRouter fallback, SSE streaming replies, and waking-up screen). Next up: **Phase 7** (futuristic cyan 3D neural network command centre preview).

## Environment variables (Render Environment tab)

**Required:**
- `OWNER_PASSWORD` — your login password
- `SESSION_SECRET` — random string of 32+ characters
- `GEMINI_API_KEY` — from https://aistudio.google.com/apikey
- `GEMINI_MODEL` — optional, default `gemini-3.5-flash-lite`

**Optional (all free-tier compatible):**
- `AI_PROVIDER` — primary provider (`gemini`, `groq`, or `openrouter`; default `gemini`)
- `FALLBACK_PROVIDER` — `groq`, `openrouter`, `groq,openrouter`, or `none` (blank auto-uses any other configured key)
- `GROQ_API_KEY` / `GROQ_MODEL` — optional fallback (default `openai/gpt-oss-120b`)
- `OPENROUTER_API_KEY` / `OPENROUTER_MODEL` — optional fallback (default `openrouter/free`, auto-picks an available free model; note OpenRouter's free tier is capped at 20 req/min and 50 req/day without lifetime credits)
- `DATABASE_URL` — Neon Postgres connection string (enables memory, tasks, notes, devices, persistent pairing codes, automations, and "log out other devices")
- `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY` — optional web research keys

Never put real keys or passwords in frontend code or Git.

## On-demand limits (free tier)

Render's free tier sleeps when idle (no keep-alive pings are used). The first request after sleep can take **20–50 seconds** while the waking-up screen shows. While sleeping, scheduled briefings, background email/calendar sync, timers, and instant background device actions do **not** run.

## Local & security notes

- Single shared Postgres pool (`max: 3`) in `src/db.js`.
- Login is rate limited (5 attempts/minute) with `HttpOnly; SameSite=Strict` cookies (`Secure` over HTTPS).
- When `DATABASE_URL` is set, session IDs and device pairing codes are stored as SHA-256 hashes in Postgres.
- Rate limits reset when Render sleeps/restarts; chat history currently lives in the browser tab only.
- Existing Android companion APK builds run via GitHub Actions (`.github/workflows/android.yml`).
