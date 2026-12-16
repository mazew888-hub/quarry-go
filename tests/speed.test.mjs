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
  const s = slopes(w.keys), i = w.keys.findIndex(k => k.y === 40);
  assert.ok(i > 0 && Math.abs(s[i].in - 0.5) < 1e-9 && Math.abs(s[i].out - 0.5) < 1e-9);
});

test('a key changed in the Curve view goes back to its usual tangent', () => {
  const w = toWarp([{ f: 40, v: 0.5 }], N, 1).keys, i = w.findIndex(k => k.y === 40);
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
