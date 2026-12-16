// The speed view, as desktop Quarry does it: playback speed shaped on a few keys, drawn from how much the
// picture moves (the motion read). Quarry Go keeps it beside the time warp as a small model:
//   { follow, push, overall: whole tap steps (5% each); detail: how many keys (null until Follow first moves);
//     hand: keys set or dragged by hand [{f, h}]; gone: frames of auto keys that were dragged away; moved }
// Keys sit on the animator's (video) frames f with a speed v. The speed eases between keys and back to 1x at
// the ends; toWarp turns it into ordinary time warp keys, so playback, exports and the Curve view just work.
// Nothing here changes what it's given.

export const STEP = 0.05;            // one tap of Follow or Push
export const OVERALL_STEP = 1.05;    // one tap of Overall: 5% faster
export const PREVIEW_FOLLOW = 10;    // the dotted preview on a fresh shot: what a first drag lays down (+50%)
export const FIELD = { follow: [-20, 20], push: [-20, 20], overall: [-14, 14] };   // about ½x to 2x overall

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const stepField = (k, d, lo, hi) => clamp(Math.round(k + d), lo, hi);
export const isFresh = m => !m || !m.moved;
export const overallOf = m => OVERALL_STEP ** ((m && m.overall) || 0);
export const pushOf = m => 1 + ((m && m.push) || 0) * STEP;   // 0 (flat) .. 2 (twice as far from 1x)
export function blank() { return { follow: 0, push: 0, detail: null, overall: 0, hand: [], gone: [], moved: false }; }

// ---------- the motion read: one number per frame, how much the picture changed since the frame before
export function motionFromGray(grays) {
  const n = grays.length, m = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const a = grays[i - 1], b = grays[i]; let s = 0;
    for (let j = 0; j < b.length; j++) s += Math.abs(b[j] - a[j]);
    m[i] = b.length ? s / b.length : 0;
  }
  if (n > 1) m[0] = m[1];
  return m;
}
function smooth(m, r = 2) {
  return m.map((_, i) => { let s = 0, c = 0; for (let j = Math.max(0, i - r); j <= Math.min(m.length - 1, i + r); j++) { s += m[j]; c++; } return s / c; });
}

// Every peak and lull, each with how much it stands out from the extremes either side of it.
function allExtrema(m) {
  const ms = smooth(m), n = ms.length, out = [];
  for (let f = 2; f < n - 2; f++) {
    const a = ms[f - 1], v = ms[f], b = ms[f + 1];
    if ((v > a && v >= b) || (v < a && v <= b)) {
      // a flat top or floor counts once, at its middle
      let e = f; while (e + 1 < n - 2 && ms[e + 1] === v) e++;
      out.push({ f: Math.round((f + e) / 2), v }); f = e;
    }
  }
  const lo = Math.min(...ms), hi = Math.max(...ms), floor = (hi - lo) * 0.02;
  out.forEach((x, i) => {
    const p = i ? out[i - 1].v : ms[0], q = i < out.length - 1 ? out[i + 1].v : ms[n - 1];
    x.prom = Math.min(Math.abs(x.v - p), Math.abs(x.v - q));
  });
  return out.filter(x => x.prom > floor);
}
// The `count` that stand out most, at least 4 frames apart, in frame order.
export function extrema(m, count) {
  const pick = [];
  for (const x of [...allExtrema(m)].sort((a, b) => b.prom - a.prom)) {
    if (pick.length >= count) break;
    if (pick.every(f => Math.abs(f - x.f) >= 4)) pick.push(x.f);
  }
  return pick.sort((a, b) => a - b);
}
export function detailRange(m) { const max = Math.min(40, extrema(m, 40).length); return { min: Math.min(2, max), max }; }
export function defaultDetail(m) { const { min, max } = detailRange(m); return clamp(Math.round(m.length / 16), Math.min(3, max), Math.min(12, max)) || min; }

// ---------- keys
// Follow: speed at frame f in proportion to the motion there (dragged left, the other way round).
export function followSpeed(m, f, followK) {
  if (!followK) return 1;
  const ms = smooth(m), mean = ms.reduce((s, v) => s + v, 0) / (ms.length || 1);
  if (!(mean > 0)) return 1;
  const r = clamp(ms[Math.round(clamp(f, 0, ms.length - 1))] / mean, 0.25, 4);
  return r ** (followK * STEP);
}
// The keys as they play (before Overall): auto keys on the motion's peaks and lulls, plus hand keys.
export function keysOf(model, m) {
  const md = model || blank(), pf = pushOf(md), hand = md.hand || [], gone = md.gone || [];
  const detail = md.detail ?? defaultDetail(m);
  const auto = (md.moved || md.detail != null || md.follow ? extrema(m, detail) : [])
    .filter(f => !hand.some(h => h.f === f) && !gone.includes(f))
    .map(f => ({ f, v: followSpeed(m, f, md.follow), hand: false }));
  const keys = [...auto, ...hand.map(h => ({ f: h.f, v: h.h, hand: true }))].sort((a, b) => a.f - b.f);
  return keys.map(k => ({ ...k, v: Math.exp(Math.log(k.v) * pf) }));
}

// ---------- the speed curve and the warp it plays as
function knots(keys, n) {
  const ks = keys.filter(k => k.f > 0 && k.f < n - 1).map(k => ({ f: k.f, v: k.v }));
  const first = keys.find(k => k.f <= 0), last = keys.find(k => k.f >= n - 1);
  return [{ f: 0, v: first ? first.v : 1 }, ...ks, { f: Math.max(1, n - 1), v: last ? last.v : 1 }];
}
// Speed at video frame f (eased between keys, in proportion: ½x and 2x sit the same distance from 1x).
export function speedFn(keys, n, overall = 1) {
  const K = knots(keys, n);
  return f => {
    if (f <= K[0].f) return K[0].v * overall;
    let i = 0; while (i < K.length - 2 && K[i + 1].f < f) i++;
    const a = K[i], b = K[i + 1]; if (f >= b.f) return b.v * overall;
    const t = (f - a.f) / (b.f - a.f), w = (1 - Math.cos(Math.PI * t)) / 2;
    return Math.exp(Math.log(a.v) * (1 - w) + Math.log(b.v) * w) * overall;
  };
}
// The time warp that plays the speed curve: a smooth key on each speed key, its slope the speed there.
// X(f) gives the played frame where video frame f lands.
export function toWarp(keys, n, overall = 1) {
  if (n <= 1) return { keys: [{ x: 0, y: 0, t: 'linear' }], X: () => 0 };
  const sp = speedFn(keys, n, overall), h = 0.25, steps = Math.round((n - 1) / h), tab = new Float64Array(steps + 1);
  for (let i = 1; i <= steps; i++) tab[i] = tab[i - 1] + h / sp((i - 0.5) * h);
  const X = f => { const p = clamp(f, 0, n - 1) / h, i = Math.min(steps - 1, Math.floor(p)); return tab[i] + (tab[i + 1] - tab[i]) * (p - i); };
  const K = knots(keys, n), last = Math.max(1, Math.round(X(n - 1)));
  const out = [{ x: 0, y: 0, t: 'smooth', s: sp(0) }];
  for (const k of K.slice(1, -1)) {
    const x = Math.round(X(k.f));
    if (x > out[out.length - 1].x && x < last) out.push({ x, y: k.f, t: 'smooth', s: sp(k.f) });
  }
  out.push({ x: last, y: n - 1, t: 'smooth', s: sp(n - 1) });
  // keep each span's ease from overshooting (and running backwards) where a key's x was rounded
  for (let i = 0; i < out.length; i++) {
    const L = i ? (out[i].y - out[i - 1].y) / (out[i].x - out[i - 1].x) : Infinity;
    const R = i < out.length - 1 ? (out[i + 1].y - out[i].y) / (out[i + 1].x - out[i].x) : Infinity;
    out[i].s = Math.round(Math.min(out[i].s, 3 * L, 3 * R) * 1e6) / 1e6;
  }
  return { keys: out, X };
}

// ---------- by hand
// A key at video frame f on the curve as it is, so nothing moves.
export function addHandKey(model, m, n, f) {
  const md = model || blank(), keys = keysOf(md, m), pf = Math.max(pushOf(md), 0.05);
  f = Math.round(clamp(f, 1, n - 2));
  if (keys.some(k => k.f === f && k.hand)) return md;
  const v = speedFn(keys, n, 1)(f);
  return { ...md, moved: true, detail: md.detail ?? defaultDetail(m), hand: [...(md.hand || []), { f, h: Math.exp(Math.log(v) / pf) }] };
}
// A key moved to video frame f at speed v (before Overall). An auto key becomes a hand key.
export function moveKeyTo(model, m, key, f, v) {
  const md = model || blank(), pf = Math.max(pushOf(md), 0.05), h = Math.exp(Math.log(clamp(v, 0.05, 20)) / pf);
  f = Math.round(f);
  const hand = (md.hand || []).filter(x => x.f !== key.f && x.f !== f);
  const gone = key.hand ? [...(md.gone || [])] : [...new Set([...(md.gone || []), key.f])];
  return { ...md, moved: true, detail: md.detail ?? defaultDetail(m), hand: [...hand, { f, h }].sort((a, b) => a.f - b.f), gone };
}
