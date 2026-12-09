// Keyword search (BM25) over the building code chunks. No dependencies.
const fs = require('fs');
const path = require('path');

const STOP = new Set('a an the of to in on for and or is are be as at by with from that this it its shall may not any all each such which what how when where who does do can i my me we our you your should must than then there their into if'.split(' '));

function tokenize(s) {
  return (s.toLowerCase().match(/[a-z0-9]+(?:\.[0-9]+)*/g) || [])
    .filter(t => !STOP.has(t) && t.length > 1)
    .map(t => (t.length > 4 && t.endsWith('s') && !t.includes('.') ? t.slice(0, -1) : t));
}

const chunks = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'nbc-chunks.json'), 'utf8'));
const docs = chunks.map(c => {
  const toks = tokenize((c.clause || '') + ' ' + (c.sectionTitle || '') + ' ' + c.text);
  const tf = new Map();
  for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
  return { tf, len: toks.length };
});
const N = docs.length;
const avgLen = docs.reduce((a, d) => a + d.len, 0) / N;
const df = new Map();
for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);

// Everyday words -> the words the code actually uses
const SYN = {
  stair: ['stairway', 'tread', 'riser'],
  staircase: ['stairway', 'tread', 'riser'],
  exit: ['egress'], escape: ['egress', 'exit'], door: ['doorway', 'opening'],
  bedroom: ['habitable', 'room'], ceiling: ['height', 'habitable'],
  window: ['glazing', 'opening', 'light', 'ventilation'], toilet: ['water closet', 'sanitary', 'plumbing'],
  kitchen: ['habitable'], setback: ['yard', 'distance', 'boundary'], fence: ['boundary', 'wall'],
  parking: ['garage', 'vehicle'], lift: ['elevator'], elevator: ['lift'], fire: ['fire-resistance', 'sprinkler']
};
function expand(tokens) {
  const out = new Set(tokens);
  for (const t of tokens) for (const x of (SYN[t] || [])) for (const y of tokenize(x)) out.add(y);
  return [...out];
}

function search(query, k = 8) {
  const base = tokenize(query);
  const qt = expand([...new Set(base)]);
  const isBase = new Set(base);
  const k1 = 1.4, b = 0.75;
  const scored = docs.map((d, i) => {
    let score = 0;
    for (const t of qt) {
      const f = d.tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      score += (isBase.has(t) ? 1 : 0.35) * idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / avgLen));
    }
    // asking for a clause number directly, e.g. "6.2.6.1"
    for (const t of qt) if (t.includes('.') && chunks[i].clause && chunks[i].clause.startsWith(t)) score += 8;
    return { i, score };
  });
  return scored.filter(s => s.score > 0).sort((a, b) => b.score - a.score).slice(0, k).map(s => chunks[s.i]);
}

module.exports = { search, count: N };
