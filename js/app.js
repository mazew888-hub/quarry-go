// Quarry Go: boot, routing (#/ is Reviews, #/r/<id> is the player), saving and settings.
import * as Feel from './feel.js';
import * as DL from './devlab.js';
import { showTitle } from './xtitle.js';
import { loadFrames, CANT_OPEN } from './frames.js';
import { openPlayer, log, status } from './player.js';
import { renderHistory, renderDay } from './reviews.js';
import { dayOf, dayInfo, dayTitle, today } from './days.js';
import { videoNames } from './names.js';
import { openExport } from './pack.js';
import { deliver } from './export.js';
import { packHandoff, readHandoff, mergePlan } from './handoff.js';
import { openPenTest } from './pentest.js';
import * as S from './store.js';
import * as G from './drive.js';
import * as phone from './phone.js';
import { createSort } from './sort.js';
import { createTag } from './tag.js';
import { rescaleReview, findWrongRates } from './rescale.js';
import { esc } from './ui.js';
import { mirrorCorners } from './loader.js';
import { videoTiming } from './demux.js';
import { createLibrary } from './library.js';
import { createInbox, addLink } from './inbox.js';

export const VERSION = '0.9.93';
const $ = id => document.getElementById(id);
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
// The X likes app's own window on the PC (it serves Quarry Go from this machine with ?desk=1): Sort only,
// talking straight to the app, no tab bar and no offline worker.
const DESK = local && new URLSearchParams(location.search).get('desk') === '1';

let toastT = 0;
export function toast(msg, ms = 3500) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms);
}
const show = id => { $(id).style.display = 'flex'; $(id).classList.add('show'); };
const hide = id => { $(id).style.display = 'none'; $(id).classList.remove('show'); };
for (const v of ['cardVeil', 'settingsVeil', 'confirmVeil', 'fpsVeil']) $(v).addEventListener('click', e => { if (e.target === $(v)) hide(v); });

// ---------- confirm sheet (never the browser's confirm())
function confirmSheet(text) {
  return new Promise(res => {
    $('confirmTxt').textContent = text; show('confirmVeil');
    $('confirmYes').onclick = () => { hide('confirmVeil'); res(true); };
    $('confirmNo').onclick = () => { hide('confirmVeil'); res(false); };
  });
}

// ---------- iPhone home-screen fixes
// iOS can lay out a home-screen web app about one status bar short of the screen, leaving a dead band at the
// bottom (a WebKit bug, fixed in Safari 26.1 for some layouts). Where that happens, size the app to the screen
// itself. Turned sideways, the notch is only on one side: say which, so controls hug the other edge.
function fitScreen() {
  const root = document.documentElement, standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const landscape = innerWidth > innerHeight, full = landscape ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
  const short = full - innerHeight;
  // iPhone/iPad only: on Android the screen's height includes the status and navigation bars, so sizing to it
  // pushed the bottom of the app under the navigation buttons
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  root.style.setProperty('--appH', ios && standalone && short > 8 && short < 90 ? `${full}px` : '100%');
  const angle = (screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0;
  root.classList.toggle('notch-l', landscape && (angle === 90));
  root.classList.toggle('notch-r', landscape && (angle === 270 || angle === -90));
}
fitScreen();
addEventListener('resize', fitScreen); addEventListener('orientationchange', () => setTimeout(fitScreen, 350));

// ---------- Reviews: the history (#/), one review = one day of videos (#/d/<day>), the player (#/r/<id>)
let player = null;
let openSeq = 0;                     // only the newest open request may show its screen
const save = () => S.flush().catch(e => toast(e.message));
let thumbUrls = [];
const thumbUrl = r => { const u = URL.createObjectURL(S.thumbBlob(r.thumb)); thumbUrls.push(u); return u; };
const freeThumbs = () => { for (const u of thumbUrls) URL.revokeObjectURL(u); thumbUrls = []; };
async function leavePlayer() {
  openSeq++;
  if (player) { player.close(); player = null; }
  $('reviews').classList.remove('busy'); hide('missing'); hide('exportVeil');
  await save();
}
// Videos picked from Photos arrive with made-up code names: they become Video 1, 2, 3... in their day.
async function nameCodes(list) {
  const byDay = new Map(); for (const r of list) { const d = dayOf(r); byDay.set(d, [...(byDay.get(d) || []), r]); }
  let n = 0;
  for (const day of byDay.values()) for (const [id, name] of Object.entries(videoNames(day))) {
    list.find(r => r.id === id).name = name; S.saveReview(id, { name }); n++;
  }
  if (n) await save();
}
async function showHistory() {
  await leavePlayer(); const my = openSeq;
  const list = await S.listReviews();
  if (my !== openSeq) return;
  await nameCodes(list);
  freeThumbs();
  renderHistory($('reviews'), list, {
    onOpenDay: day => { location.hash = `#/d/${day}`; },
    onHoldDay: day => deleteDay(day, list),
    onSettings: settings, onDevLab: openDevLab,
  }, thumbUrl);
  $('reviews').classList.add('show'); $('reviews').scrollTop = 0;
  fileMode = { kind: 'add', day: today() };
  repairThumbs(list);
}
async function showDay(day) {
  await leavePlayer(); const my = openSeq;
  const list = await S.listReviews();
  if (my !== openSeq) return;
  await nameCodes(list);
  const info = dayInfo(list, day);
  freeThumbs();
  renderDay($('reviews'), info, {
    onBack: () => { location.hash = '#/'; },
    onOpen: id => { location.hash = `#/r/${id}`; },
    onHold: id => cardSheet(info.videos.find(r => r.id === id)),
    onExport: () => openExport($('exportVeil'), info, { getClip: S.getClip, toast, log }),
    onSend: () => sendDay(info),
  }, thumbUrl);
  $('reviews').classList.add('show');
  fileMode = { kind: 'add', day };
  prepareSend(day, info.videos.map(v => v.id));
  repairThumbs(info.videos);
}
// Old previews (stored as pictures) become bytes; missing or broken ones are made again from the video.
const repairing = new Set();
async function repairThumbs(list) {
  let fixed = 0;
  for (const r of list) {
    if (r.thumb instanceof ArrayBuffer && r.thumb.byteLength) continue;
    if (repairing.has(r.id)) continue; repairing.add(r.id);
    let thumb = null;
    if (r.thumb instanceof Blob) { try { const b = await r.thumb.arrayBuffer(); if (b.byteLength) thumb = b; } catch { /* broken: make it again */ } }
    if (!thumb) {
      try { const clip = await S.getClip(r.id); if (clip) thumb = (await probe(clip)).thumb; } catch (e) { log(`preview for ${r.name}: ${e.message}`); }
    }
    if (thumb) { S.saveReview(r.id, { thumb }); fixed++; }
  }
  if (!fixed) return;
  await save();
  if (!player && !$('missing').classList.contains('show') && location.hash.match(/^#\/(d\/[\d-]+)?$|^$/)) showCurrent();
}
const showCurrent = () => { const m = location.hash.match(/^#\/d\/(\d{4}-\d\d-\d\d)$/); return m ? showDay(m[1]) : showHistory(); };
async function deleteDay(day, list) {
  const vids = list.filter(v => dayOf(v) === day);
  if (!vids.length || !await confirmSheet(`Delete the review for ${dayTitle(day)} (${vids.length} video${vids.length === 1 ? '' : 's'})?`)) return;
  for (const v of vids) await S.deleteReview(v.id);
  showCurrent();
}
function cardSheet(r) {
  $('renameIn').value = r.name; show('cardVeil');
  $('renameOk').onclick = async () => {
    const name = $('renameIn').value.trim(); hide('cardVeil');
    if (name && name !== r.name) { S.saveReview(r.id, { name }); await S.flush(); showCurrent(); }
  };
  $('deleteOne').onclick = async () => {
    hide('cardVeil');
    if (await confirmSheet(`Delete "${r.name}"?`)) { await S.deleteReview(r.id); showCurrent(); }
  };
}
async function settings() {
  const [{ bytes }, list] = await Promise.all([S.usage(), S.listReviews()]);
  $('spaceUsed').textContent = `${(bytes / 1e6).toFixed(1)} MB · ${list.length} video${list.length === 1 ? '' : 's'}`;
  $('version').textContent = VERSION;
  $('gRow').style.display = 'none';   // Drive sign-in is blocked on the work account: Sort goes by file instead
  const acc = G.connected() ? await G.account().catch(() => null) : null;
  $('gAccount').textContent = !G.configured() ? 'Not set up yet' : acc ? acc.email : 'Not connected';
  $('gBtn').textContent = acc ? 'Disconnect' : 'Connect';
  $('gBtn').style.display = G.configured() ? '' : 'none';
  $('gCheckRow').style.display = 'none';
  $('gCheck').textContent = 'Check what this phone can see in your Drive.';
  $('gCheckBtn').onclick = async () => {
    $('gCheck').textContent = 'Checking…';
    try {
      const d = await G.diagnose();
      const lines = [`Signed in as ${d.email}.`];
      if (!d.roots.length) lines.push('No folder called “Quarry Sync” is visible in this Google Drive. Is Quarry syncing to this same Google account?');
      d.roots.forEach((r, i) => lines.push(`Quarry Sync ${d.roots.length > 1 ? i + 1 : ''}: ` + (r.phone
        ? `phone folder found with ${r.files.length} file(s): ${r.files.slice(0, 8).join(', ') || 'none yet'}.`
        : `no phone folder inside (has: ${r.children.slice(0, 6).join(', ') || 'nothing'}).`)));
      $('gCheck').textContent = lines.join('\n');
    } catch (e) { $('gCheck').textContent = e.message; }
  };
  $('gBtn').onclick = () => { if (acc) { G.signOut(); settings(); } else { try { G.signIn(); } catch (e) { toast(e.message); } } };
  show('settingsVeil');
  $('deleteAll').onclick = async () => {
    hide('settingsVeil');
    if (await confirmSheet('Delete all reviews?')) { await S.deleteAll(); location.hash = '#/'; showHistory(); }
  };
}

// ---------- handoff: send a day's videos to another device (AirDrop), receive them there
// The handoff file is made as soon as a day is shown (it only points at the saved videos, so it's quick),
// which lets Send open the share sheet straight away: iOS only allows that right on the tap.
let prepared = null;
async function prepareSend(day, ids) {
  prepared = { day, file: null };
  const mine = prepared;
  try {
    const fresh = (await Promise.all(ids.map(id => S.getReview(id)))).filter(Boolean);
    if (fresh.length) mine.file = await packHandoff(fresh, S.getClip);
  } catch (e) { log('handoff: ' + e.message); }
}
const RECEIVE_HINT = 'On the other device: Quarry Go → Receive.';
function shareNow(file) {
  if (navigator.canShare && navigator.canShare({ files: [file] }) && matchMedia('(pointer: coarse)').matches) {
    navigator.share({ files: [file] }).then(() => toast(RECEIVE_HINT, 5000))
      .catch(e => { if (e.name !== 'AbortError') toast(e.message); });
  } else deliver(file);
}
function sendDay(info) {
  if (!info.videos.length) return;
  if (prepared && prepared.day === info.day && prepared.file) { shareNow(prepared.file); return; }
  sendDaySlow(info);
}
async function sendDaySlow(info) {
  await save();
  $('reviews').classList.add('busy');
  let file;
  try {
    status('Getting ready…', 0);
    const fresh = (await Promise.all(info.videos.map(v => S.getReview(v.id)))).filter(Boolean);
    file = await packHandoff(fresh, S.getClip);
    log(`handoff ${file.name}: ${(file.size / 1e6).toFixed(1)} MB`);
  } catch (e) { toast(e.message, 5000); return; }
  finally { status(''); $('reviews').classList.remove('busy'); }
  await deliver(file, { cap: 'Ready to send', btn: 'Send', hint: `Pick AirDrop, then your other device. ${RECEIVE_HINT}` });
}
async function sameClip(a, b) {
  if (!a || a.size !== b.size) return false;
  try {
    const [x, y] = await Promise.all([a.slice(0, 64), b.slice(0, 64)].map(p => p.arrayBuffer()));
    return new Uint8Array(x).every((v, i) => v === new Uint8Array(y)[i]);
  } catch { return false; }
}
// Settings › Check frame rates: every review whose clip file says a different frame rate from the one it
// was reviewed at (a 30 fps playblast read as 24) is moved onto its real frames, and listed so the
// feedback given on it can be looked at again.
$('feelTestBtn').onclick = () => { Feel.prime(); Feel.sound('key'); setTimeout(() => Feel.sound('open'), 350); };
$('fpsCheckBtn').onclick = async () => {
  const b = $('fpsCheckBtn'); b.disabled = true; b.textContent = 'Checking…';
  try {
    const found = await findWrongRates(await S.listReviews(), async r => {
      const clip = await S.getClip(r.id); return clip ? videoTiming(await clip.arrayBuffer()) : null;
    });
    for (const x of found) S.saveReview(x.review.id, x.patch);
    await S.flush();
    $('fpsCap').textContent = found.length ? `${found.length} review${found.length > 1 ? 's' : ''} fixed` : 'Frame rates';
    $('fpsList').innerHTML = found.length
      ? '<p style="margin:0 2px 10px;color:var(--mut)">These were reviewed at the wrong frame rate. Their notes, drawings and time warp are now on the right frames. Frame numbers in notes you wrote, and anything already exported from them, were off: look at these again and re-export.</p>' +
        found.map(x => `<div class="note"><span class="t">${esc(x.review.name || 'clip')}<br><span style="color:var(--mut);font-size:13px">${esc(dayTitle(dayOf(x.review)))} · read as ${x.from} fps, really ${x.to} fps</span></span></div>`).join('')
      : '<p style="margin:0 2px;color:var(--mut)">Every review is at its video\'s real frame rate.</p>';
    hide('settingsVeil'); show('fpsVeil');
  } catch (e) { toast(e.message); }
  finally { b.disabled = false; b.textContent = 'Check'; }
};
$('fpsOk').onclick = () => hide('fpsVeil');

$('penTestBtn').onclick = () => {
  hide('settingsVeil');
  let pen = {}; try { pen = JSON.parse(localStorage.getItem('qg_pen') || '{}'); } catch {}
  openPenTest({ version: VERSION, pen, deliver });
};
$('handoffFile').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  await save();
  $('reviews').classList.add('busy');
  let added = 0, updated = 0, fixed = 0; const days = new Set(), bad = [];
  try {
    for (const [k, f] of files.entries()) {
      const of = files.length > 1 ? ` (file ${k + 1} of ${files.length})` : '';
      try {
        status('Reading…' + of, 0);
        const got = await readHandoff(f);
        const plan = mergePlan(await S.listReviews(), got.reviews), todo = [...plan.add, ...plan.update];
        for (const [i, r] of todo.entries()) {
          status(`Adding ${i + 1} of ${todo.length}…${of}`, i / todo.length);
          await S.putReceived(r, await got.clip(r.id));
        }
        // a video this device already has but whose saved copy differs (a broken earlier receive) is put back
        for (const r of plan.skip) {
          const theirs = await got.clip(r.id); if (!theirs) continue;
          if (!await sameClip(await S.getClip(r.id).catch(() => null), theirs)) { await S.putClip(r.id, theirs); fixed++; }
        }
        added += plan.add.length; updated += plan.update.length;
        for (const r of got.reviews) days.add(dayOf(r));
      } catch (err) { bad.push(err.message); if (/space/i.test(err.message)) break; }
    }
  } finally { status(''); $('reviews').classList.remove('busy'); }
  const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`, parts = [];
  if (added) parts.push(`added ${n(added, 'video')}`);
  if (updated) parts.push(`updated ${updated}`);
  if (fixed) parts.push(`fixed ${n(fixed, 'video')}`);
  const msg = parts.length ? parts.join(', ').replace(/^./, c => c.toUpperCase()) + '.' : days.size ? 'Already up to date: nothing newer in that file.' : '';
  toast([msg, bad[0]].filter(Boolean).join(' '), 5000);
  if (!days.size) return;
  const go = days.size === 1 ? `#/d/${[...days][0]}` : '#/';
  if (location.hash !== go) location.hash = go; else showCurrent();
};
// ---------- adding videos (several at once) and picking a missing clip again
let fileMode = { kind: 'add', day: null };
const baseName = f => (f.name || 'Clip').replace(/\.[^.]+$/, '') || 'Clip';
async function firstFrame(media) {
  for (let i = 0; i < 200 && !media.frames[0]; i++) await new Promise(r => setTimeout(r, 50));
  return media.frames[0];
}
async function thumbOf(bmp) {
  const c = document.createElement('canvas'); c.width = 320; c.height = Math.round(320 * bmp.height / bmp.width);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const jpg = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
  return jpg.arrayBuffer();  // bytes, not a picture object: see thumbBlob in store.js
}
// Reads just enough of a clip for its card (size, rate, frames, first picture). Nothing is saved if it can't be read.
async function probe(file) {
  const media = await loadFrames(file, { log: () => {} }); // quiet: the player's log is for the clip that's open
  try {
    const f0 = await firstFrame(media);
    if (!f0) throw new Error(CANT_OPEN);
    return { fps: media.fps, frameCount: media.count, width: media.W, height: media.H, thumb: await thumbOf(f0) };
  } finally { media.cancel(); }
}
async function addFiles(files, day) {
  const failed = [];
  $('reviews').classList.add('busy');
  try {
    for (const [i, file] of files.entries()) {
      status(files.length > 1 ? `Adding ${i + 1} of ${files.length}…` : 'Adding…', i / files.length);
      try { await S.createReview({ name: baseName(file), fileName: file.name || '', day, ...await probe(file) }, file); }
      catch (err) { failed.push(err.message === CANT_OPEN ? `${file.name || 'A clip'} can't be opened` : err.message); if (/space/i.test(err.message)) break; }
    }
  } finally { status(''); $('reviews').classList.remove('busy'); }
  if (failed.length) toast(failed.length === 1 ? failed[0] : `${failed.length} videos weren't added: ${failed[0]}`, 5000);
}
$('file').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  if (!files.length) return;
  const mode = fileMode;
  if (mode.kind === 'repick') {
    let info;
    try { status('Opening…', 0); info = await probe(files[0]); } catch (err) { toast(err.message); return; } finally { status(''); }
    try {
      // the new clip may be a different length or size: the review takes all of its details, and an
      // in/out range that no longer fits is cleared
      const old = await S.getReview(mode.id), fit = f => f != null && f < info.frameCount ? f : null;
      await S.putClip(mode.id, files[0]);
      S.saveReview(mode.id, { clipType: files[0].type, fileName: files[0].name || '', ...info, inF: fit(old?.inF), outF: fit(old?.outF) });
      await S.flush();
    }
    catch (err) { toast(err.message); return; }
    hide('missing'); openReview(mode.id);
    return;
  }
  const day = mode.day || today();
  await addFiles(files, day);
  if (location.hash !== `#/d/${day}`) location.hash = `#/d/${day}`; else showDay(day);
};
async function openReview(id) {
  const my = ++openSeq, stale = () => my !== openSeq;
  $('reviews').classList.add('busy'); // no second tap while this one opens
  const review = await S.getReview(id);
  if (stale()) return;
  if (!review) { location.hash = '#/'; return; }
  let media = null;
  {
    const clip = await S.getClip(id);
    if (stale()) return;
    if (!clip) { $('reviews').classList.remove('busy'); fileMode = { kind: 'repick', id, day: dayOf(review) }; $('reviews').classList.add('show'); show('missing'); return; }
    try { opening(true); media = await loadFrames(clip, { log, fps: review.fps }); }
    catch (err) { opening(false); if (!stale()) { toast(err.message); location.hash = '#/'; } return; }
    opening(false);
    if (stale()) { media.cancel(); return; }
    // the clip was read at the wrong rate before (a 30 fps playblast taken for 24): move this review's
    // notes, drawings and time warp onto the real frames
    const fix = media.fpsSure && rescaleReview(review, media.fps, media.count);
    if (fix) { log(`frame rate corrected: ${review.fps} → ${media.fps} fps; notes and time warp moved to match`); Object.assign(review, fix); S.saveReview(id, fix); }
  }
  $('reviews').classList.remove('busy');
  if (player) player.close();
  $('reviews').classList.remove('show');
  player = openPlayer($('player'), {
    media, review, name: review.name,
    onExportAll: async () => {
      await save();
      const v = await S.getReview(id); if (!v) return;
      openExport($('exportVeil'), dayInfo([v], dayOf(v)), { getClip: S.getClip, toast, log });
    },
    onChange: patch => {
      S.saveReview(id, patch);
      // Notes, shapes, loops and retimes are written at once; playhead moves wait for the next save.
      if (Object.keys(patch).some(k => k !== 'pos')) save();
    },
    onBack: () => { location.hash = `#/d/${dayOf(review)}`; },
  });
}
$('missingBack').onclick = () => { hide('missing'); const d = fileMode.day; location.hash = d ? `#/d/${d}` : '#/'; };

// ---------- routing and lifecycle
// ---------- tabs: Review, Sort, Library
let sortTab = null, libTab = null, tagTab = null, inboxTab = null;
// Quarry Go is a review app first: Sort and Library stay hidden until switched on in Settings.
// Opening a video: the loader in the middle of the screen until the first frames are in
let stopOpening = null;
function opening(on) {
  const el = $('opening');
  if (on && !stopOpening) { el.classList.add('show'); stopOpening = mirrorCorners(el.querySelector('canvas')); }
  if (!on && stopOpening) { stopOpening(); stopOpening = null; el.classList.remove('show'); }
}
const extraTabs = () => { if (DESK) return true; try { return DL.isUnlocked() && localStorage.getItem('qg_extra_tabs') === '1'; } catch { return false; } };
// Dev lab: opened by holding the Quarry logo key, behind Face ID (js/devlab.js).
function openDevLab() {
  DL.unlock(); Feel.tap(true);
  try { localStorage.setItem('qg_extra_tabs', '1'); } catch {}
  // a title card first: its tap is what lets iPhone play X likes' sounds (a hold or a swipe doesn't count).
  // Tapping breaks the block like the start screen, and X likes opens out from it over Reviews, warping and settling.
  showTitle((x, y) => {
    $('reviews').classList.add('stay'); document.body.classList.add('xt-reveal');
    if (location.hash === '#/sort') route(); else location.hash = '#/sort';
    return new Promise(res => requestAnimationFrame(() => rippleIn([$('sort'), $('tabbar')], x, y).then(() => {
      $('reviews').classList.remove('stay'); document.body.classList.remove('xt-reveal'); res(); })));
  });
}
// A page opening out from a point (x, y on screen): a soft-edged circle that widens, while the page swells
// from that point, tips back a little and springs flat. The same feel as the start screen's reveal.
function rippleIn(els, x, y) {
  // exactly the start screen's reveal: a soft-edged circle (its edge feathered over the outer 18%) widening
  // fast then easing out over 0.6 s, while the page swells from the key, tips and springs flat over 0.95 s
  const RIPPLE = 0.6, SETTLE = RIPPLE + 0.35, R = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) * 1.05;
  const out = k => 1 - Math.pow(1 - k, 3);
  els = els.filter(Boolean);
  const set = t => {
    const r = R * out(Math.min(1, t / RIPPLE)), soft = Math.max(1, r * 0.18), k = Math.min(1, t / SETTLE);
    const w = Math.exp(-k * 4.2) * Math.cos(k * Math.PI * 3.2);
    for (const el of els) {
      const b = el.getBoundingClientRect(), cx = x - b.left, cy = y - b.top;
      const m = t >= RIPPLE ? '' : `radial-gradient(circle at ${cx}px ${cy}px, #000 ${Math.max(0, r - soft).toFixed(1)}px, transparent ${r.toFixed(1)}px)`;
      el.style.webkitMaskImage = el.style.maskImage = m;
      el.style.transformOrigin = `${cx}px ${cy}px`;
      el.style.transform = k >= 1 ? '' : `scale(${(1 - 0.1 * w).toFixed(4)}) skew(${(4 * w).toFixed(2)}deg, ${(-4 * w).toFixed(2)}deg)`;   // flat (2D): a 3D tilt left iPhone's page blurry
    }
  };
  set(0);
  return new Promise(res => {
    const t0 = performance.now();
    const step = now => { const t = (now - t0) / 1000; set(t); if (t < SETTLE) requestAnimationFrame(step); else { for (const el of els) el.style.transformOrigin = ''; res(); } };
    requestAnimationFrame(step);
  });
}
function setTab(name) {
  // the bar shows for everyone (Reviews and Inbox); Sort and Tag only once Dev lab is open
  $('tabbar').classList.toggle('show', !!name && !DESK);
  for (const t of ['sort', 'tag']) $('tab-' + t).hidden = !extraTabs();
  for (const t of ['review', 'sort', 'tag', 'library', 'inbox']) $('tab-' + t).classList.toggle('on', t === name);
  if (name !== 'inbox' && inboxTab) inboxTab.close();
  if (name !== 'review') $('reviews').classList.remove('show');
  if (name !== 'sort' && sortTab) sortTab.close();
  if (name !== 'tag' && tagTab) tagTab.close();
  if (name !== 'library' && libTab) libTab.close();
}
async function showSort() {
  openSeq++; if (player) { player.close(); player = null; }
  setTab('sort');
  if (!sortTab) sortTab = createSort($('sort'), { phone, drive: G, toast });
  sortTab.open();
}

function route() {
  const h = location.hash;
  if (DESK && h !== '#/sort') { location.replace('#/sort'); return; }
  const m = h.match(/^#\/r\/(.+)$/);
  if (m) { setTab(null); openReview(decodeURIComponent(m[1])); }
  else if ((h === '#/sort' || h === '#/tag' || h === '#/library') && !extraTabs()) { location.replace('#/'); }
  else if (h === '#/sort') showSort();
  else if (h === '#/tag') {
    openSeq++; if (player) { player.close(); player = null; }
    setTab('tag');
    if (!tagTab) tagTab = createTag($('tag'), { phone, toast });
    tagTab.open();
  }
  else if (h === '#/library') {
    openSeq++; if (player) { player.close(); player = null; }
    setTab('library');
    if (!libTab) libTab = createLibrary($('library'), { phone, drive: G, toast });
    libTab.open();
  }
  else if (h === '#/inbox') {
    openSeq++; if (player) { player.close(); player = null; }
    setTab('inbox');
    if (!inboxTab) inboxTab = createInbox($('inbox'), { phone, toast });
    inboxTab.open();
  }
  else if (/^#\/d\/\d{4}-\d\d-\d\d$/.test(h)) { setTab('review'); showDay(h.slice(4)); }
  else { setTab('review'); showHistory(); }
}
addEventListener('hashchange', route);
addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
addEventListener('pagehide', () => save());

// ---------- test routes, only when served from this machine
async function testPlayer(q) {
  window.changes = [];
  try {
    const name = q.get('clip');
    const blob = await (await fetch(`tests/fixtures/${name}`)).blob();
    const maxBytes = q.has('maxBytes') ? +q.get('maxBytes') : undefined;
    const media = await loadFrames(blob, { maxBytes, log });
    window.__media = media;   // for tests
    let review = q.has('secs') ? { secs: JSON.parse(q.get('secs')), retimed: true } : null;  // a review from before time warp
    if (q.has('warp')) review = { warp: { keys: JSON.parse(q.get('warp')) }, retimed: true };  // a given time warp (stress tests)
    openPlayer($('player'), { media, review, name: name.replace(/\.[^.]+$/, ''), onChange: p => window.changes.push(p), onBack: () => {} });
  } catch (e) { toast(e.message); }
}
function sample(q) {
  const thumb = (a, b) => { const c = document.createElement('canvas'); c.width = 320; c.height = 180; const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 320, 180); g.addColorStop(0, a); g.addColorStop(1, b); x.fillStyle = g; x.fillRect(0, 0, 320, 180);
    x.fillStyle = 'rgba(255,255,255,.85)'; x.beginPath(); x.arc(150, 95, 26, 0, 7); x.fill(); x.fillRect(146, 118, 8, 40); return c.toDataURL(); };
  const C = [['#4A7590', '#1D2024'], ['#8a6f5a', '#282C31'], ['#5a7a64', '#212429'], ['#6b5a8a', '#2a2436'], ['#7a6656', '#2c2520'], ['#4f6a84', '#202a33']];
  const now = Date.now(), dayAgo = n => dayOf(now - n * 864e5);
  const names = ['grunt_attack_combo_v3', 'brute_hitreact_heavy_v2', 'archer_dodge_back_v5', 'brute_slam_v4', 'grunt_idle_v1', 'archer_shoot_v2'];
  const marks = [[{ type: 'note' }, { type: 'note' }, { type: 'note' }, { type: 'draw' }, { type: 'arrow' }], [{ type: 'note' }], [{ type: 'draw' }, { type: 'box' }, { type: 'circle' }, { type: 'draw' }], [{ type: 'note' }, { type: 'note' }], [], []];
  const rs = [];
  const add = (day, n, notes) => { for (let i = 0; i < n; i++) rs.push({ id: day + i, day, created: i, name: names[i % 6], frameCount: [96, 58, 41, 80, 120, 64][i % 6],
    marks: i < notes ? marks[i % 4] : [], secs: i === 1 ? [{ a: 0, b: 4, type: 'hold' }] : [], retimed: i === 1, thumb: 1, t: thumb(...C[(i + day.length) % 6]) }); };
  add(dayAgo(0), 6, 4); add(dayAgo(2), 9, 9); add(dayAgo(5), 5, 2); add(dayAgo(8), 3, 3); add(dayAgo(13), 7, 0); add(dayAgo(25), 4, 4);
  $('reviews').classList.add('show');
  if (q.get('day') === 'today') {
    const info = dayInfo(rs, dayAgo(0));
    renderDay($('reviews'), info, { onBack() {}, onOpen() {}, onHold() {}, onExport() {} }, r => r.t);
    if (q.get('sheet')) {
      const veil = $('exportVeil');
      openExport(veil, { ...info, videos: info.videos.map(v => ({ ...v, thumb: null })) }, { getClip: async () => null });
      veil.querySelectorAll('.li .rv-th').forEach((el, i) => { el.innerHTML = `<img alt="" src="${info.videos.filter(v => v.marks.length || v.retimed)[i].t}">`; });
    }
  } else renderHistory($('reviews'), rs, { onOpenDay() {}, onHoldDay() {}, onSettings() {} }, r => r.t);
}
// Back from Google's sign-in page: take the token, put the address back.
if (G.handleRedirect() && G.ready()) G.account().catch(e => log('google: ' + e.message));

async function sortSample(q) {
  const { view } = await import('./overlay.js');
  const j = async n => (await fetch(`tests/fixtures/phone/${n}.json`)).json();
  const snap = { status: await j('status'), library: await j('library'), folders: await j('folders'), tags: await j('tags'), xqueue: await j('xqueue') };
  for (const [i, p] of snap.xqueue.posts.entries()) p.media = [{ type: 'photo', url: `tests/fixtures/phone/x${i}.jpg`, poster: null }];
  snap.xqueue.posts[0].text = 'Quick blocking pass on a heavy attack. Anticipation is still too long, trimming next.';
  snap.status.written = new Date(Date.now() - 4 * 60e3).toISOString();
  const fake = { init: async () => {}, current: () => view(snap, [], { last: 0, failed: [] }), onChange: () => () => {}, refresh: async () => ({ state: 'ok' }), act: async () => {} };
  setTab('sort'); sortTab = createSort($('sort'), { phone: fake, drive: { configured: () => true }, toast });
  await sortTab.open();
  if (q.get('sheet')) setTimeout(() => $('soKeep').click(), 300);
}

const q = new URLSearchParams(location.search);
if (local && q.get('test') === 'sortsample') sortSample(q);
else if (local && q.get('test') === 'player') testPlayer(q);
else if (local && q.get('test') === 'sample') sample(q);
else {
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (DESK) { phone.setDesk(location.origin); document.body.classList.add('desk'); document.title = 'X likes'; }
  if ('serviceWorker' in navigator && !DESK) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
      // Look for an update each time the app comes back to the front (home-screen apps rarely reload).
      addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(e => log('offline: ' + e.message));
    // When a new version takes over, reload once, unless a review is open (it updates next time instead).
    let had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // wait for the start screen to finish, so it isn't cut off (and it won't play again after the reload)
      if (had && !/^#\/r\//.test(location.hash)) Promise.resolve(window.__introDone).then(() => location.reload());
      had = true;
    });
  }
  // Android's Share › Quarry Go (manifest share_target) opens ./?url=…&text=…: keep the link, then show the Inbox
  const shared = new URLSearchParams(location.search);
  if (shared.has('url') || shared.has('text')) {
    const text = [shared.get('url'), shared.get('text'), shared.get('title')].filter(Boolean).join(' ');
    history.replaceState(null, '', location.pathname + '#/inbox');
    addLink(text).then(r => { toast(r === 'dup' ? 'Already in your inbox' : r ? 'Saved for Quarry' : 'No link to save'); route(); });
  } else
  route();
}
