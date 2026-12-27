# MD AI

A personal AI assistant, built step by step from an Android phone.

**Status:** Stages 1–10 implemented locally (Android companion, Accessibility Service, Spotify/WhatsApp intents, voice improvements, research with citations, file intelligence, Architecture route mounting, automations, device dashboard polish, and Settings).

## Environment variables (host Secrets)

- `OWNER_PASSWORD`: login password (required)
- `SESSION_SECRET`: random string of 32+ characters (required)
- `GEMINI_API_KEY`: Gemini API key from https://aistudio.google.com/apikey (required for chat, file analysis, research summaries, and Architecture Q&A)
- `GEMINI_MODEL`: optional, default `gemini-3.5-flash-lite`
- `DATABASE_URL`: optional Postgres URL (enables memory, tasks, notes, paired devices, and automations)
- `TAVILY_API_KEY` or `BRAVE_SEARCH_API_KEY`: optional web search key (enables `research: ...` and `/api/research`)

## Known limits

- Live testing on the Android phone and Render deployment is required after pushing and building the APK via GitHub Actions.
- `architecture/data/nbc-chunks.json` is currently truncated in the repo and must be replaced with the full JSON file for Building Code Q&A to answer queries (the server stays healthy and returns HTTP 503 for `/api/architecture/ask` until replaced).
- Rate limits reset when the server restarts.
- Pairing codes live in memory for 5 minutes.
