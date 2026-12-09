// Plug-in for an Express app:
//   const { registerArchitecture } = require('./architecture/index.cjs');
//   registerArchitecture(app, { auth: yourLoginMiddleware });
const path = require('path');
const { ask } = require('./ask.cjs');

function registerArchitecture(app, { auth } = {}) {
  const express = require('express');
  const guard = auth || ((req, res, next) => next());
  const hits = new Map(); // tiny rate limit: 20 questions per minute per IP
  app.get('/architecture', guard, (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
  app.post('/api/architecture/ask', guard, express.json({ limit: '10kb' }), async (req, res) => {
    const now = Date.now();
    const recent = (hits.get(req.ip) || []).filter(t => now - t < 60000);
    if (recent.length >= 20) return res.status(429).json({ error: 'Too many questions. Wait a minute.' });
    hits.set(req.ip, [...recent, now]);
    const q = String(req.body?.question || '').trim().slice(0, 500);
    if (q.length < 3) return res.status(400).json({ error: 'Please type a question.' });
    try { res.json(await ask(q)); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
}
module.exports = { registerArchitecture };
