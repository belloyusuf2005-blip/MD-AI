# MD AI · Architecture workspace (phase 1: Building Code Assistant)

Answers questions about the National Building Code of Nigeria (2006) with section, clause and page citations.

## Files
- `data/nbc-chunks.json` – the code split into 1,468 searchable pieces (section, clause, page)
- `search.cjs` – keyword search (no dependencies)
- `ask.cjs` – calls Gemini with the best excerpts; answers only from them
- `index.cjs` – adds `GET /architecture` and `POST /api/architecture/ask` to an Express app
- `standalone.cjs` – runs it alone for testing
- `public/index.html` – the screen

## Add to MD AI (Express backend)
1. Put this whole `architecture/` folder in the repo root.
2. In your server file add:
   ```js
   const { registerArchitecture } = require('./architecture/index.cjs');
   registerArchitecture(app, { auth: yourLoginMiddleware }); // keep it behind your login
   ```
3. On Render set environment variables: `GEMINI_API_KEY` and `GEMINI_MODEL` (the same ones MD AI already uses).
4. Open `/architecture`.

## Test alone
`GEMINI_API_KEY=your_key node architecture/standalone.cjs` then open `http://localhost:3000/architecture`.

## Notes
- Needs Node 18+ (built-in `fetch`) and Express.
- The key stays on the server. Never put it in the page or the repo.
- `nbc-chunks.json` contains the text of a published book. Keep the repo private.
