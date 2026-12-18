// The review player: exact frames, play rate, zoom, loop, notes and shapes, retime sections.
// Ported from the "Vista review test" spike. One player at a time; state comes in from a review
// and every edit goes back out through onChange with just the fields that changed.
import { posAtOrAfter, posAtOrBefore } from './retime.js';
import * as TW from './warp.js';
import { makeSpeedView } from './speedview.js';
import { exportVideo, exportFrames, deliver } from './export.js';
import { standOut, pickAt } from './colours.js';
import { renderer, roundRect } from './render.js';
export { roundRect };
import { ink, widthFor, SMOOTH_DEFAULT } from './stroke.js';
import { isDrawn, drawingAt, drawingStarts, holdOf, legacyHolds, eraseStroke, hitsShape } from './draw.js';

const $ = id => document.getElementById(id);
export const PRESETS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
export const fmt = r => (Math.round(r * 100) / 100) + '×';
const PEN_SIZES = { 1: 2.5, 2: 4.5, 3: 9 };   // on-screen px, so drawing zoomed in gives finer lines (the old three sizes)
const ERASER = 14;        // on-screen px
const PX_PER_FRAME = 10;  // one-finger slide

export function log(s) { const l = $('log2'); if (l) l.textContent += s + '\n'; }
export function status(t, p) { $('status').style.display = t ? 'block' : 'none'; $('stxt').textContent = t || ''; $('sbar').style.width = ((p || 0) * 100) + '%'; }

export function openPlayer(root, { media, review = null, name = 'clip', onChange = () => {}, onBack = () => {}, onExportAll = null }) {
  const ac = new AbortController(), on = (el, ev, fn) => el.addEventListener(ev, fn, { signal: ac.signal });
  const cv = $('cv'), cx = cv.getContext('2d'), sc = $('scrub'), sx = sc.getContext('2d'), lane = $('drawLane'), lx = lane.getContext('2d');
  const { fps, W, H, frames } = media;
  const r0 = review || {};
  // The time warp: a curve of keys (warp.js). Reviews from before it keep their Hold / Cut / Speed sections as a curve.
  let marks = r0.marks ? [...r0.marks] : [];
  let warp = r0.warp && r0.warp.keys && r0.warp.keys.length ? r0.warp.keys.map(k => ({ ...k }))
    : (r0.secs || []).length ? TW.fromSections(frames.length, r0.secs) : null;
  const warped = () => !!warp && !TW.isIdentity(warp, frames.length);
  // the speed view's settings (speed.js), kept beside the curve they make
  let smodel = r0.warp && r0.warp.speed ? JSON.parse(JSON.stringify(r0.warp.speed)) : null;
  let retimed = !!r0.retimed && warped();
  let inF = r0.inF ?? null, outF = r0.outF ?? null, rate = r0.rate || 1, pos = r0.pos || 0;
  // How long each frame's drawing holds. Reviews from before holds existed keep their 12 frames.
  let holds = r0.holds ? { ...r0.holds } : legacyHolds(marks);
  let pen = { color: '#E5484D', size: 2, alpha: 1, pressure: 1, smooth: SMOOTH_DEFAULT };
  const penPx = () => pen.px ?? PEN_SIZES[pen.size] ?? 4.5;   // the stroke's on-screen width: the size slider sets it
  // Drawing aids: tracing paper is kept with the review (Quarry keeps it with the video); onion skin is a preference.
  let trace = r0.trace || 0, lastTrace = trace || 0.5, onion = { on: false, before: 2, after: 2 }, quietAids = false;
  try { onion = { ...onion, ...JSON.parse(localStorage.getItem('qg_onion') || '{}') }; } catch {}
  try { pen = { ...pen, ...JSON.parse(localStorage.getItem('qg_pen') || '{}') }; } catch {}
  pen.pressure = 1;   // Pencil pressure always at full: the most difference between a light and a heavy stroke
  const undoStack = [], redoStack = [];
  const remember = () => { redoStack.length = 0; undoStack.push({ marks: JSON.parse(JSON.stringify(marks)), holds: { ...holds }, warp: warp && warp.map(k => ({ ...k })), smodel: smodel && JSON.parse(JSON.stringify(smodel)) }); if (undoStack.length > 60) undoStack.shift(); };
  let seq = [0], segAt = [null], cutMarks = [], firstPos = new Int32Array(1), shown = null;
  let stroke = null;   // the line being drawn (stroke.js ink)
  let cur = 0, playing = false, tool = null, drag = null, zoom = 1, panX = 0, panY = 0;
  const changed = (...keys) => {
    const o = {}; for (const k of keys) o[k] = { marks, warp: warp && (smodel ? { keys: warp, speed: smodel } : { keys: warp }), retimed, inF, outF, rate, pos, holds, trace }[k]; onChange(o);
    if (keys.includes('marks') || keys.includes('holds')) renderList();
  };
  const stage = $('stage');

  // ---------- timeline
  function rebuild() {
    const n = Math.max(1, frames.length);
    if (retimed && warp) {
      seq = TW.frameMap(warp, n); shown = new Set(seq);
      // how each played frame moves: held, slow, fast or 1x (for the scrub bar), and where it jumps ahead
      segAt = seq.map((v, p) => { const r = TW.rateAt(warp, p); return r <= 0.02 ? HOLDZ : r < 0.95 ? SLOWZ : r > 1.05 ? FASTZ : null; });
      cutMarks = []; for (let p = 1; p < seq.length; p++) if (seq[p] - seq[p - 1] > 1 && segAt[p] !== FASTZ) cutMarks.push(p);
    } else { seq = Array.from({ length: n }, (_, i) => i); segAt = seq.map(() => null); cutMarks = []; shown = null; }
    firstPos = new Int32Array(Math.max(1, frames.length)).fill(-1);
    for (let p = seq.length - 1; p >= 0; p--) firstPos[seq[p]] = p;
    pos = Math.max(0, Math.min(seq.length - 1, pos));
  }
  const lo = () => inF ?? 0, hi = () => outF ?? seq.length - 1;

  // ---------- view: the video sits on a full-screen canvas, fitted into the space the cards leave
  // (between the header and the bottom card upright; the whole screen sideways). Pinch to zoom in or
  // out and drag it anywhere, like Procreate; double-tap fits it back.
  const sideways = () => matchMedia('(orientation:landscape) and (max-height:600px)').matches;
  let area = { top: 0, bottom: 0, right: 0 };
  const isPad = () => matchMedia('(min-width:900px) and (min-height:600px)').matches;
  function sizeAll() {
    const d = devicePixelRatio || 1;
    const sr = stage.getBoundingClientRect();
    cv.width = Math.max(1, sr.width * d); cv.height = Math.max(1, sr.height * d);
    // sideways: the video fills the screen under the edge tabs; in Retime the curve's column takes the right side
    if (sideways()) area = { top: 0, bottom: 0, right: mode === 'retime' ? Math.max(0, sr.right - $('dock').getBoundingClientRect().left) : 0 };
    else {
      const tb = $('top').getBoundingClientRect(), db = $('dock').getBoundingClientRect();
      const mb = isPad() ? tb : $('modes').getBoundingClientRect();   // iPhone: the mode keys share the top edge
      area = { top: Math.max(0, Math.max(tb.bottom, mb.bottom) - sr.top + 8), bottom: Math.max(0, sr.bottom - db.top + 8), right: 0 };
      // iPad: the side panel takes the right, unless it's tucked away
      if (isPad() && !$('player').classList.contains('tucked')) area.right = Math.max(0, sr.right - $('side').getBoundingClientRect().left + 8);
    }
    const r = sc.getBoundingClientRect(); sc.width = r.width * d; sc.height = r.height * d;
    const lr = lane.getBoundingClientRect(); lane.width = lr.width * d; lane.height = lr.height * d;
    if (!$('wPanel').hidden) sizeCurve();
  }
  function view() {
    const d = devicePixelRatio || 1, ah = Math.max(40 * d, cv.height - (area.top + area.bottom) * d), aw = Math.max(40 * d, cv.width - (area.right || 0) * d);
    const fit = Math.min(aw / W, ah / H), s = fit * zoom;
    return { d, s, ox: (aw - W * s) / 2 + panX * d, oy: area.top * d + (ah - H * s) / 2 + panY * d };
  }
  function clampPan() {   // keep at least a quarter of the picture on screen
    const d = devicePixelRatio || 1, v = view(), pw = W * v.s / d, ph = H * v.s / d, cw = cv.width / d, ch = cv.height / d;
    const mx = (cw + pw) / 2 - Math.min(pw, cw) * 0.25, my = (ch + ph) / 2 - Math.min(ph, ch) * 0.25;
    panX = Math.max(-mx, Math.min(mx, panX)); panY = Math.max(-my, Math.min(my, panY));
  }

  // ---------- marks (drawn by render.js, shared with the review exporter)
  const { drawMark, visible, compose, noteBar, barH, frameTag } = renderer({ frames, W, H, state: () => ({ marks, holds, retimed, shown, trace,
    onion: onion.on && !playing && !quietAids ? onion : null }) });

  // ---------- drawing
  const HOLDZ = { type: 'hold' }, SLOWZ = { type: 'speed', r: 0.5 }, FASTZ = { type: 'speed', r: 2 };
  const secLabel = z => z === HOLDZ ? 'hold' : z === SLOWZ ? 'slow' : 'fast';
  let zoomedAt = -1e9, zoomHide = 0;
  let drawQueued = 0;
  function drawSoon() { if (!drawQueued) drawQueued = requestAnimationFrame(() => { drawQueued = 0; draw(); }); }
  let standAt = -1, standT = 0;
  function draw() {
    if (drawQueued) { cancelAnimationFrame(drawQueued); drawQueued = 0; }
    cur = seq[pos] ?? 0;
    if (!playing && standAt !== cur && !$('penRow').hidden && $('penRow').offsetParent) { standAt = cur; clearTimeout(standT); standT = setTimeout(showStand, 120); }   // the suggestions follow the frame
    if (mode === 'note') $('noteBtnTxt').textContent = `${marks.some(m => m.type === 'note' && m.f === cur) ? 'Edit' : 'Add'} note at ${pos + 1}`;   // the frame number on screen (played), not the video's own
    const v = view();
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.fillStyle = '#101114'; cx.fillRect(0, 0, cv.width, cv.height);
    cv.dataset.pic = [v.ox, v.oy, W * v.s, H * v.s].map(n => Math.round(n / v.d)).join(',');   // where the picture sits (for tests)
    cx.setTransform(v.s, 0, 0, v.s, v.ox, v.oy);
    cx.imageSmoothingQuality = zoom > 2 ? 'low' : 'high';
    compose(cx, cur, false); if (drag) drawMark(cx, drag);
    showNoteChip();
    cx.setTransform(1, 0, 0, 1, 0, 0);
    // iPhone: just the played frame (the video's own frame shows in Retime's readout)
    // room for the widest frame number up front, so the ruler beside it never shifts as the digits change
    const dg = String(seq.length).length; $('fr').style.minWidth = `calc(${dg * 2 + 3}ch + 26px)`;
    $('fr').innerHTML = `<b>${pos + 1}</b> / ${seq.length}${retimed && (isPad() || mode === 'retime') ? ` · fr ${cur + 1}` : ''}`;
    if (!playing) markList();
    if (!$('wPanel').hidden) drawCurve();
    $('more').classList.toggle('dim', moreEmpty());
    const got = media.loading ? frames.reduce((n, x) => n + (x ? 1 : 0), 0) : 0;
    // only what's worth a glance: the zoom when zoomed in, and loading while frames come in (no seconds or fps)
    // the zoom shows while you pinch, then gets out of the way (on iPad it stays)
    const zoomNow = isPad() || performance.now() - zoomedAt < 1200;
    if (!isPad() && zoomNow) { clearTimeout(zoomHide); zoomHide = setTimeout(() => draw(), 1300); }
    $('tc').textContent = [Math.abs(zoom - 1) > .01 && zoomNow ? zoom.toFixed(1) + '× zoom' : '', media.loading ? `loading ${Math.round(got / frames.length * 100)}%` : ''].filter(Boolean).join(' · ');
    const hasR = inF !== null || outF !== null;
    // the loop shows only on the ruler (red bracket); hold the ruler to change or clear it
    $('inBtn').lastElementChild.textContent = inF !== null ? `In ${inF + 1}` : 'Set In'; $('inBtn').classList.toggle('on', inF !== null);
    $('outBtn').lastElementChild.textContent = outF !== null ? `Out ${outF + 1}` : 'Set Out'; $('outBtn').classList.toggle('on', outF !== null);
    drawScrub();
  }
  function drawScrub() {
    const w = sc.width, h = sc.height, d = devicePixelRatio || 1, n = seq.length, X = f => w * (f + 0.5) / n, E = p => w * p / n;
    sx.clearRect(0, 0, w, h);
    const r = (x, y, ww, hh, rr) => { sx.beginPath(); sx.roundRect ? sx.roundRect(x, y, ww, hh, rr) : sx.rect(x, y, ww, hh); sx.fill(); };
    // Quarry's timeline: a dark frame ruler, a tick at every frame (where they fit) and numbers spaced to read
    const cs = getComputedStyle(sc), cv = (k, f) => cs.getPropertyValue(k).trim() || f;   // ruler colours follow the theme
    sx.fillStyle = cv('--ruler', 'rgba(10,12,16,.32)'); r(0, 0, w, h, 6 * d);
    const cell = w / n, every = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000].find(k => k * cell >= 30 * d) || 1000;
    sx.fillStyle = cv('--tick', 'rgba(255,255,255,.07)');
    if (cell >= 4 * d) for (let p = 1; p < n; p++) sx.fillRect(Math.round(E(p)), h - 6 * d, Math.max(1, d / 2), 6 * d);
    sx.font = `500 ${9 * d}px Rubik,system-ui`; sx.textAlign = 'left'; sx.textBaseline = 'alphabetic';
    for (let p = 0; p < n; p += every) {
      sx.fillStyle = cv('--tick2', 'rgba(255,255,255,.16)'); sx.fillRect(Math.round(E(p)), h - 12 * d, Math.max(1, d / 2), 12 * d);
      if (E(p) + 3 * d + sx.measureText(String(p + 1)).width < w - 2 * d) { sx.fillStyle = cv('--rulerTxt', 'rgba(236,238,241,.42)'); sx.fillText(String(p + 1), E(p) + 3 * d, h - 4 * d); }
    }
    // retime sections: slow darker blue, fast lighter blue, hold pale, cut coral (a thin mark once it's gone)
    for (let p = 0; p < n;) {
      const z = segAt[p]; let q = p; while (q < n && segAt[q] === z) q++;
      if (z) {
        const x0 = E(p), x1 = E(q);
        sx.fillStyle = z.type === 'cut' ? 'rgba(232,144,140,.32)' : z.type === 'hold' ? 'rgba(236,238,241,.22)' : z.r < 1 ? 'rgba(74,117,144,.75)' : 'rgba(134,176,194,.45)';
        r(x0 + d, h / 2 - 15 * d, Math.max(2 * d, x1 - x0 - 2 * d), 30 * d, 5 * d);
        const t = secLabel(z); sx.font = `600 ${10 * d}px Rubik,system-ui`;
        if (x1 - x0 > sx.measureText(t).width + 8 * d) { sx.fillStyle = z.type === 'cut' ? '#E8908C' : '#ECEEF1'; sx.textAlign = 'center'; sx.fillText(t, (x0 + x1) / 2, h / 2 - 6 * d); }
      }
      p = q;
    }
    sx.fillStyle = '#E8908C'; for (const p of cutMarks) r(E(p) - 1.5 * d, h / 2 - 15 * d, 3 * d, 30 * d, 1.5 * d);
    if (inF !== null || outF !== null) {
      // the loop: shade outside it, a red bracket along it, a drag handle at each end
      const a0 = E(lo()), a1 = E(hi() + 1);
      sx.fillStyle = 'rgba(0,0,0,.32)'; sx.fillRect(0, 0, a0, h); sx.fillRect(a1, 0, w - a1, h);
      sx.fillStyle = '#FF4D67'; sx.fillRect(a0, 0, a1 - a0, 2 * d); sx.fillRect(a0, h - 2 * d, a1 - a0, 2 * d);
      for (const x of [a0, a1]) r(x - 4 * d, 0, 8 * d, h, 4 * d);
    }
    sx.fillStyle = '#E8908C'; for (const m of marks) { const p = firstPos[m.f]; if (p >= 0 && !(retimed && shown && !shown.has(m.f))) r(X(p) - 1.5 * d, h / 2 + 7 * d, 3 * d, 7 * d, 1.5 * d); }
    if (media.loading) { sx.fillStyle = '#6FBF8E'; for (let p = 0; p < n;) { const has = !!frames[seq[p]]; let q = p; while (q < n && !!frames[seq[q]] === has) q++; if (has) sx.fillRect(E(p), h - 3 * d, E(q) - E(p), 2 * d); p = q; } }
    // handle: a plain round knob on the track
    // the playhead: Quarry's green block over the current frame's cell
    { const cw = Math.max(cell, 8 * d), x0 = Math.max(0, Math.min(w - cw, E(pos) + cell / 2 - cw / 2));
      sx.fillStyle = '#7FD4B0'; r(x0, 0, cw, h, 3 * d); }
    drawLane();
  }

  // ---------- the drawings lane: one bar per drawing, as long as it holds; drag its light end to change that
  function spanOf(s) {  // first and last timeline positions a drawing shows on
    const e = s + holdOf(holds, s) - 1; let a = -1, b = -1;
    for (let p = 0; p < seq.length; p++) if (seq[p] >= s && seq[p] <= e && drawingAt(marks, holds, seq[p]) === s) { if (a < 0) a = p; b = p; }
    return a < 0 ? null : [a, b];
  }
  function drawLane() {
    const w = lane.width, h = lane.height, d = devicePixelRatio || 1, n = seq.length, E = p => w * p / n;
    lx.clearRect(0, 0, w, h);
    for (const s of drawingStarts(marks)) {
      const sp = spanOf(s); if (!sp) continue;
      const m = marks.find(x => isDrawn(x) && x.f === s), x0 = E(sp[0]), x1 = E(sp[1] + 1);
      lx.globalAlpha = .85; lx.fillStyle = (m && m.color) || '#FF3B5C';
      lx.beginPath(); lx.roundRect ? lx.roundRect(x0 + d, 3 * d, Math.max(3 * d, x1 - x0 - 2 * d), h - 6 * d, 3 * d) : lx.rect(x0, 3 * d, x1 - x0, h - 6 * d); lx.fill();
      lx.globalAlpha = 1; lx.fillStyle = '#ECEEF1';
      lx.beginPath(); lx.roundRect ? lx.roundRect(x1 - 5 * d, d, 4 * d, h - 2 * d, 2 * d) : lx.rect(x1 - 5 * d, d, 4 * d, h - 2 * d); lx.fill();
    }
  }
  let laneDrag = null;
  const lanePos = e => { const r = lane.getBoundingClientRect(); return { x: e.clientX - r.left, w: r.width, p: Math.min(seq.length - 1, Math.max(0, Math.floor((e.clientX - r.left) / r.width * seq.length))) }; };
  on(lane, 'pointerdown', e => {
    stop(); lane.setPointerCapture(e.pointerId); poke();
    const { x, w, p } = lanePos(e), n = seq.length;
    let best = null;
    for (const s of drawingStarts(marks)) {
      const sp = spanOf(s); if (!sp) continue;
      const end = w * (sp[1] + 1) / n, start = w * sp[0] / n;
      if (Math.abs(x - end) <= 14) { if (!best || best.kind !== 'end' || Math.abs(x - end) < best.dx) best = { kind: 'end', s, dx: Math.abs(x - end) }; }
      else if (x >= start && x < end && (!best || best.kind !== 'end')) best = { kind: 'bar', s, start: sp[0] };
    }
    if (!best) return;
    if (best.kind === 'bar') { pos = best.start; draw(); changed('pos'); return; }
    remember(); laneDrag = { s: best.s, changedHold: false };
  });
  on(lane, 'pointermove', e => {
    if (!laneDrag) return;
    const { p } = lanePos(e), s = laneDrag.s;
    const next = drawingStarts(marks).find(x => x > s);
    let hold = Math.max(1, seq[p] - s + 1);
    if (next !== undefined) hold = Math.min(hold, next - s);   // a hold stops where the next drawing starts
    if (hold !== holdOf(holds, s)) { if (hold === 1) delete holds[s]; else holds[s] = hold; laneDrag.changedHold = true; draw(); }
  });
  on(lane, 'pointerup', () => {
    if (!laneDrag) return;
    if (laneDrag.changedHold) changed('holds');
    else { undoStack.pop(); const sp = spanOf(laneDrag.s); if (sp) { pos = sp[0]; draw(); changed('pos'); } }  // a tap on the end jumps too
    laneDrag = null;
  });

  // ---------- scrub bar: only ever moves the playhead, and stays inside In/Out
  let scrubbing = false;
  const frameAt = e => { const r = sc.getBoundingClientRect(); return Math.min(seq.length - 1, Math.max(0, Math.floor((e.clientX - r.left) / r.width * seq.length))); };
  let endDrag = null, ioT = 0, ioAt = null;
  let nearEnd = null;   // pressed by a loop end: moving drags it, holding still opens Set In / Set Out
  const scrubMove = e => {
    if (nearEnd && ioAt && Math.abs(e.clientX - ioAt.x) > 6) { clearTimeout(ioT); ioAt = null; endDrag = nearEnd; nearEnd = null; if (endDrag === 'in' && inF === null) inF = lo(); if (endDrag === 'out' && outF === null) outF = hi(); }
    if (ioAt && Math.abs(e.clientX - ioAt.x) > 8) { clearTimeout(ioT); ioAt = null; }
    if (endDrag) { const f = frameAt(e); if (endDrag === 'in') inF = Math.min(f, outF ?? seq.length - 1); else outF = Math.max(f, inF ?? 0); pos = Math.max(lo(), Math.min(hi(), pos)); draw(); return; }
    if (!scrubbing) return; pos = Math.max(lo(), Math.min(hi(), frameAt(e))); draw();
  };
  on(sc, 'pointerdown', e => {
    stop(); sc.setPointerCapture(e.pointerId); poke(); hideIo();
    // near an end of the loop: drag that end
    if (inF !== null || outF !== null) {
      const r = sc.getBoundingClientRect(), x = e.clientX - r.left, ex = f => r.width * f / seq.length;
      nearEnd = Math.abs(x - ex(lo())) < 14 ? 'in' : Math.abs(x - ex(hi() + 1)) < 14 ? 'out' : null;
    } else nearEnd = null;
    const fAt = frameAt(e);
    if (!nearEnd) { scrubbing = true; scrubMove(e); }
    // held still: Set In / Set Out for that frame, right above the finger
    ioAt = { x: e.clientX }; clearTimeout(ioT);
    ioT = setTimeout(() => { if (!ioAt) return; if (nearEnd) { nearEnd = null; pos = fAt; draw(); } scrubbing = false; navigator.vibrate && navigator.vibrate(12); showIo(ioAt.x); ioAt = null; changed('pos'); }, 450);
  });
  on(sc, 'pointermove', scrubMove);
  on(sc, 'pointerup', () => {
    clearTimeout(ioT); ioAt = null; nearEnd = null;
    if (endDrag) { endDrag = null; changed('inF', 'outF'); return; }
    if (scrubbing) { scrubbing = false; changed('pos'); }
  });
  on(sc, 'contextmenu', e => e.preventDefault());
  function showIo(x, above) {   // above: the screen y to sit over (default: the ruler)
    const m = $('ioMenu'); m.hidden = false;
    const pr = $('player').getBoundingClientRect(), sr = above != null ? { top: above } : sc.getBoundingClientRect(), mw = m.offsetWidth;
    const left = Math.max(8, Math.min(pr.width - mw - 8, x - pr.left - mw / 2));
    m.style.left = left + 'px'; m.style.top = (sr.top - pr.top - m.offsetHeight - 10) + 'px';
    m.style.setProperty('--ax', (x - pr.left - left) + 'px');
  }
  function hideIo() { $('ioMenu').hidden = true; }
  $('ioClear').onclick = () => { hideIo(); inF = outF = null; draw(); poke(); changed('inF', 'outF'); };

  // ---------- In / Out: tap sets; hold clears that point; the loop chip clears both
  const pressed = { t: 0, long: false };
  $('inBtn').onclick = () => { hideIo(); if (pressed.long) return; inF = pos; if (outF !== null && outF < inF) outF = null; draw(); poke(); changed('inF', 'outF'); };
  $('outBtn').onclick = () => { hideIo(); if (pressed.long) return; outF = pos; if (inF !== null && inF > outF) inF = null; draw(); poke(); changed('inF', 'outF'); };
  for (const [id, clear] of [['inBtn', () => { inF = null; }], ['outBtn', () => { outF = null; }]]) {
    const el = $(id);
    on(el, 'pointerdown', () => { pressed.long = false; clearTimeout(pressed.t);
      pressed.t = setTimeout(() => { pressed.long = true; clear(); navigator.vibrate && navigator.vibrate(15); draw(); poke(); changed('inF', 'outF'); }, 450); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) on(el, ev, () => clearTimeout(pressed.t));
    on(el, 'contextmenu', e => e.preventDefault());
  }

  // ---------- playback: real time decides the frame, looping inside the range
  let raf = 0, startT = 0, startF = 0;
  function play() {
    if (pos < lo() || pos >= hi()) pos = lo();
    playing = true; $('play').textContent = '❚❚'; startT = performance.now(); startF = pos;
    const tick = now => {
      if (!playing) return;
      const a = lo(), len = hi() - a + 1;
      const f = startF + Math.floor((now - startT) / 1000 * fps * rate);
      pos = a + ((f - a) % len + len) % len;
      draw(); raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick); poke();
  }
  function stop() { const was = playing; playing = false; cancelAnimationFrame(raf); $('play').textContent = '▶︎'; showUi(); if (was) { drawCurve(); changed('pos'); } }
  $('play').onclick = () => playing ? stop() : play();
  $('stepBack').onclick = () => { stop(); stepBy(-1); draw(); changed('pos'); };
  $('stepFwd').onclick = () => { stop(); stepBy(1); draw(); changed('pos'); };

  // ---------- one play-rate control: presets + custom
  function setRate(r) {
    rate = Math.max(0.01, Math.min(8, r)); $('rateBtn').textContent = fmt(rate);
    if (playing) { startT = performance.now(); startF = pos; }
    renderRates();
  }
  function renderRates() {
    $('rateList').innerHTML = PRESETS.map(r => `<div class="opt${r === rate ? ' on' : ''}" data-r="${r}">${fmt(r)}</div>`).join('');
    $('customOpt').classList.toggle('on', !PRESETS.includes(rate));
    $('customOpt').textContent = PRESETS.includes(rate) ? 'Custom…' : `Custom (${fmt(rate)})`;
  }
  $('rateList').onclick = e => { const r = e.target.dataset.r; if (r) { setRate(+r); closeSheets(); changed('rate'); } };
  $('rateBtn').onclick = () => { $('customBox').style.display = 'none'; openSheet('rateVeil'); };
  $('customOpt').onclick = () => { $('customBox').style.display = 'block'; $('customIn').value = rate; $('customIn').focus(); };
  $('customOk').onclick = () => { const r = parseFloat($('customIn').value); if (r > 0) { setRate(r); changed('rate'); } closeSheets(); };

  // ---------- sheets
  function openSheet(id) { $(id).style.display = 'flex'; showUi(true); }
  function closeSheets() { for (const v of document.querySelectorAll('.veil')) v.style.display = 'none'; poke(); }
  for (const v of document.querySelectorAll('.veil')) on(v, 'click', e => { if (e.target === v) closeSheets(); });
  // ••• holds Reset zoom; with nothing in it the button dims and a tap does nothing (no empty sheet)
  function moreEmpty() { return Math.abs(zoom - 1) < .01 && !panX && !panY; }
  $('more').onclick = () => { if (moreEmpty()) return; stop(); renderNotes(); updateRetimeUi(); $('reset').hidden = false; openSheet('moreVeil'); };
  $('expKey').onclick = () => { stop(); updateRetimeUi(); $('copyFrameSub').textContent = `Frame ${pos + 1}, ready to paste`; openSheet('expVeil'); };
  // a single frame as a picture: the frame on screen with its drawings, its number in the bottom-right corner
  const frameShot = () => {
    const oc = document.createElement('canvas').getContext('2d'); oc.canvas.width = W; oc.canvas.height = H;
    exportCompose(oc, cur, false);
    const t = String(pos + 1), fs = Math.max(18, Math.round(W / 24)), pad = fs * 0.55;
    oc.font = `700 ${fs}px Rubik,system-ui,sans-serif`; const tw = oc.measureText(t).width;
    const bw = tw + pad * 2, bh = fs * 1.6, x = W - bw - fs * 0.6, y = H - bh - fs * 0.6;
    oc.fillStyle = 'rgba(16,17,20,.72)'; oc.beginPath(); oc.roundRect ? oc.roundRect(x, y, bw, bh, bh / 2) : oc.rect(x, y, bw, bh); oc.fill();
    oc.fillStyle = '#fff'; oc.textBaseline = 'middle'; oc.textAlign = 'center'; oc.fillText(t, x + bw / 2, y + bh / 2 + 1);
    return new Promise(res => oc.canvas.toBlob(res, 'image/png'));
  };
  const shotName = () => `${name} - frame ${pos + 1}.png`;
  $('copyFrame').onclick = () => {
    closeSheets(); const n = pos + 1, blob = frameShot();
    try {
      // the picture is handed over as a promise, inside the tap: iPhone only allows the clipboard then
      navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
        .then(() => { status(`Frame ${n} copied`, 0); setTimeout(() => status(''), 1600); },
              e => { log('copy: ' + e.message); blob.then(b => deliver(new File([b], shotName(), { type: 'image/png' }), { cap: 'Frame ready', btn: 'Share frame' })); });
    } catch (e) { log('copy: ' + e.message); blob.then(b => deliver(new File([b], shotName(), { type: 'image/png' }), { cap: 'Frame ready', btn: 'Share frame' })); }
  };

  $('back').onclick = () => { stop(); onBack(); };
  $('reset').onclick = () => { zoom = 1; panX = panY = 0; draw(); closeSheets(); };
  // this video's whole feedback set (notes video, notes file, Maya image plane, Maya time warp), as from its day
  $('exportAll').hidden = !onExportAll;
  $('exportAll').onclick = () => { closeSheets(); onExportAll && onExportAll(); };

  // ---------- controls fade while playing; a tap brings them back
  let fadeT = 0;
  const uis = () => document.querySelectorAll('#player .ui');
  function showUi(stay) { for (const u of uis()) u.classList.remove('hide'); clearTimeout(fadeT); if (!stay) poke(); }
  function poke() {
    clearTimeout(fadeT); for (const u of uis()) u.classList.remove('hide');
    fadeT = setTimeout(() => { if (playing && !scrubbing && !mode) for (const u of uis()) u.classList.add('hide'); }, 2200);
  }
  const uiHidden = () => $('bot').classList.contains('hide');

  // ---------- touch on the video
  // Tools draw. Otherwise: one finger slides to scrub, a tap on the left/right third steps a frame,
  // a tap in the middle shows/hides the controls (double-tap there fits the zoom), two fingers pinch and pan.
  const pts = new Map(); let pinch = null, tapStart = null, lastTap = 0, sliding = false, erasing = null;
  // The eraser rubs out what it passes over in the drawing showing on this frame.
  function eraseAt() {
    const s = drawingAt(marks, holds, cur); if (s === null) return;
    const path = erasing.path.slice(-2), out = [];
    for (const m of marks) {
      if (!isDrawn(m) || m.f !== s) { out.push(m); continue; }
      if (m.type === 'draw') {
        const parts = eraseStroke(m.pts, path, erasing.r + (m.size || 3) / 2);
        if (parts.length === 1 && parts[0] === m.pts) { out.push(m); continue; }
        erasing.hit = true; for (const p of parts) out.push({ ...m, pts: p });
      } else if (path.some(p => hitsShape(m, p, erasing.r + (m.size || 3) / 2))) erasing.hit = true;
      else out.push(m);
    }
    marks = out;
    if (!drawingStarts(marks).includes(s)) delete holds[s];
    draw();
  }
  const box = () => cv.getBoundingClientRect();
  const toVideo = (x, y) => { const v = view(), d = v.d, b = box(); return [((x - b.left) * d - v.ox) / v.s, ((y - b.top) * d - v.oy) / v.s]; };
  const stepBy = n => { const a = lo(), len = hi() - a + 1; pos = a + (((pos - a + n) % len) + len) % len; };
  // two fingers tapped together: undo; three: redo (as in Procreate)
  let multi = null, pencilSeen = false, penPressure = false;
  // pressure to a width factor: harder presses thicken the line, as much as the Pressure setting says
  on(cv, 'pointerdown', e => {
    if (picking) { e.preventDefault(); pickFrom(e.clientX, e.clientY); return; }
    try { cv.setPointerCapture(e.pointerId); } catch {}
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) multi = { t: performance.now(), n: 1, moved: false, at: new Map() };
    if (multi) { multi.n = Math.max(multi.n, pts.size); multi.at.set(e.pointerId, [e.clientX, e.clientY]); }
    if (pts.size >= 3) { if (drag) drag = null; return; }
    if (pts.size === 2) {
      drag = null; tapStart = null; sliding = false; const [a, b] = [...pts.values()];
      pinch = { d0: Math.hypot(a[0] - b[0], a[1] - b[1]), z0: zoom, mx: (a[0] + b[0]) / 2, my: (a[1] + b[1]) / 2, px: panX, py: panY }; return;
    }
    tapStart = { x: e.clientX, y: e.clientY, t: performance.now(), f: pos };
    sliding = false;
    // Apple Pencil draws any time (the pen, or the shape or eraser picked); once it has been used,
    // fingers only scrub, pinch and move, like Procreate.
    const isPen = e.pointerType === 'pen'; if (isPen) pencilSeen = true;
    const tool_ = isPen ? (tool || 'draw') : (pencilSeen ? null : tool);
    penPressure = isPen && pen.pressure > 0;
    if (tool_) {
      const tool = tool_; tapStart = null;
      stop(); const [x, y] = toVideo(e.clientX, e.clientY);
      const v = view(), toVid = px => px * v.d / v.s;   // on-screen px to picture px at this zoom
      if (tool === 'erase') { remember(); erasing = { path: [[x, y]], r: toVid(ERASER), hit: false }; eraseAt(); return; }
      // Drawing on a frame where an earlier drawing still holds adds to that drawing.
      const s = drawingAt(marks, holds, cur), f = s ?? cur, style = { color: pen.color, size: Math.round(toVid(penPx()) * 10) / 10, ...(pen.alpha < 1 ? { alpha: Math.round(pen.alpha * 100) / 100 } : {}) };
      if (tool === 'draw') {
        stroke = ink({ pen: penPressure, brush: !isPen, smooth: pen.smooth ?? SMOOTH_DEFAULT, toPoint: ev => toVideo(ev.clientX, ev.clientY), k: v.s / (devicePixelRatio || 1), a: pen.pressure ?? 1 });   // finger: thick-thin from speed
        stroke.down(e); drag = { f, type: 'draw', pts: stroke.pts, pen: isPen, ...style };
      } else drag = { f, type: tool, x1: x, y1: y, x2: x, y2: y, ...style };
    }
  });
  on(cv, 'pointermove', e => {
    if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (multi && multi.at.has(e.pointerId)) { const [x0, y0] = multi.at.get(e.pointerId); if (Math.hypot(e.clientX - x0, e.clientY - y0) > 12) multi.moved = true; }
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()], dd = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const z = Math.max(0.3, Math.min(12, pinch.z0 * dd / pinch.d0));
      const r = box(), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, cxm = r.left + r.width / 2, cym = r.top + area.top + (r.height - area.top - area.bottom) / 2;
      panX = (pinch.mx - cxm - pinch.px) * (1 - z / pinch.z0) + pinch.px + (mx - pinch.mx);
      panY = (pinch.my - cym - pinch.py) * (1 - z / pinch.z0) + pinch.py + (my - pinch.my);
      zoom = z; zoomedAt = performance.now(); clampPan(); draw(); return;
    }
    if (erasing) { erasing.path.push(toVideo(e.clientX, e.clientY)); eraseAt(); return; }
    if (drag) {
      const [x, y] = toVideo(e.clientX, e.clientY);
      if (drag.type === 'draw') {
        // Every pen sample (the Pencil reports many between frames), each pulled through the stabilizer;
        // a point is kept once the steadied pen has moved most of a screen pixel. Pressure is eased too.
        const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
        stroke.move(evs.length ? evs : [e]);
      }
      else [drag.x2, drag.y2] = [x, y];
      drawSoon(); return;   // the Pencil sends many moves a frame: draw once per screen refresh
    }
    if (!tapStart) return;
    const dx = e.clientX - tapStart.x;
    if (!sliding && Math.abs(dx) > 8) { sliding = true; stop(); showUi(true); tapStart.x = e.clientX; }
    if (sliding) {
      const n = Math.round((e.clientX - tapStart.x) / PX_PER_FRAME);
      const a = lo(), len = hi() - a + 1; pos = a + (((tapStart.f - a + n) % len) + len) % len; draw();
    }
  });
  const up = e => {
    pts.delete(e.pointerId);
    if (multi && multi.n >= 2) {
      if (pts.size === 0) {
        const quick = !multi.moved && performance.now() - multi.t < 400, n = multi.n; multi = null; pinch = null; tapStart = null;
        if (quick) { stop(); $(n === 2 ? 'undo' : 'redo').click(); }
      } else if (pts.size < 2) pinch = null;
      return;
    }
    if (pinch) { if (pts.size < 2) pinch = null; tapStart = null; return; }
    if (erasing) { if (erasing.hit) changed('marks'); else undoStack.pop(); erasing = null; draw(); return; }
    if (drag) {
      if (drag.type === 'draw') stroke.up(e);
      // a Pencil tap leaves a dot; a finger needs a real stroke (so a stray touch doesn't mark the frame)
      const big = drag.type === 'draw' ? drag.pts.length > 2 || (drag.pen && drag.pts.length > 0) : Math.hypot(drag.x2 - drag.x1, drag.y2 - drag.y1) > 6;
      if (drag.type === 'draw') delete drag.pen;
      if (big) { remember(); marks.push(drag); changed('marks'); usedColor(drag.color); } drag = null; draw(); return;
    }
    if (sliding) { sliding = false; tapStart = null; poke(); changed('pos'); return; }
    if (tapStart && Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y) < 10 && performance.now() - tapStart.t < 350) {
      const r = box(), third = (e.clientX - r.left) / r.width;
      if (third < 0.3) { stop(); stepBy(-1); draw(); changed('pos'); }
      else if (third > 0.7) { stop(); stepBy(1); draw(); changed('pos'); }
      else {
        const now = performance.now();
        if (now - lastTap < 300) { zoom = 1; panX = panY = 0; draw(); lastTap = 0; }
        else { lastTap = now; if (uiHidden()) poke(); else if (playing) for (const u of uis()) u.classList.add('hide'); }
      }
    }
    tapStart = null;
  };
  on(cv, 'pointerup', up); on(cv, 'pointercancel', up);
  on(window, 'resize', () => { sizeAll(); clampPan(); draw(); });
  // iPhone reports a rotation before it has laid the screen out again: size the canvases whenever their boxes
  // actually change, and once more after the turn settles, so the video never draws stretched.
  const ro = new ResizeObserver(() => { sizeAll(); clampPan(); draw(); });
  for (const el of [stage, sc, lane, $('wCurve')]) ro.observe(el);
  // If iOS runs short of graphics memory it can drop a canvas's picture (it goes black) and give it back later:
  // draw everything again the moment it does, rather than waiting for the video to be reopened.
  for (const el of [cv, sc, lane, $('wCurve')]) {
    on(el, 'contextlost', e => { e.preventDefault(); log('picture dropped by the system (low graphics memory)'); });
    on(el, 'contextrestored', () => { sizeAll(); draw(); drawCurve(); });
  }
  // the bottom card grows and shrinks with the mode: keep what sits above it (the mode keys) clear of it
  const dockRo = new ResizeObserver(() => $('player').style.setProperty('--dockH', $('dock').offsetHeight + 'px'));
  dockRo.observe($('dock')); ac.signal.addEventListener('abort', () => { dockRo.disconnect(); ro.disconnect(); });
  ac.signal.addEventListener('abort', () => ro.disconnect());
  on(window, 'orientationchange', () => setTimeout(() => { sizeAll(); clampPan(); draw(); }, 350));

  // ---------- notes bar: as in the exported video. A black bar right under the picture (over it if there's no room):
  // the latest note so far stays up with an "F n" tag (the frame on screen it's about); before the first note it lists
  // the frames that have notes. One height always; a long note's text shrinks to fit it.
  let barKey = '';
  function showNoteChip() {
    const el = $('noteChip');
    const at = new Map(); seq.forEach((v, k) => { if (!at.has(v)) at.set(v, k + 1); });
    const notes = marks.filter(m => m.type === 'note' && at.has(m.f)).map(m => ({ m, n: at.get(m.f) }));
    if (!notes.length) { el.style.display = 'none'; barKey = ''; return; }
    const live = notes.filter(o => o.n <= pos + 1), last = live.length ? Math.max(...live.map(o => o.n)) : 0, now = live.filter(o => o.n === last);
    // where the picture is on screen
    const v = view(), px = v.ox / v.d, py = v.oy / v.d, pw = W * v.s / v.d, ph = H * v.s / v.d;
    const sw = stage.clientWidth, left = Math.max(0, px), width = Math.min(sw, px + pw) - left, bh = 72;
    const dockTop = $('dock').getBoundingClientRect().top - stage.getBoundingClientRect().top;
    const top = py + ph + bh <= dockTop - 4 ? py + ph : Math.min(py + ph, dockTop) - bh;
    Object.assign(el.style, { display: 'flex', left: left + 'px', width: Math.max(160, width) + 'px', top: top + 'px', height: bh + 'px' });
    const key = now.length ? 'n' + last + now.map(o => o.m.text).join('|') : 'list' + notes.map(o => o.n).join(',');
    if (key === barKey) return; barKey = key;
    el.innerHTML = '';
    if (now.length) {
      const tag = document.createElement('span'); tag.className = 'ftag'; tag.textContent = `F ${last}`;
      const t = document.createElement('span'); t.className = 'nt'; t.textContent = now.map(o => o.m.text).join('  ·  ');
      el.append(tag, t);
      fitBar(t);
    } else {
      const list = [...new Set(notes.map(o => o.n))].sort((a, b) => a - b);
      const t = document.createElement('span'); t.className = 'nt lst'; t.textContent = `Notes on frame${list.length > 1 ? 's' : ''} ${list.join(', ')}`;
      el.append(t); fitBar(t);
    }
  }
  function fitBar(t) {   // the biggest size (up to normal) at which the whole note fits the fixed bar
    let fs = 14; t.style.fontSize = fs + 'px';
    while (fs > 6 && t.scrollHeight > t.clientHeight + 1) { fs *= 0.94; t.style.fontSize = fs + 'px'; }
  }

  // ---------- annotate
  function pick(t) {
    tool = tool === t ? null : t;
    for (const k of ['draw', 'arrow', 'box', 'circle']) $(k + 'Btn').classList.toggle('on', tool === k);
    $('eraseBtn').classList.toggle('on', tool === 'erase');
    poke();
  }
  // ---------- modes: Draw, Note, Retime (or none: just watching). Each brings its own tools.
  let mode = null;
  const undoTo = slot => { $(slot).append($('undo'), $('redo')); };
  // iPhone: Size, Opacity and Smoothing live in the colour pop-up, as labelled pills (not edge sliders over the video)
  if (!isPad()) {
    const pal = $('pal'); for (const id of ['sizeSl', 'opSl', 'smSl']) pal.before($(id)); $('player').classList.add('phone');
    $('player').append($('pNotes'));   // iPhone: the note key is a drawer / edge key of its own, not a row in the bottom card
  }
  function setTray(open) {   // Draw mode: the tool card beside the Draw key, the edge sliders
    if (open) { setWarpMode(false); setNoteMode(false); undoTo('drawUndoSlot'); mode = 'draw'; } else if (mode === 'draw') mode = null;
    $('tray').hidden = !open; $('sizeSl').hidden = !open; $('opSl').hidden = !open; $('smSl').hidden = !open;
    if (!open || isPad()) $('penRow').hidden = !open;   // iPad: the colours sit in the panel while drawing
    if (open) showAids();
    $('annBtn').classList.toggle('on', open); $('player').classList.toggle('drawing', open);
    fitDock();
  }
  // iPhone Note mode: All notes opens the list of every note and drawing (tap one to go to its frame)
  $('allNotes').onclick = () => { const o = !$('pNotes').classList.contains('open'); $('pNotes').classList.toggle('open', o); $('allNotes').setAttribute('aria-expanded', o); };
  function setNoteMode(open) {
    if (!open) $('pNotes').classList.remove('open');
    if (open) { setTray(false); setWarpMode(false); mode = 'note'; } else if (mode === 'note') mode = null;
    $('pNotes').hidden = !open; $('noteMode').classList.toggle('on', open); $('player').classList.toggle('noting', open);
    if (open) $('noteBtnTxt').textContent = `${marks.some(m => m.type === 'note' && m.f === cur) ? 'Edit' : 'Add'} note at ${pos + 1}`;
    fitDock();
  }
  $('annBtn').onclick = () => {
    const open = $('tray').hidden; setTray(open);
    if (open) { stop(); if (!tool) pick('draw'); showPen(); } else { if (tool) pick(null); showUi(); }
  };
  $('noteMode').onclick = () => { const open = $('pNotes').hidden; if (tool) pick(null); setNoteMode(open); };
  $('colorBtn').onclick = () => { $('penRow').hidden = !$('penRow').hidden; if (!$('penRow').hidden) { showAids(); showStand(); } };
  // iPad: tuck the side panel away for watching, and back
  $('sideTab').onclick = () => { $('player').classList.toggle('tucked'); fitDock(); };
  // the bottom card's height places the mode pill and the tool cards just above it
  function fitDock() { requestAnimationFrame(() => { $('player').style.setProperty('--dockH', $('dock').offsetHeight + 'px'); sizeAll(); clampPan(); draw(); }); }
  $('drawBtn').onclick = () => pick('draw'); $('arrowBtn').onclick = () => pick('arrow'); $('boxBtn').onclick = () => pick('box'); $('circleBtn').onclick = () => pick('circle');
  const snap = () => ({ marks: JSON.parse(JSON.stringify(marks)), holds: { ...holds }, warp: warp && warp.map(k => ({ ...k })), smodel: smodel && JSON.parse(JSON.stringify(smodel)) });
  $('redo').onclick = () => restore(redoStack.pop(), undoStack);
  $('undo').onclick = () => restore(undoStack.pop(), redoStack);
  function restore(u, other) {
    if (!u) return; other.push(snap());
    const warpChanged = JSON.stringify(u.warp) !== JSON.stringify(warp) || JSON.stringify(u.smodel ?? null) !== JSON.stringify(smodel ?? null);
    marks = u.marks; holds = u.holds; warp = u.warp; smodel = u.smodel ?? null;
    if (warpChanged) { retimed = warped() && (retimed || mode === 'retime'); rebuild(); updateRetimeUi(); drawCurve(); changed('warp', 'retimed'); }
    changed('marks', 'holds'); draw(); poke();
  }
  // ---------- pen bar: colour, size, eraser, clear this frame's drawing
  const savePen = () => { try { localStorage.setItem('qg_pen', JSON.stringify(pen)); } catch {} };
  const showPen = () => {
    showRecent();
    for (const b of document.querySelectorAll('#penRow .sw')) b.classList.toggle('on', b.dataset.color.toLowerCase() === pen.color.toLowerCase());
    $('colorBtn').style.setProperty('--c', pen.color);
    $('sizeSl').style.setProperty('--v', 1 - (penPx() - 1.5) / 12.5); $('opSl').style.setProperty('--v', 1 - pen.alpha);
    $('smSl').style.setProperty('--v', 1 - (pen.smooth ?? SMOOTH_DEFAULT));
    // the reading inside each pill, as Quarry shows it
    $('sizeSl').querySelector('.val').textContent = Math.round(penPx() * 2) / 2;
    $('opSl').querySelector('.val').textContent = `${Math.round(pen.alpha * 100)}%`;
    $('smSl').querySelector('.val').textContent = `${Math.round((pen.smooth ?? SMOOTH_DEFAULT) * 100)}%`;
    $('eraseBtn').classList.toggle('on', tool === 'erase');
  };
  // Quarry's palette: a column per colour (light, bright, dark), plus the colours you drew with lately
  const PAL = [['#FFFFFF', '#EDECEF', '#B5B4B9'], ['#6F6E73', '#2B2A2E', '#1D1C1E'],
    ['#E59A93', '#E5484D', '#7C3836'], ['#EBB27F', '#F08C3A', '#83522B'], ['#E8D07E', '#F5D153', '#866F30'],
    ['#9DCDA4', '#4FBF7A', '#426449'], ['#9AB8E3', '#5A8FF0', '#3D527C'], ['#BBA8E3', '#A98BEF', '#5A4A7B'], ['#E09EBF', '#E35D9B', '#78405B']];
  const swatch = c => `<button class="sw" data-color="${c}" style="--c:${c}" aria-label="${c}"></button>`;
  $('pal').innerHTML = PAL.flat().map(swatch).join('');
  let recent = []; try { recent = JSON.parse(localStorage.getItem('qg_recent') || '[]'); } catch {}
  // near-identical colours (left by an earlier picker bug) count once
  const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  recent = recent.filter((c, i) => !recent.slice(0, i).some(d => rgb(c).reduce((n, v, k) => n + Math.abs(v - rgb(d)[k]), 0) < 24));
  function showRecent() { $('palRecent').innerHTML = recent.slice(0, 7).map(swatch).join(''); }
  const usedColor = c => { recent = [c, ...recent.filter(x => x.toLowerCase() !== c.toLowerCase())].slice(0, 7); try { localStorage.setItem('qg_recent', JSON.stringify(recent)); } catch {} showRecent(); };
  // + : the system colour picker, for any colour; the colour joins Recent
  // dragging in the picker sends every colour passed through: only the one settled on joins Recent
  $('palPick').oninput = () => { pen.color = $('palPick').value.toUpperCase(); if (tool === 'erase' || !tool) pick('draw'); savePen(); showPen(); poke(); };
  $('palPick').onchange = () => { $('palPick').oninput(); usedColor(pen.color); };
  // Stands out here: the colours that show best on this frame (worked out from a small copy of it)
  function showStand() {
    if ($('penRow').hidden) return; standAt = cur;
    const w = 48, h = Math.max(1, Math.round(48 * H / W)), c = document.createElement('canvas'); c.width = w; c.height = h;
    const cx = c.getContext('2d', { willReadFrequently: true }); cx.setTransform(w / W, 0, 0, h / H, 0, 0);
    try { exportCompose(cx, cur, false); $('palStand').innerHTML = standOut(cx.getImageData(0, 0, w, h).data).map(swatch).join(''); } catch { $('palStand').innerHTML = ''; }
    showPen();
  }
  // the eyedropper: tap it, then tap the picture
  let picking = false;
  const setPicking = v => { picking = v; $('palDrop').classList.toggle('on', v); $('player').classList.toggle('picking', v); };
  $('palDrop').onclick = e => { e.stopPropagation(); setPicking(!picking); if (picking) { $('penRow').hidden = true; status('Tap the picture to pick a colour', 0); setTimeout(() => status(''), 1600); } };
  function pickFrom(clientX, clientY) {
    const [x, y] = toVideo(clientX, clientY); setPicking(false);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const c = document.createElement('canvas'); c.width = 3; c.height = 3; const cx = c.getContext('2d', { willReadFrequently: true });
    cx.setTransform(1, 0, 0, 1, 1 - Math.round(x), 1 - Math.round(y)); exportCompose(cx, cur, false);
    const col = pickAt(cx.getImageData(0, 0, 3, 3).data, 3, 3, 1, 1); if (!col) return;
    pen.color = col; if (tool === 'erase' || !tool) pick('draw'); usedColor(col); savePen(); showPen(); poke();
    status(`Picked ${col}`, 0); setTimeout(() => status(''), 1200);
  }
  $('penRow').onclick = e => {
    const c = e.target.closest('.sw'), z = e.target.closest('.sz');
    if (c) { pen.color = c.dataset.color; if (tool === 'erase' || !tool) pick('draw'); if (!isPad()) $('penRow').hidden = true; }   // iPad: the colours stay in the panel
    if (z) { pen.size = +z.dataset.size; if (tool === 'erase' || !tool) pick('draw'); }
    if (c || z) { savePen(); showPen(); poke(); }
  };
  // size and opacity: drag the frosted sliders; a bubble shows the stroke while you do
  for (const [id, set, label] of [
    ['sizeSl', v => { pen.px = 1.5 + (1 - v) * 12.5; }, () => `Size ${Math.round((penPx() - 1.5) / 12.5 * 100)}%`],
    ['opSl', v => { pen.alpha = Math.max(.1, 1 - v); }, () => `Opacity ${Math.round(pen.alpha * 100)}%`],
    ['smSl', v => { pen.smooth = Math.round((1 - v) * 100) / 100; }, () => `Smoothing ${Math.round(pen.smooth * 100)}%`],
  ]) {
    const el = $(id); let on_ = false;
    const move = e => {
      // upright on iPhone (top = biggest); across the panel on iPad (right = biggest)
      const r = el.getBoundingClientRect(), across = r.width > r.height;
      const v = Math.max(0, Math.min(1, across ? 1 - (e.clientX - r.left - 13) / (r.width - 26) : (e.clientY - r.top - 13) / (r.height - 26)));
      set(v); showPen();
      const b = $('slBub'), pr = $('player').getBoundingClientRect(); b.hidden = false;
      b.style.top = (Math.max(8, Math.min(pr.height - 104, e.clientY - pr.top - 48))) + 'px';
      b.querySelector('span').textContent = label();
      const dot = b.querySelector('b'), dpx = Math.max(4, penPx() * 2.2);
      dot.style.width = dot.style.height = dpx + 'px'; dot.style.background = pen.color; dot.style.opacity = pen.alpha;
    };
    on(el, 'pointerdown', e => { el.setPointerCapture(e.pointerId); on_ = true; move(e); });
    on(el, 'pointermove', e => { if (on_) move(e); });
    for (const ev of ['pointerup', 'pointercancel']) on(el, ev, () => { if (!on_) return; on_ = false; $('slBub').hidden = true; if (tool === 'erase' || !tool) pick('draw'); savePen(); });
  }
  $('eraseBtn').onclick = () => { pick('erase'); showPen(); };
  $('clearBtn').onclick = () => {
    const s = drawingAt(marks, holds, cur); if (s === null) return;
    remember(); marks = marks.filter(m => !(isDrawn(m) && m.f === s)); delete holds[s];
    changed('marks', 'holds'); draw(); poke();
  };
  // Add note: on a frame that already has a note, this edits it instead (and so does ✎ in the notes list)
  let editing = null;
  function editNote(m) {
    stop(); if (tool) pick(null); hideIo(); editing = m || null;
    $('noteCap').textContent = `${m ? 'Edit note' : 'Note'} on frame ${pos + 1}`; $('noteIn').value = m ? m.text : '';
    openSheet('noteVeil'); $('noteIn').focus();
  }
  $('noteBtn').onclick = () => editNote(marks.find(m => m.type === 'note' && m.f === cur));
  $('noteNo').onclick = closeSheets;
  $('noteOk').onclick = () => {
    const t = $('noteIn').value.trim(), m = editing; editing = null; closeSheets();
    if (m) { if (t === m.text) return; remember(); if (t) m.text = t; else marks = marks.filter(x => x !== m); changed('marks'); draw(); }
    else if (t) { remember(); marks.push({ f: cur, type: 'note', text: t }); changed('marks'); draw(); }
  };
  function jumpTo(f) {
    stop(); if (retimed && shown && !shown.has(f)) setView(false);
    pos = firstPos[f] >= 0 ? firstPos[f] : posAtOrAfter(seq, f); inF = outF = null; draw(); changed('pos', 'inF', 'outF');
  }
  // ---------- this video's notes and drawings, under the scrub bar: tap one to go to its frame
  const kindName = { draw: 'stroke', arrow: 'arrow', box: 'box', circle: 'circle' };
  let listItems = [];
  // a frame's number as you see it: in the retimed view that's where it plays, the same number the notes bar shows
  const shownNo = f => (firstPos[f] >= 0 ? firstPos[f] : f) + 1;
  function renderList() {
    const notes = marks.filter(m => m.type === 'note'), starts = drawingStarts(marks);
    listItems = [
      ...notes.map(m => ({ f: m.f, note: m, text: m.text })),
      ...starts.map(st => {
        const ms = marks.filter(m => isDrawn(m) && m.f === st), kinds = [...new Set(ms.map(m => kindName[m.type]))];
        return { f: st, drawing: true, color: (ms[0] && ms[0].color) || '#FF3B5C',
          text: `Drawing · ${ms.length === 1 ? kinds[0] : `${ms.length} ${kinds.length === 1 ? kinds[0] + 's' : 'marks'}`}${holdOf(holds, st) > 1 ? ` · holds ${holdOf(holds, st)}` : ''}` };
      }),
    ].sort((a, b) => shownNo(a.f) - shownNo(b.f) || (a.drawing ? 1 : -1));
    const nNotes = notes.length, nDraw = starts.length;
    $('pSub').textContent = [`${seq.length} frames`, nNotes && `${nNotes} note${nNotes === 1 ? '' : 's'}`, nDraw && `${nDraw} drawing${nDraw === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
    $('pNotesCap').textContent = listItems.length ? `Notes · ${listItems.length}` : 'Notes';
    $('allNotesTxt').textContent = nNotes ? `All notes · ${nNotes}` : 'All notes'; $('allNotes').disabled = !listItems.length;
    const box = $('pList'); box.innerHTML = '';
    for (const it of listItems) {
      const d = document.createElement('div'); d.className = 'pli';
      d.innerHTML = '<span class="f"></span><span class="dot"></span><span class="x"></span>';
      d.querySelector('.f').textContent = shownNo(it.f); d.querySelector('.x').textContent = it.text;
      if (it.drawing) d.querySelector('.dot').style.background = it.color;
      d.onclick = () => jumpTo(it.f);
      if (it.note) {   // a note can be taken away from the list
        const del = document.createElement('button'); del.className = 'del'; del.setAttribute('aria-label', 'Remove note'); del.textContent = '×';
        del.onclick = ev => { ev.stopPropagation(); remember(); marks = marks.filter(m => m !== it.note); changed('marks'); draw(); };
        const ed = document.createElement('button'); ed.className = 'ed'; ed.setAttribute('aria-label', 'Edit note'); ed.textContent = '✎';
        ed.onclick = ev => { ev.stopPropagation(); jumpTo(it.f); editNote(it.note); };
        d.append(ed, del);
      }
      box.append(d);
    }
    let none = $('pNotes').querySelector('.none');
    if (!listItems.length && !none) { none = document.createElement('p'); none.className = 'none'; none.textContent = 'No notes yet. Tap Draw to mark up a frame or add a note.'; $('pNotes').append(none); }
    if (listItems.length && none) none.remove();
    markList();
  }
  function markList() {  // light up what's showing on this frame
    const here = visible(cur), rows = $('pList').children;
    listItems.forEach((it, i) => rows[i] && rows[i].classList.toggle('on', it.note ? here.includes(it.note) : here.some(m => isDrawn(m) && m.f === it.f)));
  }
  function renderNotes() {}   // (the ••• sheet is exports only now; the notes list lives in Note mode)

  // ---------- time warp: Retime swaps the rail to the curve's tools and the notes area to the curve
  function setView(r) {
    const src = seq[pos], sIn = inF == null ? null : seq[inF], sOut = outF == null ? null : seq[outF];
    retimed = r && warped(); rebuild();
    pos = posAtOrAfter(seq, src);
    inF = sIn == null ? null : posAtOrAfter(seq, sIn); outF = sOut == null ? null : posAtOrBefore(seq, sOut);
    if (inF != null && outF != null && outF < inF) inF = outF = null;
    updateRetimeUi(); draw(); drawCurve(); poke(); changed('retimed', 'pos', 'inF', 'outF');
  }
  function updateRetimeUi() {
    const w = warped(), vb = $('viewBtn'); vb.style.display = w ? '' : 'none';
    vb.classList.toggle('on', retimed);
    $('exportBoth').style.display = w ? '' : 'none';
    $('export').querySelector('.big').textContent = w ? 'Retimed video' : 'Notes video';
  }
  // the length chip: what the time warp did to the shot's length
  const secs = n => `${(n / fps).toFixed(1)} s`;
  function showLen() {
    const a = frames.length, b = warped() ? TW.frameMap(warp, a).length : a, d = b - a, el = $('wLen');
    el.textContent = d === 0 ? 'Same length' : `${Math.abs(d)} f ${d > 0 ? 'longer' : 'shorter'}`;
    el.className = 'wLen' + (d > 0 ? ' longer' : d < 0 ? ' shorter' : '');
    el.dataset.both = `Original ${a} f (${secs(a)}) · retimed ${b} f (${secs(b)})`;
  }
  $('wLen').onclick = () => { status($('wLen').dataset.both, 0); setTimeout(() => status(''), 2200); };
  let selKey = -1, wView = null;           // the selected key; the curve's view (null = the whole curve)
  function setWarpMode(open) {
    if (open) { setTray(false); setNoteMode(false); undoTo('warpUndoSlot'); mode = 'retime'; } else if (mode === 'retime') mode = null;
    $('wRows').hidden = !open; $('wTop').hidden = !open; $('wPanel').hidden = !open; $('wCap').hidden = !open; $('wInfo').hidden = !open; $('wLen').hidden = !open;
    $('secBtn').classList.toggle('on', open); $('dock').classList.toggle('rt', open);
    $('wTabs').hidden = !open; showTab(open);
    fitDock();
    if (open) {
      stop();
      if (!warp) warp = TW.identity(frames.length);
      if (!retimed) { retimed = true; rebuild(); updateRetimeUi(); draw(); }
      selKey = TW.keyAt(warp, pos); requestAnimationFrame(() => { sizeCurve(); drawCurve(); });
    }
    poke();
  }
  // Speed and Curve: the speed view first (the broad pass), the curve for the detail
  let speedTab = true; try { speedTab = localStorage.getItem('qg_rt_tab') !== 'curve'; } catch {}
  function showTab(open = mode === 'retime') {
    const sp = open && speedTab;
    $('sPanel').hidden = !sp; $('dock').classList.toggle('sv', sp);
    $('tabSpeed').classList.toggle('on', speedTab); $('tabCurve').classList.toggle('on', !speedTab);
    if (sp) sv.open(); else if (open) requestAnimationFrame(() => { sizeCurve(); drawCurve(); });
  }
  const pickTab = speed => { if (speedTab === speed) return; speedTab = speed; try { localStorage.setItem('qg_rt_tab', speed ? 'speed' : 'curve'); } catch {} showTab(); fitDock(); };
  $('tabSpeed').onclick = () => pickTab(true);
  $('tabCurve').onclick = () => pickTab(false);
  // Every change to the curve goes through here: undo, the timeline, the panel and the saved review.
  function setWarp(keys, { keepPos = true, sel } = {}) {
    if (!keys) return;
    remember();
    const at = pos; warp = keys; retimed = true; rebuild();
    pos = keepPos ? Math.min(at, seq.length - 1) : pos;
    if (inF != null) inF = Math.min(inF, seq.length - 1); if (outF != null) outF = Math.min(outF, seq.length - 1);
    selKey = sel ?? Math.min(selKey, warp.length - 1);
    updateRetimeUi(); draw(); drawCurve(); changed('warp', 'retimed', 'pos', 'inF', 'outF');
  }
  const TAN_NAMES = { linear: 'Linear', smooth: 'Smooth', flat: 'Flat', step: 'Stepped' };
  // The key the Retime tools act on: the one picked, or the one under a parked playhead. While playing, only a
  // picked key counts, so the tools don't light up and grey out as the playhead passes each key.
  const selIndex = () => selKey >= 0 && selKey < (warp || []).length ? selKey : (warp && !playing ? TW.keyAt(warp, pos) : -1);
  $('secBtn').onclick = () => setWarpMode(mode !== 'retime');
  // Warp: a tap switches the time warp on or off; holding it shows the other one until you let go
  { const vb = $('viewBtn'); let hold = null;
    on(vb, 'pointerdown', e => { if (e.button) return; const h = { peek: false }; hold = h; h.t = setTimeout(() => { if (hold !== h) return; h.peek = true; setView(!retimed); navigator.vibrate && navigator.vibrate(10); }, 280); });
    const end = () => { const h = hold; hold = null; if (!h) return; clearTimeout(h.t); h.done = true; if (h.peek) setView(!retimed); else setView(!retimed); vb.dataset.tapped = '1'; };
    on(vb, 'pointerup', end); on(vb, 'pointercancel', () => { const h = hold; hold = null; if (h) { clearTimeout(h.t); if (h.peek) setView(!retimed); } });
    on(vb, 'pointerleave', () => { const h = hold; if (h && h.peek) { hold = null; setView(!retimed); } });
    on(vb, 'contextmenu', e => e.preventDefault());
    vb.onclick = e => { if (e.detail === 0) setView(!retimed); };   // the keyboard
  }
  $('wKey').onclick = () => { const k = TW.setKey(warp, pos); setWarp(k, { sel: TW.keyAt(k, pos) }); };
  $('wLeft').onclick = () => { const k = TW.nudgeAfter(warp, pos, -1); if (k) setWarp(k); else status('Nothing after the playhead can move sooner', 0), setTimeout(() => status(''), 1600); };
  $('wRight').onclick = () => { const k = TW.nudgeAfter(warp, pos, 1); if (k) setWarp(k); else status('No keys after the playhead', 0), setTimeout(() => status(''), 1600); };
  const nudgeSel = d => { const i = selIndex(); if (i < 0) { status('Select a key (or set one) first', 0); setTimeout(() => status(''), 1600); return; } setWarp(TW.nudgeKey(warp, i, d, frames.length), { sel: i }); };
  $('wUp').onclick = () => nudgeSel(1);
  $('wDown').onclick = () => nudgeSel(-1);
  $('wTan').onclick = () => {
    const i = selIndex(); if (i < 0) return;
    const t = TW.TANS[(TW.TANS.indexOf(warp[i].t) + 1) % TW.TANS.length];
    setWarp(TW.setTangent(warp, i, t), { sel: i });
  };
  $('wDel').onclick = () => { const i = selIndex(); const k = i >= 0 && TW.deleteKey(warp, i); if (k) setWarp(k, { sel: -1 }); };
  // Reset this span: the span around the playhead plays at real time, later keys slide to keep their shape
  $('secSpan').onclick = () => { closeSheets(); const k = TW.resetSpan(warp, pos); if (k) setWarp(k, { sel: -1 }); else status('This span already plays at real time', 0), setTimeout(() => status(''), 1600); };
  // Reset the curve: every key stays on its video frame, all at real time, plain linear
  $('secReset').onclick = () => { closeSheets(); setWarp(TW.resetAll(warp), { sel: -1 }); };
  $('secClearAll').onclick = () => { closeSheets(); inF = outF = null; setWarp(TW.identity(frames.length), { sel: -1 }); smodel = null; sv.reset(); changed('warp'); drawCurve(); };
  $('wFrame').onclick = () => { wView = wView ? null : TW.frameView(warp, pos); drawCurve(); };

  // the curve: played frames across, video frames up; the faint diagonal is the original timing
  const wc = $('wCurve'), wx = wc.getContext('2d');
  function sizeCurve() { const r = wc.getBoundingClientRect(), d = devicePixelRatio || 1; wc.width = Math.max(1, r.width * d); wc.height = Math.max(1, r.height * d); }
  function curveView() {
    if (wView) return wView;
    const last = warp[warp.length - 1].x, n = frames.length;
    return { x0: -last * 0.03, x1: last * 1.03, y0: -n * 0.04, y1: (n - 1) * 1.04 };
  }
  const CX = (v, x) => (x - v.x0) / (v.x1 - v.x0) * wc.width, CY = (v, y) => wc.height - (y - v.y0) / (v.y1 - v.y0) * wc.height;
  function drawCurve() {
    if (mode === 'retime' && speedTab) { sv.render(); return; }
    if ($('wPanel').hidden || !warp) return;
    const d = devicePixelRatio || 1, w = wc.width, h = wc.height, v = curveView(), f = TW.sampler(warp);
    wc.dataset.view = [v.x0, v.x1, v.y0, v.y1].map(n => Math.round(n * 10) / 10).join(',');   // for tests
    wx.clearRect(0, 0, w, h);
    // grid every 10 or 50 frames
    const stepX = (v.x1 - v.x0) > 150 ? 50 : (v.x1 - v.x0) > 30 ? 10 : 5;
    wx.strokeStyle = 'rgba(255,255,255,.05)'; wx.lineWidth = d;
    for (let x = Math.ceil(v.x0 / stepX) * stepX; x < v.x1; x += stepX) { wx.beginPath(); wx.moveTo(CX(v, x), 0); wx.lineTo(CX(v, x), h); wx.stroke(); }
    for (let y = Math.ceil(v.y0 / stepX) * stepX; y < v.y1; y += stepX) { wx.beginPath(); wx.moveTo(0, CY(v, y)); wx.lineTo(w, CY(v, y)); wx.stroke(); }
    wx.strokeStyle = 'rgba(255,255,255,.14)'; wx.setLineDash([4 * d, 4 * d]);
    wx.beginPath(); wx.moveTo(CX(v, 0), CY(v, 0)); wx.lineTo(CX(v, frames.length - 1), CY(v, frames.length - 1)); wx.stroke(); wx.setLineDash([]);
    // In-Out range
    if (inF != null || outF != null) { wx.fillStyle = 'rgba(74,117,144,.18)'; wx.fillRect(CX(v, lo()), 0, CX(v, hi()) - CX(v, lo()), h); }
    // the curve
    const last = warp[warp.length - 1].x;
    wx.strokeStyle = '#7FB2FF'; wx.lineWidth = 2.5 * d; wx.beginPath();
    const steps = Math.min(800, Math.max(60, Math.round(w / d)));
    for (let i = 0; i <= steps; i++) {
      const x = Math.max(0, v.x0) + (Math.min(last, v.x1) - Math.max(0, v.x0)) * i / steps, px = CX(v, x), py = CY(v, f(x));
      i ? wx.lineTo(px, py) : wx.moveTo(px, py);
    }
    wx.stroke();
    // playhead
    wx.strokeStyle = '#7FD4B0'; wx.lineWidth = 2 * d; wx.beginPath(); wx.moveTo(CX(v, pos), 0); wx.lineTo(CX(v, pos), h); wx.stroke();
    // keys: stepped as squares, flat as bars, smooth and linear as dots (linear hollow)
    warp.forEach((k, i) => {
      const px = CX(v, k.x), py = CY(v, k.y), on = i === selIndex(), r = (on ? 7 : 5) * d;
      wx.fillStyle = on ? '#FF4D67' : '#EEF0F3'; wx.strokeStyle = wx.fillStyle; wx.lineWidth = 2 * d;
      if (k.t === 'step') wx.fillRect(px - r, py - r, r * 2, r * 2);
      else if (k.t === 'flat') { wx.fillRect(px - r * 1.4, py - r * 0.5, r * 2.8, r); }
      else { wx.beginPath(); wx.arc(px, py, r, 0, Math.PI * 2); k.t === 'linear' ? (wx.fillStyle = '#1D2024', wx.fill(), wx.stroke()) : wx.fill(); }
    });
    showLen();
    const i = selIndex();
    $('wInfo').textContent = i >= 0 ? `Key ${i + 1} · played ${warp[i].x + 1} → video ${Math.round(warp[i].y) + 1}` : `Frame ${pos + 1} shows ${seq[pos] + 1}`;
    $('wTan').lastElementChild.textContent = i >= 0 ? TAN_NAMES[warp[i].t] : 'Tangent';
    $('wTan').disabled = $('wDel').disabled = $('wUp').disabled = $('wDown').disabled = i < 0;
    $('wDel').disabled = i <= 0 || i >= warp.length - 1;
    $('wFrame').textContent = wView ? 'All' : 'Frame';
  }
  // tap a key to select it (and go to it); drag it to move it; tap anywhere else to move the playhead
  let wDrag = null;
  const wPoint = e => { const r = wc.getBoundingClientRect(), d = devicePixelRatio || 1, v = curveView();
    const px = (e.clientX - r.left) * d, py = (e.clientY - r.top) * d;
    return { px, py, x: v.x0 + px / wc.width * (v.x1 - v.x0), y: v.y0 + (wc.height - py) / wc.height * (v.y1 - v.y0), v }; };
  // two fingers on the curve: pinch to zoom in or out, and move them to slide around the zoomed curve
  const wTouch = new Map(); let wPinch = null;
  const wMid = () => { const [a, b] = [...wTouch.values()]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1]) }; };
  function startPinch() {
    const r = wc.getBoundingClientRect(), v = curveView(), m = wMid();
    const fx = (m.x - r.left) / r.width, fy = (m.y - r.top) / r.height;
    wPinch = { v, d: Math.max(20, m.d), mx: v.x0 + fx * (v.x1 - v.x0), my: v.y1 - fy * (v.y1 - v.y0) };
  }
  function movePinch() {
    const r = wc.getBoundingClientRect(), m = wMid(), v = wPinch.v, last = warp[warp.length - 1].x, n = frames.length;
    const s = Math.max(0.05, Math.min(4, wPinch.d / Math.max(20, m.d)));
    const W = Math.max(3, Math.min((last + 1) * 3, (v.x1 - v.x0) * s)), H = Math.max(3, Math.min(n * 3, (v.y1 - v.y0) * s));
    const fx = (m.x - r.left) / r.width, fy = (m.y - r.top) / r.height;
    const x0 = wPinch.mx - fx * W, y1 = wPinch.my + fy * H;
    wView = { x0, x1: x0 + W, y0: y1 - H, y1 };
    drawCurve();
  }
  on(wc, 'pointerdown', e => {
    wTouch.set(e.pointerId, [e.clientX, e.clientY]);
    if (wTouch.size === 2) { try { wc.setPointerCapture(e.pointerId); } catch {} if (wDrag && wDrag.moved && !wDrag.scrub) changed('warp', 'retimed', 'pos'); wDrag = null; startPinch(); return; }
    if (wTouch.size > 2) return;
    if (!warp) return; const p = wPoint(e), d = devicePixelRatio || 1;
    let best = -1, bd = 24 * d;
    warp.forEach((k, i) => { const dd = Math.hypot(CX(p.v, k.x) - p.px, CY(p.v, k.y) - p.py); if (dd < bd) { bd = dd; best = i; } });
    try { wc.setPointerCapture(e.pointerId); } catch {}
    if (best >= 0) { selKey = best; wDrag = { i: best, moved: false, x0: e.clientX, y0: e.clientY }; pos = Math.min(seq.length - 1, warp[best].x); draw(); drawCurve(); changed('pos'); }
    // anywhere else: a tap steps a frame towards that side of the playhead; a drag scrubs
    else {
      wDrag = { scrub: true, moved: false, x0: e.clientX, y0: e.clientY, side: p.x < pos ? -1 : 1 };
      // hold: Set In / Set Out at that frame (on iPhone the ruler is hidden in Retime, so the curve does it)
      const d0 = wDrag, x = e.clientX, at = Math.max(0, Math.min(seq.length - 1, Math.round(p.x)));
      d0.hold = setTimeout(() => { if (wDrag !== d0 || d0.moved) return; d0.held = true; stop(); pos = at; draw(); drawCurve(); changed('pos'); navigator.vibrate && navigator.vibrate(12); showIo(x, wc.getBoundingClientRect().top); }, 450);
    }
  });
  on(wc, 'pointermove', e => {
    if (wTouch.has(e.pointerId)) wTouch.set(e.pointerId, [e.clientX, e.clientY]);
    if (wPinch) { if (wTouch.size >= 2) movePinch(); return; }
    if (!wDrag) return; const p = wPoint(e);
    if (wDrag.scrub) {
      if (!wDrag.moved && Math.hypot(e.clientX - wDrag.x0, e.clientY - wDrag.y0) < 8) return;
      wDrag.moved = true; selKey = -1; pos = Math.max(0, Math.min(seq.length - 1, Math.round(p.x))); draw(); drawCurve(); return;
    }
    if (!wDrag.moved && Math.hypot(e.clientX - wDrag.x0, e.clientY - wDrag.y0) < 6) return;
    if (!wDrag.moved) { remember(); wDrag.moved = true; }
    warp = TW.moveKey(warp, wDrag.i, p.x, p.y, frames.length); retimed = true; rebuild();
    pos = Math.min(warp[wDrag.i].x, seq.length - 1); updateRetimeUi(); draw(); drawCurve();
  });
  const wEnd = () => {
    if (wDrag && wDrag.scrub) { clearTimeout(wDrag.hold); if (wDrag.held) { wDrag = null; return; } if (!wDrag.moved) { stop(); stepBy(wDrag.side); draw(); } changed('pos'); }
    else if (wDrag && wDrag.moved) changed('warp', 'retimed', 'pos');
    wDrag = null;
  };
  const wLift = e => { wTouch.delete(e.pointerId); if (wPinch) { if (wTouch.size < 2) wPinch = null; return true; } return false; };
  on(wc, 'pointerup', e => { if (!wLift(e)) wEnd(); });
  on(wc, 'pointercancel', e => { if (wLift(e)) return; if (wDrag && wDrag.moved) wEnd(); wDrag = null; });

  // the Speed tab (speedview.js): it hands back a speed model and the warp keys that play it
  const sv = makeSpeedView({
    frames, W, H, loaded: media.done, n: () => frames.length, warp: () => warp, pos: () => pos, retimed: () => retimed, playing: () => playing,
    model: () => smodel,
    setPos(p) { stop(); pos = Math.max(0, Math.min(seq.length - 1, p)); draw(); sv.render(); changed('pos'); },
    apply(md, keys, { undo = false, save = true } = {}) {
      if (undo) remember();
      smodel = md; warp = keys; retimed = true; rebuild();
      if (inF != null) inF = Math.min(inF, seq.length - 1); if (outF != null) outF = Math.min(outF, seq.length - 1);
      updateRetimeUi(); draw(); sv.render();
      if (save) changed('warp', 'retimed', 'pos', 'inF', 'outF');
    },
  });

  // Shape: Hold, Cut or a speed over In-Out (played frames), as keys on the curve
  let range = null;
  function openRetime() {
    stop();
    const ok = inF !== null && outF !== null;
    $('secBody').style.display = ok ? '' : 'none'; $('secMsg').style.display = ok ? 'none' : '';
    $('secCap').textContent = ok ? `Played frames ${lo() + 1}–${hi() + 1}` : 'Shape';
    $('secRates').innerHTML = PRESETS.map(x => `<div class="opt" data-r="${x}">${fmt(x)}</div>`).join('');
    $('secHold').classList.remove('on'); $('secCut').classList.remove('on');
    $('secCustomBox').style.display = 'none'; $('secCustom').textContent = 'Custom speed…';
    range = ok ? [lo(), hi()] : null;
    openSheet('secVeil');
  }
  function applySec(type, r) {
    if (!range) return; const [a, b] = range;
    const base = warp || TW.identity(frames.length);
    const keys = type === 'hold' ? TW.holdRange(base, a, b) : type === 'cut' ? TW.cutRange(base, a, b) : TW.speedRange(base, a, b, r);
    closeSheets(); inF = outF = null;
    setWarp(keys, { sel: -1 });
    if (type !== 'cut') { const m = type === 'hold' ? b - a + 1 : Math.max(1, Math.round((b - a + 1) / r)); inF = a; outF = Math.min(seq.length - 1, a + m - 1); pos = a; }
    else pos = Math.min(a, seq.length - 1);
    draw(); drawCurve(); changed('inF', 'outF', 'pos');
  }
  $('wShape').onclick = openRetime;
  $('secRates').onclick = e => { const r = e.target.dataset.r; if (r) applySec('speed', +r); };
  $('secHold').onclick = () => applySec('hold');
  $('secCut').onclick = () => applySec('cut');
  $('secClear').onclick = () => applySec('speed', 1);
  $('secCustom').onclick = () => { $('secCustomBox').style.display = 'block'; $('secCustomIn').value = ''; $('secCustomIn').focus(); };
  $('secCustomOk').onclick = () => { const r = parseFloat($('secCustomIn').value); if (r > 0) applySec('speed', Math.max(0.01, Math.min(8, r))); };

  // ---------- full screen, where the browser allows it (not iPhone Safari; the home-screen app is full screen anyway)
  const fsEl = document.documentElement;
  $('fsBtn').style.display = (fsEl.requestFullscreen || fsEl.webkitRequestFullscreen) && !matchMedia('(display-mode: standalone)').matches ? '' : 'none';
  $('fsBtn').onclick = async () => {
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else await (fsEl.requestFullscreen || fsEl.webkitRequestFullscreen).call(fsEl);
    } catch { $('fsBtn').style.display = 'none'; }
    poke();
  };

  // ---------- export
  // exports carry the tracing paper (as Quarry's do) but not the onion skin
  const exportCompose = (...a) => { quietAids = true; try { compose(...a); } finally { quietAids = false; } };
  const exportCtx = () => ({ frames, fps, W, H, marks, warpSeq: warped() ? TW.frameMap(warp, frames.length) : null, name, compose: exportCompose, bar: noteBar, barH, frameTag, closeSheets, stop, loading: () => media.loading, left: () => ac.signal.aborted });

  // ---------- drawing aids, in More
  function showAids() {
    $('onionBtn').classList.toggle('on', onion.on); $('paperBtn').classList.toggle('on', trace > 0);
    $('onionBefore').querySelector('.n').textContent = onion.before; $('onionAfter').querySelector('.n').textContent = onion.after;
    for (const b of document.querySelectorAll('#paperAmt .chip')) b.classList.toggle('on', +b.dataset.t === (trace || lastTrace));
  }
  const saveOnion = () => { try { localStorage.setItem('qg_onion', JSON.stringify(onion)); } catch {} };
  $('onionBtn').onclick = () => { onion.on = !onion.on; saveOnion(); showAids(); draw(); };
  for (const [id, k] of [['onionBefore', 'before'], ['onionAfter', 'after']]) $(id).onclick = e => {
    const d = +e.target.dataset.d; if (!d) return;
    onion[k] = Math.max(k === 'before' ? 1 : 0, Math.min(5, onion[k] + d)); onion.on = true; saveOnion(); showAids(); draw();
  };
  const setTrace = t => { trace = t; if (t > 0) lastTrace = t; showAids(); draw(); changed('trace'); };
  $('paperBtn').onclick = () => setTrace(trace > 0 ? 0 : lastTrace);
  $('paperAmt').onclick = e => { const t = +e.target.dataset.t; if (t) setTrace(t); };
  $('export').onclick = () => exportVideo(warped() ? 'retimed' : 'notes', exportCtx());
  $('exportBoth').onclick = () => exportVideo('both', exportCtx());
  $('exportFrames').onclick = () => exportFrames(exportCtx());

  // ---------- start
  $('player').classList.add('open'); $('pName').textContent = name;
  for (const k of ['draw', 'arrow', 'box', 'circle']) $(k + 'Btn').classList.remove('on');
  setTray(false); setWarpMode(false); wView = null;
  $('log2').textContent = '';
  rebuild(); setRate(rate); updateRetimeUi(); sizeAll(); closeSheets(); renderList(); draw(); poke();
  let drawT = 0;
  media.onFrame = () => { const now = performance.now(); if (!playing && now - drawT > 120) { drawT = now; draw(); } };
  media.done.then(() => { if (!ac.signal.aborted) { log(`${name}: ${media.count} frames, loaded in`); draw(); } });

  return {
    close() { stop(); ac.abort(); media.cancel(); $('player').classList.remove('open'); closeSheets(); },
  };
}

