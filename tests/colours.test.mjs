import assert from 'node:assert/strict';
import { standOut, pickAt } from '../js/colours.js';

const flat = (r, g, b, n = 400) => { const d = new Uint8ClampedArray(n * 4); for (let i = 0; i < n; i++) d.set([r, g, b, 255], i * 4); return d; };
const warm = ['#E5484D', '#F08C3A', '#F5D153', '#E35D9B'];

// a blue floor: warm colours, not blue
const onBlue = standOut(flat(60, 110, 220));
assert.equal(onBlue.length, 4);
assert.ok(!onBlue.includes('#5A8FF0'), onBlue);
assert.ok(onBlue.some(c => warm.includes(c)), onBlue);
// a white sheet: never white; a black frame: never black
assert.ok(!standOut(flat(250, 250, 250)).includes('#FFFFFF'));
assert.ok(!standOut(flat(10, 10, 12)).includes('#1D1C1E'));
// half red, half green: neither red nor green
const mix = new Uint8ClampedArray(800 * 4); for (let i = 0; i < 800; i++) mix.set(i < 400 ? [229, 72, 77, 255] : [79, 191, 122, 255], i * 4);
const m = standOut(mix); assert.ok(!m.includes('#E5484D') && !m.includes('#4FBF7A'), m);
// eyedropper
assert.equal(pickAt(flat(255, 128, 0, 9), 3, 3, 1, 1), '#FF8000');
console.log('colours ok');
