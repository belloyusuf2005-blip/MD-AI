// Sends the best-matching code excerpts to Gemini and returns a cited answer.
const { search } = require('./search.cjs');

const SYSTEM = `You are the Architecture assistant inside MD AI. You answer questions about the National Building Code of Nigeria (2006 edition) using ONLY the excerpts provided.
Rules:
- Base every statement on the excerpts. Cite each one like (Section 6, clause 6.2.6.1, p. 40) using the labels given.
- If the excerpts do not contain the answer, say clearly that you could not find it in the code. Never guess numbers or limits.
- Keep answers short and practical. Use plain language.
- If excerpts seem to conflict or a table or figure is referenced but not shown, say so.
- End with one line: "Based on the 2006 edition. Not legal advice. Confirm with a registered professional or your local building authority."`;

async function gemini(model, key, body) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw Object.assign(new Error(`Gemini error ${res.status}. Check GEMINI_MODEL and your key. ${detail}`), { status: 502 });
  }
  const data = await res.json();
  return (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim();
}

// Step 1: turn everyday wording into the words a building code uses (best effort).
async function rewrite(model, key, question) {
  try {
    const out = await gemini(model, key, {
      contents: [{ role: 'user', parts: [{ text: `A user asks about the Nigerian National Building Code: "${question}"\nList 10 to 14 search keywords or short phrases that the code itself would use for this topic (e.g. egress, exit access, habitable room, tread, riser, occupant load, means of egress, use group). Output only the keywords separated by spaces.` }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 80 }
    });
    return out.replace(/[^\w\s.\-]/g, ' ');
  } catch (e) { return ''; }
}

function merge(a, b, k) {
  const seen = new Set(), out = [];
  for (let i = 0; out.length < k && i < Math.max(a.length, b.length); i++) {
    for (const h of [a[i], b[i]]) if (h && !seen.has(h.id) && out.length < k) { seen.add(h.id); out.push(h); }
  }
  return out;
}

async function ask(question) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw Object.assign(new Error('GEMINI_API_KEY is not set on the server.'), { status: 500 });
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

  const keywords = await rewrite(model, key, question);
  const hits = merge(search(question, 8), keywords ? search(keywords, 8) : [], 10);
  if (!hits.length) {
    return { answer: 'I could not find anything about that in the building code. Try different words.', sources: [] };
  }
  const context = hits.map((h, n) =>
    `[Excerpt ${n + 1} | Section ${h.section}${h.clause ? ', clause ' + h.clause : ''}, p. ${h.page}]\n${h.text}`).join('\n\n');

  const answer = (await gemini(model, key, {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: `Question: ${question}\n\nCode excerpts:\n${context}` }] }],
    generationConfig: { temperature: 0.2, maxOutputTokens: 900 }
  })) || 'The AI returned an empty answer. Please try again.';
  return {
    answer,
    sources: hits.map(h => ({ section: h.section, clause: h.clause, page: h.page, preview: h.text.slice(0, 160) }))
  };
}

module.exports = { ask };
