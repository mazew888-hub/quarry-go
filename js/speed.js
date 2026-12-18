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
// Push is a nudge: while dragged it scales every key from 1x, and on release it bakes into `scale` and springs back
export const pushOf = m => ((m && m.scale) ?? 1) * (1 + ((m && m.push) || 0) * STEP);
export const bakePush = m => ({ ...m, scale: Math.max(0.1, Math.min(4, pushOf(m))), push: 0 });
// A key's ease on each side (its tangent handle), in video frames: by default three quarters of the way to the neighbour
export const EASE_MAX = 0.75;
export function blank() { return { follow: 0, push: 0, scale: 1, detail: null, overall: 0, hand: [], gone: [], moved: false }; }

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
  const keys = [...auto, ...hand.map(h => ({ f: h.f, v: h.h, hand: true, eL: h.eL ?? null, eR: h.eR ?? null }))].sort((a, b) => a.f - b.f);
  return keys.map(k => ({ ...k, v: Math.exp(Math.log(k.v) * pf) }));
}

// ---------- the speed curve and the warp it plays as
function knots(keys, n) {
  const ks = keys.filter(k => k.f > 0 && k.f < n - 1).map(k => ({ f: k.f, v: k.v, eL: k.eL ?? null, eR: k.eR ?? null }));
  const first = keys.find(k => k.f <= 0), last = keys.find(k => k.f >= n - 1);
  return [{ f: 0, v: first ? first.v : 1 }, ...ks, { f: Math.max(1, n - 1), v: last ? last.v : 1 }];
}
// Speed at video frame f. Each key eases out to the right and in from the left over its ease widths (in
// proportion: ½x and 2x sit the same distance from 1x). Where two keys' eases overlap the speed carries from one to
// the other; as the eases shorten the middle sinks toward 1x, and once they no longer meet it sits at 1x between.
const herm = (t, p0, p1, m0, m1) => { const t2 = t * t, t3 = t2 * t; return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * m1; };
const easeW = (e, gap) => Math.max(0.5, Math.min(EASE_MAX * gap, e ?? EASE_MAX * gap));
export function easeOf(keys, n, i, side) {
  const K = knots(keys, n), j = K.findIndex(k => k.f === keys[i].f), o = side === 'L' ? K[j - 1] : K[j + 1];
  const gap = o ? Math.abs(K[j].f - o.f) : 1, e = side === 'L' ? keys[i].eL : keys[i].eR;
  return easeW(e, gap);
}
export function speedFn(keys, n, overall = 1) {
  const K = knots(keys, n).map(k => ({ ...k, L: Math.log(k.v) }));
  return f => {
    if (f <= K[0].f) return K[0].v * overall;
    let i = 0; while (i < K.length - 2 && K[i + 1].f < f) i++;
    const a = K[i], b = K[i + 1]; if (f >= b.f) return b.v * overall;
    const gap = b.f - a.f, eR = easeW(a.eR, gap), eL = easeW(b.eL, gap);
    let L;
    if (eR + eL <= gap) {   // the eases don't meet: out of a to 1x, 1x, then into b
      L = f <= a.f + eR ? herm((f - a.f) / eR, a.L, 0, 0, 0) : f >= b.f - eL ? herm((f - b.f + eL) / eL, 0, b.L, 0, 0) : 0;
    } else {                // they meet at j; the more they overlap, the more the speed carries across
      const j = a.f + gap * eR / (eR + eL), w = Math.min(1, (eR + eL - gap) / (gap * (2 * EASE_MAX - 1)));
      const m = (a.L + (b.L - a.L) * eR / (eR + eL)) * w;
      const s1 = (m - a.L) / (j - a.f), s2 = (b.L - m) / (b.f - j);
      const s = s1 * s2 > 0 ? 1.5 * 2 * s1 * s2 / (s1 + s2) : 0;
      L = f <= j ? herm((f - a.f) / (j - a.f), a.L, m, 0, s * (j - a.f)) : herm((f - j) / (b.f - j), m, b.L, s * (b.f - j), 0);
    }
    return Math.exp(L) * overall;
  };
}
// The time warp that plays the speed curve. Keys sit on whole played frames, each placed exactly on the curve (the
// video frame that has played by then) with the speed there as its slope; where one span can't follow the shape
// (a short ease, a dip back to 1x) a key goes in between, until what plays is within 3% of what was set.
// X(f) gives the played frame where video frame f lands.
export function toWarp(keys, n, overall = 1) {
  if (n <= 1) return { keys: [{ x: 0, y: 0, t: 'linear' }], X: () => 0 };
  const sp = speedFn(keys, n, overall), h = 0.125, steps = Math.round((n - 1) / h), tab = new Float64Array(steps + 1);
  for (let i = 1; i <= steps; i++) tab[i] = tab[i - 1] + h / sp((i - 0.5) * h);
  // the shot ends on a whole played frame: stretch every played frame by the same hair (under half a frame overall)
  const last = Math.max(1, Math.round(tab[steps])), k = last / tab[steps];
  for (let i = 0; i <= steps; i++) tab[i] *= k;
  const spk = y => sp(y) / k;
  const X = f => { const p = clamp(f, 0, n - 1) / h, i = Math.min(steps - 1, Math.floor(p)); return tab[i] + (tab[i + 1] - tab[i]) * (p - i); };
  const F = x => {   // the video frame that has played by played frame x
    if (x <= 0) return 0; if (x >= tab[steps]) return n - 1;
    let lo = 0, hi = steps; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tab[m] <= x) lo = m; else hi = m; }
    return (lo + (x - tab[lo]) / (tab[hi] - tab[lo])) * h;
  };
  const at = x => { const y = x >= last ? n - 1 : F(x); return { x, y: Math.round(y * 1e4) / 1e4, t: 'smooth', s: Math.round(spk(y) * 1e6) / 1e6 }; };
  const xs = new Set([0, last]);
  for (const k of knots(keys, n).slice(1, -1)) { const x = Math.round(X(k.f)); if (x > 0 && x < last) xs.add(x); }
  let out = [...xs].sort((a, b) => a - b).map(at);
  const off = (a, b) => {   // how far the span a→b plays from the curve
    const dx = b.x - a.x; let worst = 0;
    for (let i = 1; i < 8; i++) {
      const t = i / 8, d = ((6 * t * t - 6 * t) * a.y + (3 * t * t - 4 * t + 1) * dx * a.s + (-6 * t * t + 6 * t) * b.y + (3 * t * t - 2 * t) * dx * b.s) / dx;
      worst = Math.max(worst, Math.abs(d / spk(F(a.x + t * dx)) - 1));
    }
    return worst;
  };
  for (let pass = 0; pass < 8; pass++) {
    const next = [out[0]]; let added = false;
    for (let i = 1; i < out.length; i++) {
      const a = out[i - 1], b = out[i];
      if (b.x - a.x >= 2 && off(a, b) > 0.03) { next.push(at(Math.round((a.x + b.x) / 2))); added = true; }
      next.push(b);
    }
    out = next; if (!added) break;
  }
  return { keys: out, X };
}

// ---------- by hand
// A key at video frame f on the curve as it is, so nothing moves.
export function addHandKey(model, m, n, f) {
  const md = model || blank(), keys = keysOf(md, m), pf = Math.max(pushOf(md), 0.05);
  f = Math.round(clamp(f, 1, n - 2) * 100) / 100;   // exactly under the playhead (a played frame can fall between video frames)
  if (keys.some(k => Math.abs(k.f - f) < 0.01 && k.hand)) return md;
  const v = speedFn(keys, n, 1)(f);
  return { ...md, moved: true, detail: md.detail ?? defaultDetail(m), hand: [...(md.hand || []), { f, h: Math.exp(Math.log(v) / pf) }] };
}
// A key moved to video frame f at speed v (before Overall). An auto key becomes a hand key.
export function moveKeyTo(model, m, key, f, v) {
  const md = model || blank(), pf = Math.max(pushOf(md), 0.05), h = Math.exp(Math.log(clamp(v, 0.05, 20)) / pf);
  f = Math.round(f * 100) / 100;
  const was = (md.hand || []).find(x => x.f === key.f && key.hand) || {};
  const hand = (md.hand || []).filter(x => x.f !== key.f && x.f !== f);
  const gone = key.hand ? [...(md.gone || [])] : [...new Set([...(md.gone || []), key.f])];
  const nk = { f, h }; if (was.eL != null) nk.eL = was.eL; if (was.eR != null) nk.eR = was.eR;
  return { ...md, moved: true, detail: md.detail ?? defaultDetail(m), hand: [...hand, nk].sort((a, b) => a.f - b.f), gone };
}
// A key's tangent handle dragged: its ease on one side ('L' or 'R'), in video frames. An auto key becomes a hand key.
export function setEase(model, m, key, side, frames) {
  const md = model || blank(), pf = Math.max(pushOf(md), 0.05);
  const was = key.hand ? (md.hand || []).find(x => x.f === key.f) : { f: key.f, h: Math.exp(Math.log(key.v) / pf) };
  const nk = { ...was, ['e' + side]: Math.max(0.5, Math.round(frames * 2) / 2) };
  const hand = [...(md.hand || []).filter(x => x.f !== key.f), nk].sort((a, b) => a.f - b.f);
  const gone = key.hand ? [...(md.gone || [])] : [...new Set([...(md.gone || []), key.f])];
  return { ...md, moved: true, detail: md.detail ?? defaultDetail(m), hand, gone };
}
