import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  motionFromGray, extrema, defaultDetail, detailRange, isFresh, keysOf, speedFn, toWarp, followSpeed,
  addHandKey, moveKeyTo, overallOf, PREVIEW_FOLLOW, stepField,
} from '../js/speed.js';
import { frameMap, rateAt, sampler, slopes, setTangent } from '../js/warp.js';

// a shot whose motion swells at 20 and 60 and goes quiet around 40
const N = 81;
const motion = Array.from({ length: N }, (_, f) => 0.2 + Math.exp(-(((f - 20) / 5) ** 2)) + 1.5 * Math.exp(-(((f - 60) / 5) ** 2)));

test('motion read: how much the picture changes from the frame before', () => {
  const g = (v) => new Uint8Array(16).fill(v);
  const m = motionFromGray([g(10), g(10), g(30), g(30)]);
  assert.equal(m.length, 4);
  assert.equal(m[1], 0); assert.equal(m[2], 20); assert.equal(m[3], 0);
  assert.equal(m[0], m[1]);   // the first frame copies the second
});

test('extrema: the biggest peaks and lulls, in frame order', () => {
  const e = extrema(motion, 3);
  assert.deepEqual(e, [20, 40, 60].map(f => e.find(x => Math.abs(x - f) <= 2)));
  assert.equal(extrema(motion, 1).length, 1);
  assert.ok(Math.abs(extrema(motion, 1)[0] - 60) <= 1);   // the tallest hill first
  assert.ok(detailRange(motion).max >= 3);
  assert.ok(defaultDetail(motion) >= 2 && defaultDetail(motion) <= detailRange(motion).max);
});

test('a fresh shot: nothing moved yet, the timing is untouched', () => {
  assert.equal(isFresh(null), true);
  assert.equal(isFresh({ follow: 0, push: 0, detail: null, overall: 0, hand: [], moved: false }), true);
  const sp = speedFn([], N, 1);
  for (const f of [0, 10, 40, 80]) assert.equal(sp(f), 1);
  const w = toWarp([], N, 1);
  assert.deepEqual(frameMap(w.keys, N), Array.from({ length: N }, (_, i) => i));
});

test('Follow: faster where the picture moves most, slower where it is still', () => {
  assert.equal(followSpeed(motion, 60, 0), 1);
  assert.ok(followSpeed(motion, 60, 10) > 1.5);
  assert.ok(followSpeed(motion, 40, 10) < 0.8);
  assert.ok(followSpeed(motion, 60, -10) < 1);   // dragged left it turns the other way
  const keys = keysOf({ follow: 10, push: 0, detail: 3, overall: 0, hand: [], moved: true }, motion);
  assert.equal(keys.length, 3);
  assert.ok(keys.find(k => Math.abs(k.f - 60) <= 2).v > 1 && keys.find(k => Math.abs(k.f - 40) <= 2).v < 1);
});

test('Push scales every key away from 1x, Overall multiplies the whole shot', () => {
  const base = { follow: 10, push: 0, detail: 3, overall: 0, hand: [], moved: true };
  const a = keysOf(base, motion), b = keysOf({ ...base, push: 10 }, motion), c = keysOf({ ...base, push: -20 }, motion);
  a.forEach((k, i) => assert.ok(Math.abs(Math.log(b[i].v)) > Math.abs(Math.log(k.v))));
  c.forEach(k => assert.ok(Math.abs(k.v - 1) < 1e-9));   // all the way left flattens to 1x
  assert.ok(Math.abs(overallOf({ overall: 14 }) - 1.05 ** 14) < 1e-9);
  const fast = toWarp([], N, overallOf({ overall: 14 }));   // about 2x: the shot plays in about half the frames
  assert.ok(Math.abs(frameMap(fast.keys, N).length - Math.round(N / 1.05 ** 14)) <= 1);
});

test('ten taps up and ten taps down land back on exactly the start', () => {
  let k = 0; for (let i = 0; i < 10; i++) k = stepField(k, 1, -20, 20); for (let i = 0; i < 10; i++) k = stepField(k, -1, -20, 20);
  assert.equal(k, 0);
  assert.equal(stepField(20, 1, -20, 20), 20);
});

test('the warp plays the speed curve: slow keys make the shot longer, the ripple moves later frames', () => {
  const keys = [{ f: 40, v: 0.5 }];
  const w = toWarp(keys, N, 1), map = frameMap(w.keys, N);
  assert.ok(map.length > N + 5, `longer: ${map.length}`);
  assert.equal(map[0], 0); assert.equal(map[map.length - 1], N - 1);
  for (let i = 1; i < map.length; i++) assert.ok(map[i] >= map[i - 1], 'never runs backwards');
  const xAt40 = w.X(40);
  assert.ok(Math.abs(rateAt(w.keys, Math.round(xAt40)) - 0.5) < 0.12, `about half speed at the key: ${rateAt(w.keys, Math.round(xAt40))}`);
  assert.ok(Math.abs(rateAt(w.keys, 3) - 1) < 0.1);
  // the key's slope is the speed, so Maya gets the same ease
  const s = slopes(w.keys), i = w.keys.findIndex(k => Math.abs(k.y - 40) < 1);
  assert.ok(i > 0 && Math.abs(s[i].in / speedFn(keys, N, 1)(w.keys[i].y) - 1) < 0.01 && s[i].in === s[i].out);
});

test('a key changed in the Curve view goes back to its usual tangent', () => {
  const w = toWarp([{ f: 40, v: 0.5 }], N, 1).keys, i = w.findIndex(k => Math.abs(k.y - 40) < 1);
  const t = setTangent(w, i, 'linear');
  assert.equal(t[i].s, undefined);
});

test('the Key pill sets a key where the playhead crosses the curve, so nothing moves', () => {
  const m0 = { follow: 10, push: 0, detail: 3, overall: 0, hand: [], moved: true };
  const before = toWarp(keysOf(m0, motion), N, 1);
  const at = 30, m1 = addHandKey(m0, motion, N, at);
  assert.equal(m1.hand.length, 1);
  const after = toWarp(keysOf(m1, motion), N, 1);
  assert.ok(Math.abs(speedFn(keysOf(m1, motion), N, 1)(at) - speedFn(keysOf(m0, motion), N, 1)(at)) < 1e-6);
  assert.ok(Math.abs(frameMap(after.keys, N).length - frameMap(before.keys, N).length) <= 1);
});

test('dragging a key sets it by hand, at its new frame and speed', () => {
  const m0 = { follow: 10, push: 0, detail: 3, overall: 0, hand: [], moved: true };
  const k0 = keysOf(m0, motion), peak = k0.find(k => Math.abs(k.f - 60) <= 2);
  const m1 = moveKeyTo(m0, motion, peak, 58, 3);
  const k1 = keysOf(m1, motion), moved = k1.find(k => k.hand);
  assert.equal(moved.f, 58); assert.ok(Math.abs(moved.v - 3) < 1e-9);
  assert.equal(k1.length, 3);   // the auto key it came from doesn't come back beside it
});

test('the preview is what the first Follow drag lays down', () => {
  assert.ok(PREVIEW_FOLLOW > 0);
  const k = keysOf({ follow: PREVIEW_FOLLOW, push: 0, detail: defaultDetail(motion), overall: 0, hand: [], moved: true }, motion);
  assert.ok(k.length >= 2);
});

test('sampler still works with the speed slopes', () => {
  const w = toWarp([{ f: 20, v: 2 }, { f: 40, v: 0.5 }], N, 1).keys, f = sampler(w);
  let prev = -1; for (let x = 0; x <= w[w.length - 1].x; x += 0.5) { const y = f(x); assert.ok(y >= prev - 1e-6); prev = y; }
});

// ---- 17 Dec notes: Push springs back; tangent handles are each key's ease, long by default and draggable
import { bakePush, setEase, easeOf, EASE_MAX } from '../js/speed.js';

test('Push is a nudge: on release it bakes into the keys and springs back to the middle', () => {
  const m0 = { follow: 10, push: 4, detail: 3, overall: 0, hand: [], moved: true };
  const live = keysOf(m0, motion), baked = bakePush(m0);
  assert.equal(baked.push, 0);
  keysOf(baked, motion).forEach((k, i) => assert.ok(Math.abs(k.v - live[i].v) < 1e-9));
  const twice = bakePush({ ...baked, push: 4 });              // pushing again goes further
  keysOf(twice, motion).forEach((k, i) => assert.ok(Math.abs(Math.log(k.v)) >= Math.abs(Math.log(live[i].v)) - 1e-12));
});

test('each key eases three quarters of the way to its neighbours by default', () => {
  const keys = [{ f: 20, v: 2 }, { f: 40, v: 0.5 }];
  assert.equal(EASE_MAX, 0.75);
  assert.equal(easeOf(keys, N, 0, 'R'), 15); assert.equal(easeOf(keys, N, 0, 'L'), 15);
  assert.equal(easeOf(keys, N, 1, 'R'), 30);
});

test('short eases let the speed settle back to 1x between keys, smoothly as they shrink', () => {
  const two = (e) => [{ f: 20, v: 2, eR: e }, { f: 40, v: 2, eL: e }];
  assert.ok(speedFn(two(null), N, 1)(30) > 1.6, 'long eases carry the speed across');
  assert.ok(Math.abs(speedFn(two(4), N, 1)(30) - 1) < 1e-9, 'short ones come back to 1x');
  assert.ok(Math.abs(speedFn(two(4), N, 1)(20) - 2) < 1e-9 && Math.abs(speedFn(two(4), N, 1)(40) - 2) < 1e-9);
  let prev = speedFn(two(15), N, 1)(30);
  for (let e = 14.75; e >= 9; e -= 0.25) { const v = speedFn(two(e), N, 1)(30); assert.ok(Math.abs(v - prev) < 0.1, `no jump at ${e}: ${prev} → ${v}`); prev = v; }
});

test('dragging a handle sets that side of that key only, and keeps its frame and speed', () => {
  const m0 = { follow: 10, push: 0, detail: 3, overall: 0, hand: [], moved: true };
  const k0 = keysOf(m0, motion), peak = k0.find(k => Math.abs(k.f - 60) <= 2);
  const m1 = setEase(m0, motion, peak, 'L', 3), k1 = keysOf(m1, motion), now = k1.find(k => k.f === peak.f);
  assert.ok(now.hand && now.eL === 3 && now.eR == null && Math.abs(now.v - peak.v) < 1e-9);
  assert.equal(k1.length, k0.length);
  const m2 = moveKeyTo(m1, motion, now, peak.f + 1, 2);      // moving it keeps its eases
  assert.equal(keysOf(m2, motion).find(k => k.hand).eL, 3);
});

test('what plays matches the speed curve everywhere, even over short spans and short eases', () => {
  const cases = [
    [{ f: 28, v: 1.3 }, { f: 33, v: 1.3 }],                                // the 17 Dec screenshot: two keys a few frames apart
    [{ f: 20, v: 2, eR: 3 }, { f: 40, v: 2, eL: 3 }],                      // short eases: back to 1x between
    [{ f: 10, v: 0.4 }, { f: 14, v: 2.5 }, { f: 50, v: 0.6 }],
  ];
  for (const keys of cases) for (const ov of [1, 1.05, 0.8]) {
    const w = toWarp(keys, N, ov), sp = speedFn(keys, N, ov), S = sampler(w.keys), last = w.keys[w.keys.length - 1].x;
    for (let x = 0.5; x < last - 0.5; x += 0.25) {
      const rate = (S(x + 0.125) - S(x - 0.125)) / 0.25, want = sp(S(x));
      assert.ok(Math.abs(rate / want - 1) < 0.06, `${JSON.stringify(keys)} ×${ov} at ${x}: plays ${rate.toFixed(3)}, set ${want.toFixed(3)}`);
    }
  }
});

test('stable at every setting: Overall and Push never bend the curve away from the keys', () => {
  for (let ov = -14; ov <= 14; ov += 2) for (const push of [-15, -5, 0, 10]) for (const follow of [-10, 8, 20]) {
    const md = bakePush({ follow, push, detail: 4, overall: ov, hand: [{ f: 33, h: 1.3 }], gone: [], moved: true });
    const keys = keysOf(md, motion), o = overallOf(md), w = toWarp(keys, N, o), sp = speedFn(keys, N, o), S = sampler(w.keys);
    const last = w.keys[w.keys.length - 1].x;
    for (const k of keys) {   // what plays at each key is the key's own speed
      const x = w.X(k.f), r = (S(x + 0.125) - S(x - 0.125)) / 0.25;
      assert.ok(Math.abs(r / (k.v * o) - 1) < 0.06, `ov ${ov} push ${push} follow ${follow} key ${k.f}: ${r} vs ${k.v * o}`);
    }
    let prev = -1;
    for (let x = 0; x <= last; x += 0.5) { const y = S(x); assert.ok(y >= prev - 1e-6, 'never runs backwards'); prev = y; }
    for (let x = 0.5; x < last - 0.5; x += 0.5) { const r = (S(x + 0.125) - S(x - 0.125)) / 0.25; assert.ok(Math.abs(r / sp(S(x)) - 1) < 0.06, `ov ${ov} at ${x}`); }
  }
});
