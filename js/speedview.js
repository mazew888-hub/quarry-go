// Retime's Speed tab: desktop Quarry's speed view on the phone (approved 16 Dec 2026).
// Follow, Push, Detail and Overall shape a speed curve read from the shot's motion; the graph shows it across
// played frames, with the Key pill floating over the playhead, pinch to zoom (shape kept) and two fingers to slide.
// The player owns the time warp, undo and saving; this draws the panel and hands back speed models (speed.js).
import * as SP from './speed.js';
import * as TW from './warp.js';

const $ = id => document.getElementById(id);
const KEYMODE = '#3EE0B6';   // a key picked to move (double tap): its own highlight
const OR = '#FF9A4A', BL = '#7FA8FF', BROWN = '#6a4630', BLUE = '#344a70', GREY = '#5b5d63';
const OFF = 36, GL = 42, GR = 6, MOTH = 18;   // room for the Key pill; the axis labels' gutter; the Motion strip

export function makeSpeedView(ctx) {
  // ctx: { frames, W, H, n(), warp(), pos(), setPos(p), retimed(), playing(), model(), loaded,
  //        apply(model, keys, { undo, save }) }
  const cvs = $('sCurve'), g = cvs.getContext('2d');
  let selMode = 'ease', lastTap = { f: null, t: 0 };   // one tap: the key's tangent handles; two: move the key itself
  let motion = null, reading = false, selF = null, view = { z: 1, tx: 0, ty: 0 }, frozenR = null;
  let drag = null, pinch = null; const touches = new Map();

  // ---------- the motion read: a small grey copy of each frame, compared with the one before
  function readMotion() {
    if (motion || reading) return;
    reading = true;
    Promise.resolve(ctx.loaded).then(() => new Promise(done => {
      const fr = ctx.frames, n = fr.length, w = 24, h = Math.max(6, Math.round(24 * ctx.H / ctx.W));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const cc = c.getContext('2d', { willReadFrequently: true }), grays = [];
      let i = 0;
      const chunk = () => {
        const end = Math.min(n, i + 24);
        for (; i < end; i++) {
          const pic = fr[i] || fr[i - 1];
          if (!pic) { grays.push(grays[grays.length - 1] || new Uint8Array(w * h)); continue; }
          cc.drawImage(pic, 0, 0, w, h);
          const d = cc.getImageData(0, 0, w, h).data, gr = new Uint8Array(w * h);
          for (let j = 0, k = 0; k < gr.length; j += 4, k++) gr[k] = (d[j] * 3 + d[j + 1] * 6 + d[j + 2]) / 10;
          grays.push(gr);
        }
        if (i < n) setTimeout(chunk, 0); else done(SP.motionFromGray(grays));
      };
      chunk();
    })).then(m => { motion = m; reading = false; cvs.dataset.motion = '1'; render(); });
  }

  const model = () => ctx.model() || SP.blank();
  const n = () => ctx.n();
  let kc = {};
  const keys = () => { const m = ctx.model(); if (kc.m === m && kc.mo === motion) return kc.k; kc = { m, mo: motion, k: motion ? SP.keysOf(model(), motion) : [] }; return kc.k; };
  const fresh = () => SP.isFresh(model());
  const defDetail = () => motion ? SP.defaultDetail(motion) : 3;
  function apply(md, opts = {}) {
    if (!motion) return;
    const ks = SP.keysOf(md, motion), w = SP.toWarp(ks, n(), SP.overallOf(md));
    ctx.apply(md, w.keys, opts);
  }
  const firstMove = md => md.moved ? md : { ...md, moved: true, detail: md.detail ?? defDetail() };

  // ---------- the four controls
  const FIELDS = {
    sfFollow: { get: m => m.follow, lo: () => -20, hi: () => 20, set: (m, k) => firstMove({ ...m, follow: k }),
      t: k => k / 20, fromT: t => Math.round(t * 20), fmt: k => k ? `${k > 0 ? '+' : '−'}${Math.abs(k) * 5}%` : '' },
    sfPush: { nudge: true, get: m => m.push, lo: () => -20, hi: () => 20, set: (m, k) => ({ ...m, push: k }),
      t: k => k / 20, fromT: t => Math.round(t * 20), fmt: k => k ? `${k > 0 ? '+' : '−'}${Math.abs(k) * 5}%` : '' },
    sfDetail: { grey: true, get: m => m.detail ?? defDetail(), lo: () => motion ? SP.detailRange(motion).min : 1, hi: () => motion ? SP.detailRange(motion).max : 1,
      set: (m, k) => ({ ...m, detail: k }),
      t(k) { const d = defDetail(), lo = this.lo(), hi = this.hi(); return k === d ? 0 : k > d ? (k - d) / Math.max(1, hi - d) : -(d - k) / Math.max(1, d - lo); },
      fromT(t) { const d = defDetail(), lo = this.lo(), hi = this.hi(); return Math.round(t >= 0 ? d + t * (hi - d) : d + t * (d - lo)); },
      fmt: k => String(k) },
    sfOverall: { always: true, get: m => m.overall, lo: () => -14, hi: () => 14, set: (m, k) => ({ ...m, overall: k }),
      t: k => k / 14, fromT: t => Math.round(t * 14), fmt: k => `${(SP.OVERALL_STEP ** k).toFixed(2)}x` },
  };
  for (const [id, F] of Object.entries(FIELDS)) {
    const el = $(id), body = el.querySelector('.body');
    // the track: the part of the control right of its name (the colour and the handle never go under the name)
    const trk = document.createElement('span'); trk.className = 'trk';
    for (const c of ['.tick', '.fill', '.hd', '.cv']) trk.appendChild(el.querySelector(c));
    body.insertBefore(trk, body.firstChild);
    const setK = (k, opts) => { const md = model(); k = SP.stepField(k, 0, F.lo(), F.hi()); if (k === F.get(md)) return false; apply(F.set(md, k), opts); return true; };
    const tap = d => F.nudge ? apply(SP.bakePush({ ...model(), push: d }), { undo: true, save: true }) : setK(F.get(model()) + d, { undo: true, save: true });
    el.querySelector('.pm.l').onclick = () => tap(-1);
    el.querySelector('.pm.r').onclick = () => tap(1);
    let d = null;
    const kAt = e => { const r = trk.getBoundingClientRect(); return F.fromT(Math.max(-1, Math.min(1, (e.clientX - r.left - r.width / 2) / (r.width / 2)))); };
    body.addEventListener('pointerdown', e => { if (!motion) return; try { body.setPointerCapture(e.pointerId); } catch {} d = { x: e.clientX, moved: false, first: true }; });
    body.addEventListener('pointermove', e => {
      if (!d) return; if (!d.moved && Math.abs(e.clientX - d.x) < 4) return;
      d.moved = true; const changed = setK(kAt(e), { undo: d.first, save: false }); if (changed) d.first = false;
    });
    const up = () => {
      if (d && d.moved && !d.first) { if (F.nudge) apply(SP.bakePush(model()), { undo: false, save: true }); else ctx.apply(model(), ctx.warp(), { undo: false, save: true }); }
      else if (d && F.nudge && model().push) apply(SP.bakePush(model()), { undo: false, save: true });
      d = null;
    };
    body.addEventListener('pointerup', up); body.addEventListener('pointercancel', up);
  }
  function showField(id, k, opts = {}) {
    const F = FIELDS[id], el = $(id), nm = el.querySelector('.name');
    if (nm.offsetWidth) el.querySelector('.body').style.setProperty('--nl', nm.offsetWidth + 'px');
    const t = F.t(k), fill = el.querySelector('.fill'), hd = el.querySelector('.hd'), val = el.querySelector('.val');
    const col = F.grey ? GREY : t > 0 ? BROWN : BLUE;
    fill.style.left = `${t >= 0 ? 50 : 50 + t * 50}%`; fill.style.width = `${Math.abs(t) * 50}%`; fill.style.background = col;
    hd.style.left = `calc(${50 + t * 50}% - ${t >= 0 ? (t > 0.98 ? 2 : 0) : 0}px)`;
    val.textContent = opts.hide ? '' : (k || F.always || F.grey) ? F.fmt(k) : '';
    val.style.color = F.grey || !k ? '#fff' : t > 0 ? OR : BL;
  }

  // ---------- readouts
  function showReadouts() {
    const a = n(), w = ctx.warp(), warped = w && !TW.isIdentity(w, a), b = warped ? TW.frameMap(w, a).length : a, el = $('svLen');
    el.classList.toggle('orig', warped && !ctx.retimed());
    if (warped && !ctx.retimed()) el.innerHTML = `${a} frames <i>· original</i>`;
    else if (b === a) el.textContent = `${a} frames`;
    else el.innerHTML = `${b > a ? '+' : '−'}${Math.abs(b - a)} frames <i>· ${a} → ${b}</i>`;
    const k = selected(), kr = $('sKey');
    if (k) { const v = k.v * SP.overallOf(model()); kr.innerHTML = `<i class="${v < 1 ? 'slow' : ''}"></i>Key ${Math.round(xOfF(k.f)) + 1} <span>${v.toFixed(v < 10 ? 1 : 0)}x</span>`; }
    else kr.textContent = '';
  }
  function showPanel() {
    const md = model(), fr = fresh(), ready = !!motion;
    $('sfFollow').classList.toggle('fresh', fr && ready);
    $('sfFollow').classList.toggle('waiting', !ready);
    for (const id of ['sfPush', 'sfDetail']) $(id).classList.toggle('waiting', fr || !ready);
    $('sfOverall').classList.toggle('waiting', !ready);
    $('sCue').hidden = !(fr || !ready);
    $('sCueTxt').textContent = ready ? 'Drag right to rough in the timing' : 'Reading the motion in the shot…';
    showField('sfFollow', md.follow);
    showField('sfPush', md.push);
    showField('sfDetail', fr ? defDetail() : (md.detail ?? defDetail()), { hide: fr });
    showField('sfOverall', md.overall);
    showReadouts();
  }

  // ---------- the graph's frame: played frames across, speed up and down from 1x (½x and 2x the same distance)
  let geo = null;
  function layout() {
    const r = cvs.getBoundingClientRect(), d = devicePixelRatio || 1;
    if (cvs.width !== Math.round(r.width * d) || cvs.height !== Math.round(r.height * d)) { cvs.width = Math.max(1, Math.round(r.width * d)); cvs.height = Math.max(1, Math.round(r.height * d)); }
    const Wc = r.width, Hc = r.height, plotH = Math.max(60, Hc - OFF - MOTH - 24);
    const w = ctx.warp(), L = w ? Math.max(2, Math.round(w[w.length - 1].x) + 1) : n();
    geo = { Wc, Hc, d, plotH, mid: OFF + plotH * 0.552, half: plotH * 0.343, motY: OFF + plotH, L };
    return geo;
  }
  const S = () => TW.sampler(ctx.warp() || TW.identity(n()));
  const rateFn = () => { const f = S(), L = geo.L; return x => { const a = Math.max(0, x - 0.5), b = Math.min(L - 1, x + 0.5); return b > a ? (f(b) - f(a)) / (b - a) : 1; }; };
  function xOfF(f) {   // the played frame where video frame f lands
    const s = S(); let lo = 0, hi = geo ? geo.L - 1 : n() - 1;
    for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (s(m) < f) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  const bx = x => GL + x / Math.max(1, geo.L - 1) * (geo.Wc - GL - GR);
  const xOfBx = b => (b - GL) / (geo.Wc - GL - GR) * Math.max(1, geo.L - 1);
  const sx = x => bx(x) * view.z + view.tx;
  const by = (v, R) => geo.mid - Math.log2(Math.max(1e-3, v)) * geo.half / R;
  const sy = (v, R) => by(v, R) * view.z + view.ty;
  function fitR(rate) {
    let m = 0; for (let x = 0; x < geo.L; x += Math.max(0.5, geo.L / 300)) m = Math.max(m, Math.abs(Math.log2(Math.max(1e-3, rate(x)))));
    for (const k of keys()) m = Math.max(m, Math.abs(Math.log2(k.v * SP.overallOf(model()))));
    return Math.max(1, m * 1.08);
  }
  function clampView() {
    if (view.z <= 1.001) { view = { z: 1, tx: 0, ty: 0 }; return; }
    const z = view.z, x1 = geo.Wc - GR, y1 = geo.motY - 2;
    view.tx = Math.min(GL - GL * z, Math.max(x1 - x1 * z, view.tx));
    view.ty = Math.min(OFF - OFF * z, Math.max(y1 - y1 * z, view.ty));
  }
  function selected() { return selF == null ? null : keys().find(k => k.f === selF) || null; }
  // the picked key's tangent handles: where its ease ends on each side (played frames)
  function handles(k) {
    const ks = keys(), i = ks.findIndex(x => x.f === k.f); if (i < 0) return null;
    return { L: xOfF(k.f - SP.easeOf(ks, n(), i, 'L')), R: xOfF(k.f + SP.easeOf(ks, n(), i, 'R')) };
  }

  // ---------- draw
  function render() {
    if ($('sPanel').hidden) return;
    showPanel(); layout(); clampView();
    const { Wc, Hc, d, mid, motY } = geo, w = ctx.warp() || TW.identity(n()), rate = rateFn(), off = !ctx.retimed() && !TW.isIdentity(w, n());
    const R = frozenR ?? fitR(rate);
    g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, Wc, Hc);
    cvs.dataset.r = R.toFixed(2); cvs.dataset.zoom = view.z.toFixed(2);
    // the plot, clipped to its own area
    g.save(); g.beginPath(); g.rect(GL - 2, 0, Wc - GL + 2, motY - 2); g.clip();
    if (off) g.globalAlpha = 0.28;
    g.strokeStyle = 'rgba(255,255,255,.06)'; g.lineWidth = 1;
    for (const v of [2, 0.5]) { g.beginPath(); g.moveTo(0, sy(v, R)); g.lineTo(Wc, sy(v, R)); g.stroke(); }
    g.strokeStyle = 'rgba(255,255,255,.3)'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, sy(1, R)); g.lineTo(Wc, sy(1, R)); g.stroke(); g.setLineDash([]);
    // the curve, and the areas between it and 1x: brown where it plays faster, blue where slower
    const step = Math.max(0.25, geo.L / (Wc * view.z)), pts = [];
    for (let x = 0; x <= geo.L - 1 + 1e-9; x += step) pts.push([sx(x), sy(rate(x), R)]);
    const path = () => { g.beginPath(); pts.forEach(([a, b], i) => i ? g.lineTo(a, b) : g.moveTo(a, b)); };
    const y1 = sy(1, R);
    for (const [col, top] of [[BROWN, true], [BLUE, false]]) {
      g.save(); g.beginPath(); top ? g.rect(0, -1e4, Wc, y1 + 1e4) : g.rect(0, y1, Wc, 1e4); g.clip();
      path(); g.lineTo(pts[pts.length - 1][0], y1); g.lineTo(pts[0][0], y1); g.closePath(); g.fillStyle = col; g.fill(); g.restore();
    }
    // a fresh shot: a dotted ghost of what Follow will lay down
    if (fresh() && motion) {
      const md = { ...SP.blank(), follow: SP.PREVIEW_FOLLOW, detail: defDetail(), moved: true }, pk = SP.keysOf(md, motion), sp = SP.speedFn(pk, n(), SP.overallOf(model()));
      g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1.6; g.setLineDash([2, 4]); g.lineCap = 'round'; g.beginPath();
      for (let f = 0; f <= n() - 1; f += 0.5) { const x = sx(xOfF(f)), y = sy(sp(f), R); f ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke(); g.setLineDash([]);
      for (const k of pk) { g.beginPath(); g.arc(sx(xOfF(k.f)), sy(sp(k.f), R), 3.5, 0, 7); g.fillStyle = '#26282e'; g.fill(); g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1.3; g.stroke(); }
    }
    path(); g.strokeStyle = '#fff'; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
    // keys: orange above 1x, blue below; set by Follow hollow, set by hand filled; the picked one ringed
    const sel = selected();
    for (const k of keys()) {
      const x = xOfF(k.f), px = sx(x), py = sy(rate(x), R), c = k.v * SP.overallOf(model()) >= 1 ? OR : BL, on = sel && sel.f === k.f;
      g.beginPath(); g.arc(px, py, on ? 5 : 4, 0, 7); g.fillStyle = on || k.hand ? c : '#26282e'; g.fill(); g.strokeStyle = c; g.lineWidth = 1.8; g.stroke();
      if (on) {
        cvs.dataset.selY = py.toFixed(1);
        g.beginPath(); g.arc(px, py, 9, 0, 7); g.strokeStyle = selMode === 'key' ? KEYMODE : '#fff'; g.lineWidth = selMode === 'key' ? 2.2 : 1.6; g.stroke();
        if (selMode === 'key') { delete cvs.dataset.hL; delete cvs.dataset.hR; continue; }
        const hs = handles(k), a0 = off ? 0.28 : 1;
        cvs.dataset.hL = Math.min(sx(hs.L), px - 26).toFixed(1); cvs.dataset.hR = Math.max(sx(hs.R), px + 26).toFixed(1);
        const MINH = 26;   // a fingertip out from the key, however close its neighbours
        for (const [hx, dir] of [[Math.min(sx(hs.L), px - MINH), -1], [Math.max(sx(hs.R), px + MINH), 1]]) {
          g.globalAlpha = a0 * 0.45; g.strokeStyle = c; g.lineWidth = 1.5; g.beginPath(); g.moveTo(px + dir * 9, py); g.lineTo(hx, py); g.stroke();
          g.globalAlpha = a0; g.lineWidth = 3; g.lineCap = 'round'; g.lineJoin = 'round';
          g.beginPath(); g.moveTo(hx - dir * 5, py - 7); g.lineTo(hx, py); g.lineTo(hx - dir * 5, py + 7); g.stroke();
        }
      }
    }
    g.globalAlpha = 1;
    if (off) { g.strokeStyle = '#8fb0ff'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, y1); g.lineTo(Wc, y1); g.stroke(); }
    g.restore();
    // axis labels, zoomed with the plot
    g.save(); g.beginPath(); g.rect(0, 0, GL - 2, motY - 2); g.clip();
    g.font = '700 11px Rubik,system-ui'; g.textBaseline = 'middle'; g.textAlign = 'left';
    for (const [v, t, c] of [[2, '2x', OR], [1, '1x', '#fff'], [0.5, '½x', BL]]) { g.fillStyle = c; g.fillText(t, 2, sy(v, R)); }
    g.restore();
    // the Motion strip: across with the zoom, its own height
    g.fillStyle = '#1b1c20'; g.fillRect(GL, motY, Wc - GL, MOTH);
    g.font = '700 7px Rubik,system-ui'; g.fillStyle = '#7c7f86'; g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.fillText('MOTION', 0, motY + 12);
    if (motion) {
      const s = S(), mo = motion.map((_, i) => (motion[Math.max(0, i - 1)] + 2 * motion[i] + motion[Math.min(motion.length - 1, i + 1)]) / 4), mx = Math.max(1e-6, ...mo);
      g.save(); g.beginPath(); g.rect(GL, motY, Wc - GL, MOTH); g.clip();
      g.beginPath(); g.moveTo(sx(0), motY + MOTH);
      for (let x = 0; x <= geo.L - 1; x += step) { const f = Math.max(0, Math.min(n() - 1, s(x))), i = Math.floor(f), m = mo[i] + (mo[Math.min(n() - 1, i + 1)] - mo[i]) * (f - i); g.lineTo(sx(x), motY + MOTH - 2 - (m / mx) * (MOTH - 4)); }
      g.lineTo(sx(geo.L - 1), motY + MOTH); g.closePath(); g.fillStyle = '#45474d'; g.fill(); g.restore();
    }
    // the ruler: played frames, numbered as the timeline numbers them
    const px1 = (geo.Wc - GL - GR) / Math.max(1, geo.L - 1) * view.z, every = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000].find(k => k * px1 >= 44) || 1000;
    g.font = '400 10px Rubik,system-ui'; g.fillStyle = '#8d9099'; g.textAlign = 'center';
    for (let p = 0; p < geo.L; p += every) { const x = sx(p); if (x >= GL - 4 && x <= Wc - 4) g.fillText(String(p + 1), Math.max(GL, Math.min(Wc - 10, x)), motY + MOTH + 16); }
    // the playhead, with the Key pill floating just above it
    const ph = sx(ctx.pos()), inView = ph >= GL - 3 && ph <= Wc;
    if (inView) {
      g.strokeStyle = '#ff4d63'; g.lineWidth = 1.6; g.beginPath(); g.moveTo(ph, OFF - 5); g.lineTo(ph, motY + MOTH); g.stroke();
      g.fillStyle = '#ff4d63'; g.beginPath(); g.moveTo(ph - 5, OFF - 11); g.lineTo(ph + 5, OFF - 11); g.lineTo(ph + 5, OFF - 7); g.lineTo(ph, OFF - 2); g.lineTo(ph - 5, OFF - 7); g.closePath(); g.fill();
      if (!off && !ctx.playing() && !keys().some(k => Math.abs(xOfF(k.f) - ctx.pos()) < 0.6)) {   // where a key would go
        const py = sy(rate(ctx.pos()), R);
        if (py > 0 && py < motY - 2) { g.setLineDash([2.5, 2.5]); g.strokeStyle = '#fff'; g.lineWidth = 1.6; g.beginPath(); g.arc(ph, py, 6.5, 0, 7); g.stroke(); g.setLineDash([]); }
      }
      const cxp = Math.max(19, Math.min(Wc - 19, ph)); pill = { x: cxp, y: 5 };
      g.globalAlpha = motion ? 1 : 0.4;
      g.fillStyle = '#ff4d63'; g.beginPath(); g.roundRect ? g.roundRect(cxp - 19, 5, 38, 16, 8) : g.rect(cxp - 19, 5, 38, 16); g.fill();
      g.fillStyle = '#fff'; g.beginPath(); g.moveTo(cxp - 10, 9.5); g.lineTo(cxp - 6.5, 13); g.lineTo(cxp - 10, 16.5); g.lineTo(cxp - 13.5, 13); g.closePath(); g.fill();
      g.font = '800 10px Rubik,system-ui'; g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillText('Key', cxp + 3.5, 16.6);
      g.globalAlpha = 1;
    } else pill = null;
    cvs.dataset.keys = keys().length;
  }
  let pill = null;

  // ---------- touch: the Key pill, keys, scrubbing; two fingers zoom (shape kept) and slide
  const pt = e => { const r = cvs.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const midOf = () => { const [a, b] = [...touches.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  cvs.addEventListener('pointerdown', e => {
    touches.set(e.pointerId, pt(e)); try { cvs.setPointerCapture(e.pointerId); } catch {}
    if (touches.size === 2) {
      if (drag && drag.key && drag.moved) ctx.apply(model(), ctx.warp(), { undo: false, save: true });
      drag = null; const m = midOf(); pinch = { z: view.z, tx: view.tx, ty: view.ty, m, d: Math.max(20, m.d) }; return;
    }
    if (touches.size > 2 || !geo) return;
    const p = pt(e); layout();
    if (pill && Math.abs(p.x - pill.x) <= 25 && p.y <= OFF - 8) { drag = { pill: true, x0: p.x, y0: p.y }; return; }
    const R = frozenR ?? fitR(rateFn()), rate = rateFn();
    let best = null, bd = 18, grab = null;
    for (const k of keys()) { const x = xOfF(k.f), dd = Math.hypot(sx(x) - p.x, sy(rate(x), R) - p.y); if (dd < bd) { bd = dd; best = k; } }
    const sk = selected();
    if (sk && selMode === 'ease') {   // a handle wins unless the key itself is nearer
      const hs = handles(sk), ky = sy(rate(xOfF(sk.f)), R);
      const kx = sx(xOfF(sk.f)), at = { L: Math.min(sx(hs.L), kx - 26), R: Math.max(sx(hs.R), kx + 26) };
      for (const side of ['L', 'R']) { const dd = Math.hypot(at[side] - p.x, ky - p.y); if (dd < 22 && (!best || dd <= bd)) { grab = side; bd = dd; } }
    }
    if (grab) {
      const s0 = S(), ks = keys(), i = ks.findIndex(k => k.f === sk.f);
      frozenR = R; drag = { ease: grab, key: sk, x0: p.x, y0: p.y, moved: false, s0, R, e0: SP.easeOf(ks, n(), i, grab), f0: s0(clampX(xOfBx((p.x - view.tx) / view.z))) }; return;
    }
    if (best) {
      const now = performance.now(), twice = lastTap.f === best.f && now - lastTap.t < 380;
      lastTap = { f: best.f, t: now };
      if (twice) selMode = 'key'; else if (selF !== best.f || selMode !== 'key') selMode = 'ease';
      selF = best.f; cvs.dataset.mode = selMode;
      ctx.setPos(Math.round(xOfF(best.f)));
      // only a key picked with a double tap moves; a single tap never slides it
      drag = selMode === 'key' ? { key: { f: best.f, hand: best.hand }, x0: p.x, y0: p.y, moved: false, s0: S(), R } : { tapKey: true, x0: p.x, y0: p.y };
      if (drag.key) frozenR = R;
      render(); return;
    }
    drag = { scrub: true, x0: p.x, y0: p.y, moved: false };
  });
  cvs.addEventListener('pointermove', e => {
    if (touches.has(e.pointerId)) touches.set(e.pointerId, pt(e));
    if (pinch) {
      if (touches.size < 2) return;
      const m = midOf(), z = Math.max(1, Math.min(8, pinch.z * m.d / pinch.d));
      const cx = (pinch.m.x - pinch.tx) / pinch.z, cy = (pinch.m.y - pinch.ty) / pinch.z;
      view = { z, tx: m.x - cx * z, ty: m.y - cy * z }; render(); return;
    }
    if (!drag) return; const p = pt(e);
    if (!drag.moved && Math.hypot(p.x - drag.x0, p.y - drag.y0) < 6) return;
    if (drag.pill || drag.tapKey) return;
    if (drag.scrub) { drag.moved = true; selF = null; ctx.setPos(clampX(xOfBx((p.x - view.tx) / view.z))); return; }
    if (drag.ease) {   // a handle: how far that side's ease reaches
      const f = drag.s0(Math.max(0, Math.min(geo.L - 1, xOfBx((p.x - view.tx) / view.z)))), e = drag.e0 + (drag.ease === 'L' ? drag.f0 - f : f - drag.f0);
      apply(SP.setEase(model(), motion, drag.key, drag.ease, Math.max(0.5, e)), { undo: !drag.moved, save: false });
      drag.moved = true; drag.key = { ...drag.key, hand: true }; return;
    }
    // a key: across moves it to another frame, up and down sets its speed
    const x = clampX(xOfBx((p.x - view.tx) / view.z)), f = Math.max(1, Math.min(n() - 2, Math.round(drag.s0(x) * 100) / 100));
    const v = 2 ** ((geo.mid - (p.y - view.ty) / view.z) * drag.R / geo.half) / SP.overallOf(model());
    const md = SP.moveKeyTo(model(), motion, drag.key, f, v);
    apply(md, { undo: !drag.moved, save: false }); drag.moved = true; drag.key = { f, hand: true }; selF = f;
    ctx.setPos(Math.round(xOfF(f)));
  });
  const clampX = x => Math.max(0, Math.min(geo.L - 1, Math.round(x)));
  const lift = e => {
    touches.delete(e.pointerId);
    if (pinch) { if (touches.size < 2) pinch = null; return; }
    const dd = drag; drag = null; if (!dd) return;
    if (dd.pill) { addKey(); return; }
    if (dd.key || dd.ease) { frozenR = null; if (dd.moved) ctx.apply(model(), ctx.warp(), { undo: false, save: true }); render(); return; }
    if (dd.scrub && !dd.moved) { selF = null; selMode = 'ease'; const p = pt(e); ctx.setPos(clampX(xOfBx((p.x - view.tx) / view.z))); }
  };
  cvs.addEventListener('pointerup', lift);
  cvs.addEventListener('pointercancel', e => { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; if (drag && drag.key) frozenR = null; drag = null; render(); });

  // The Key pill: a key where the playhead crosses the curve, so nothing moves
  function addKey() {
    if (!motion) return;
    const f = Math.round(Math.max(1, Math.min(n() - 2, S()(ctx.pos()))) * 100) / 100;
    const md = SP.addHandKey(model(), motion, n(), f);
    if (md === model()) { selF = f; render(); return; }
    selF = SP.keysOf(md, motion).find(k => k.hand && Math.abs(k.f - f) < 0.01)?.f ?? f; apply(md, { undo: true, save: true });
    ctx.setPos(Math.round(xOfF(selF)));   // the playhead stays on the new key
  }

  return {
    open() { readMotion(); requestAnimationFrame(render); },
    render,
    reset() { view = { z: 1, tx: 0, ty: 0 }; selF = null; },
    get motion() { return motion; },
  };
}
