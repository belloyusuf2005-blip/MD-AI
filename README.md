# MD AI

A personal AI assistant, built step by step from an Android phone.

**Status: Phase 1 (foundation).** Works and tested locally: owner login, secure sessions, a modular backend, Gemini chat, and the cosmic command centre with a state-aware orb.

**Not built yet:** voice, saved memory, tasks, notes, research, files, automations, Android companion. Nothing in the interface pretends otherwise.

## Structure

- `server.js`: starts the server (no dependencies, Node 18+)
- `src/config.js`: reads settings from environment variables
- `src/auth.js`: owner login with signed, expiring, HttpOnly cookies
- `src/router.js`: API routes and static files
- `src/providers/`: one file per AI provider (Gemini now; more later)
- `public/`: the interface (`index.html`, `style.css`, `app.js`)

## Run on Replit

1. Import this repo into Replit.
2. Add these **Secrets**:
   - `OWNER_PASSWORD`: your login password
   - `SESSION_SECRET`: a random string of 32+ characters
   - `GEMINI_API_KEY`: free key from https://aistudio.google.com/apikey
   - `GEMINI_MODEL`: optional, default `gemini-2.5-flash`
3. Press **Run** and open the preview. Log in with your owner password.
4. The status chip should read "gemini key set".

## Security

- Secrets live only in your host's Secrets, never in the repo.
- Login is rate limited (5 attempts per minute).
- Sessions last 7 days. Changing `SESSION_SECRET` logs everyone out.
- Use HTTPS (Replit provides it) so the session cookie is marked Secure.

## Known limits

- Gemini calls were not tested with a live key. Check the model name if the provider rejects it.
- Chat history lasts only while the page is open until the memory phase.
- Rate limits reset when the server restarts.

## Roadmap

1. Foundation, login, command centre (this phase)
2. AI engine: settings, fallback provider, request routing
3. Voice
4. Memory, tasks, reminders, notes, projects (needs a database)
5. Research and files
6. Android companion
7. Automations
8. Integration, tests, deployment
