// Draws the MD AI app icons (glowing orb) in code, so no image files need uploading.
const zlib = require("zlib");

const TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, rgb) {
  const stride = size * 3 + 1, raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) rgb.copy(raw, y * stride + 1, y * size * 3, (y + 1) * size * 3);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function render(N, scale) {
  const rgb = Buffer.alloc(N * N * 3), half = N / 2, R = 0.34 * scale;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const dx = x + 0.5 - half, dy = y + 0.5 - half, r = Math.hypot(dx, dy) / half, over = Math.max(r - R, 0);
    const bt = clamp(r, 0, 1);
    let c0 = lerp(14, 3, bt), c1 = lerp(8, 2, bt), c2 = lerp(40, 14, bt);
    const glow = Math.exp(-Math.pow(over / (0.30 * scale), 1.4)) * 0.85;
    c0 += glow * 124; c1 += glow * 58; c2 += glow * 237;
    const halo = Math.exp(-Math.pow(over / (0.10 * scale), 1.6)) * 0.35;
    c0 += halo * 56; c1 += halo * 189; c2 += halo * 248;
    const ring = Math.exp(-Math.pow((r - R * 1.55) / (0.006 * scale), 2)) * 0.55;
    c0 += ring * 140; c1 += ring * 160; c2 += ring * 255;
    const t = clamp((dx * 0.6 + dy * 0.8) / (R * half) * 0.5 + 0.5, 0, 1);
    const hl = Math.exp(-Math.pow(Math.hypot(dx + R * N * 0.18, dy + R * N * 0.2) / (R * N * 0.22), 2)) * 70;
    const m = clamp((R - r) / 0.004, 0, 1);
    const i = (y * N + x) * 3;
    rgb[i] = clamp(lerp(c0, lerp(125, 88, t) + hl, m), 0, 255);
    rgb[i + 1] = clamp(lerp(c1, lerp(211, 28, t) + hl, m), 0, 255);
    rgb[i + 2] = clamp(lerp(c2, lerp(252, 190, t) + hl, m), 0, 255);
  }
  return png(N, rgb);
}

const SPECS = { "icon-192.png": [192, 1], "icon-512.png": [512, 1], "icon-maskable-512.png": [512, 0.78], "apple-touch-icon.png": [180, 1] };
const cache = {};
function get(name) {
  const s = SPECS[name];
  if (!s) return null;
  if (!cache[name]) cache[name] = render(s[0], s[1]);
  return cache[name];
}
module.exports = { get };