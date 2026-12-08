// "Stands out here": the pen colours that show up best on this picture, as desktop Quarry's colour panel.
// The picture is boiled down to a few hundred pixels; each candidate colour is scored by how far it is from
// the picture's colours (in Lab, how different they look), counting the picture's closest pixels most, so a
// colour that matches even part of the frame scores low. Warm colours win on a blue floor, and so on.

export const CANDIDATES = ['#FFFFFF', '#1D1C1E', '#E5484D', '#F08C3A', '#F5D153', '#4FBF7A', '#5A8FF0', '#A98BEF', '#E35D9B', '#3BD1D1'];

const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
export function lab([r, g, b]) {
  const R = lin(r), G = lin(g), B = lin(b);
  const f = t => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const x = f((R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047), y = f(R * 0.2126 + G * 0.7152 + B * 0.0722), z = f((R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// data: RGBA bytes (a small copy of the picture, or part of it). Returns up to n hex colours, best first.
export function standOut(data, n = 4, candidates = CANDIDATES) {
  const px = [];
  const step = Math.max(1, Math.floor(data.length / 4 / 600));
  for (let i = 0; i < data.length; i += 4 * step) if (data[i + 3] > 16) px.push(lab([data[i], data[i + 1], data[i + 2]]));
  if (!px.length) return candidates.slice(0, n);
  const scored = candidates.map(c => {
    const L = lab(hexRgb(c)), d = px.map(p => dist(L, p)).sort((a, b) => a - b);
    // the closest tenth of the picture counts most: a colour has to stand out against all of it
    const k = Math.max(1, Math.floor(d.length / 10)), near = d.slice(0, k).reduce((s, v) => s + v, 0) / k;
    const mean = d.reduce((s, v) => s + v, 0) / d.length;
    return { c, L, score: near * 0.7 + mean * 0.3 };
  }).sort((a, b) => b.score - a.score);
  const out = [];
  for (const s of scored) { if (out.every(o => dist(o.L, s.L) > 25)) out.push(s); if (out.length === n) break; }
  return out.map(o => o.c);
}

// The colour under one point of a picture: a 3×3 average, so a single noisy pixel doesn't decide it.
export function pickAt(data, w, h, x, y) {
  x = Math.round(x); y = Math.round(y); let r = 0, g = 0, b = 0, k = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
    const i = (Y * w + X) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; k++;
  }
  if (!k) return null;
  return '#' + [r, g, b].map(v => Math.round(v / k).toString(16).padStart(2, '0')).join('').toUpperCase();
}
