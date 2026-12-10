// Sort: your X likes and reposts one at a time. Swipe right (or Keep) to keep, left (or Skip) to skip.
import * as Feel from './feel.js';
import { esc, statusLine, ago, pullToRefresh, REFRESH_ICON } from './ui.js';

const THRESHOLD = 120; // px of swipe that counts as a decision
const svg = (d, w = 2.4) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  bring: svg('<path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/>', 2),
  send: svg('<path d="M12 16V5"/><path d="M7 10l5-5 5 5"/><path d="M5 20h14"/>', 2),
  undo: svg('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>', 2.2),
  check: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 2.8),
  cross: svg('<path d="M6 6l12 12M18 6L6 18"/>', 2.8),
};

export function createSort(root, { phone, drive, toast }) {
  const history = [];   // this session's decisions, for Undo: {id, post}
  let busy = false, state = 'loading', mediaIx = 0, shownId = null, stageKey = '', dragging = false;
  const connect = () => { try { drive.signIn(); } catch (e) { toast(e.message); } };

  root.innerHTML = `
    <div class="so-top">
      <h1>Sort <small class="so-count" id="soCount"></small></h1>
      <label class="btn so-key" id="soBring" for="soPick" aria-label="Bring in" hidden>${I.bring}</label>
      <input type="file" id="soPick" accept=".json,application/json" multiple hidden>
      <button class="btn so-key so-upd" id="soUpd" aria-label="Check for updates" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v10"/><path d="M7.5 9.5L12 14l4.5-4.5"/><path d="M5 18.5h14"/></svg><span class="so-upd-t"></span></button>
      <button class="btn so-key" id="soRefresh" aria-label="Refresh">${REFRESH_ICON}</button>
      <button class="btn pri so-key" id="soSend" aria-label="Send" hidden>${I.send}<b id="soSendN"></b></button>
    </div>
    <div class="so-status" id="soStatus"></div>
    <div class="so-bar"><span id="soBar"></span></div>
    <div class="so-stage" id="soStage"></div>
    <div class="so-keys" id="soKeys">
      <button class="btn so-big so-skip" id="soSkip" aria-label="Skip">${I.cross}</button>
      <button class="btn so-key so-undo" id="soUndo" aria-label="Undo">${I.undo}</button>
      <button class="btn pri so-big so-keep" id="soKeep" aria-label="Keep">${I.check}</button>
    </div>`;
  const $ = id => root.querySelector('#' + id);
  // Without a Drive sign-in, likes come in and decisions go out as files through the Files app.
  const desk = () => !!(phone.isDesk && phone.isDesk());
  const byFile = () => !desk() && !(drive.configured && drive.configured() && drive.connected && drive.connected());
  const pick = () => $('soPick').click();
  $('soPick').onchange = async e => {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    try { const st = await phone.bringIn(files); const v = phone.current(); toast(st && st.same ? 'Already up to date' : v.queue.length ? `${v.queue.length} to sort` : 'Nothing new to sort'); }
    catch (err) { toast(err.message); }
    stageKey = ''; render();
  };
  // Send hands the file to the Share sheet: the Drive app's own upload (more reliable than Save to Files, which can hang) › Quarry Sync › phone › actions. (An iPhone
  // Shortcut can't do it in one tap: the Google Drive folders are greyed out in Shortcuts' folder picker.)
  const sendFile = () => share();
  async function share() {
    const out = phone.actionsFile(); if (!out) return;
    if (navigator.canShare && navigator.canShare({ files: [out.file] })) {
      toast('Tap Drive › Quarry Sync › phone › actions');
      try { await navigator.share({ files: [out.file] }); await phone.markSent(out); toast('Sent: your PC picks it up'); }
      catch (err) { if (err.name !== 'AbortError') toast(err.message); }
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(out.file); a.download = out.file.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000); await phone.markSent(out);
    }
    stageKey = ''; render();
  }
  $('soSend').onclick = () => { Feel.tap(); Feel.sound('key'); sendFile(); };
  $('soBring').addEventListener('click', () => { Feel.tap(); Feel.sound('key'); });

  function media(post, big) {
    const m = post.media || [], one = m[Math.min(mediaIx, m.length - 1)] || null;
    if (!one) return '<div class="so-nomedia">No picture</div>';
    const dots = m.length > 1 ? `<div class="so-dots">${m.map((_, i) => `<i class="${i === mediaIx ? 'on' : ''}"></i>`).join('')}</div>` : '';
    // behind the picture: a soft, blurred, darkened copy of it, so the card isn't empty dark around the video
    const still = one.type === 'photo' ? one.url : one.poster;
    const bg = still ? `<div class="so-bg" style="background-image:url('${esc(still)}')"></div>` : '';
    if (one.type === 'photo') return `${bg}<img class="so-media" alt="" src="${esc(one.url)}">${dots}`;
    return `${bg}<video class="so-media" src="${esc(one.url_phone || one.url)}" ${one.poster ? `poster="${esc(one.poster)}"` : ''} muted loop playsinline autoplay preload="auto"></video>${dots}`;
  }
  // the name and words sit on the bottom of the card, over a shade
  // where a post lives: X, or Instagram (from the X likes app's Instagram collection; its ids start "ig:")
  const isIG = post => /^ig:/.test(post.id || '') || /instagram\.com/.test(post.url || '');
  const siteName = post => isIG(post) ? 'Instagram' : 'X';
  const postUrl = post => isIG(post) ? (post.url || `https://www.instagram.com/p/${encodeURIComponent(String(post.id).slice(3))}/`)
    : `https://x.com/${encodeURIComponent(post.author || 'i')}/status/${encodeURIComponent(post.id)}`;
  function who(post) {
    const xUrl = postUrl(post);
    const name = post.author_name || post.author || '';
    return `<div class="so-shade"></div><div class="so-who"><div class="so-head"><div class="so-av">${esc((name[0] || '?').toUpperCase())}</div>
      <div class="so-author"><b>${esc(name)}</b><span>@${esc(post.author)}</span></div>
      <a class="so-onx" href="${esc(xUrl)}" target="_blank" rel="noreferrer">On ${siteName(post)} ↗</a></div>
      ${post.text ? `<div class="so-text">${esc(post.text)}</div>` : ''}</div>`;
  }
  // let go of a card's video properly (a removed video can keep holding one of iPhone's few video players)
  const release = el => { for (const v of el.querySelectorAll('video')) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch {} } };
  const FEEL = `<div class="so-dim"></div><div class="so-badge keep">${I.check}<em>KEEP</em></div><div class="so-badge skip">${I.cross}<em>SKIP</em></div>`;

  function message(title, body, button) {
    const k = 'msg:' + title; if (stageKey === k) return; stageKey = k;
    $('soStage').innerHTML = `<div class="so-msg"><h2>${esc(title)}</h2><p>${esc(body)}</p>${button ? `<button class="btn pri" id="soMsgBtn">${esc(button.label)}</button>` : ''}</div>`;
    if (button) $('soMsgBtn').onclick = button.run;
    $('soKeys').style.visibility = 'hidden';
  }

  function render() {
    if (!root.classList.contains('show')) return;
    const v = phone.current(), q = v.queue, st = v.xstatus || v.status;
    // all that's left, not just what's in the file: only the newest 500 travel, the rest wait on the PC
    const x = v.xstatus, total = x && Number.isFinite(x.left) ? Math.max(q.length, x.left - ((x.inFile || 0) - q.length)) : q.length;
    $('soCount').textContent = q.length ? `${total.toLocaleString()} left` : '';
    $('soCount').hidden = !q.length;
    $('soUndo').disabled = !history.length;
    const file = byFile(), unsent = phone.unsentCount ? phone.unsentCount() : 0;
    $('soBring').hidden = !file || !st; $('soRefresh').hidden = file;
    $('soRefresh').setAttribute('aria-label', desk() ? 'Get latest' : 'Refresh');
    $('soSend').hidden = !file || !unsent; $('soSendN').textContent = unsent; $('soSend').setAttribute('aria-label', `Send ${unsent}`);
    // how far through the pile: what's been sorted (and not sent yet, or this visit) against what's left
    const done = Math.max(unsent, history.length);
    $('soBar').style.width = (done + total ? Math.round(100 * done / (done + total)) : 0) + '%';
    statusLine($('soStatus'), v, phone, { signedOut: !file && !desk() && state === 'signedout', connect, x: true });
    $('soStatus').style.visibility = file && !st ? 'hidden' : '';
    if (desk() && !q.length) return message('All sorted', `Last looked for new likes ${ago(st && st.x_checked)}. The X likes app looks again at 8 am.`, { label: 'Get latest', run: getLatest });
    if (file && !st) return message('Bring in your likes', `In Files, open Quarry Sync › phone and pick “${phone.X_BUNDLE || 'X likes for phone.json'}”. The X likes app on your PC keeps it up to date.`, { label: 'Bring in', run: pick });
    if (file && !q.length && unsent) return message('All sorted', `Send your ${unsent} choices: save the file in Quarry Sync › phone › actions.`, { label: `Send ${unsent}`, run: sendFile });
    if (file && !q.length) return message('All sorted', `Bring in a newer file to see more. This one is from ${ago(st && st.written)}.`, { label: 'Bring in', run: pick });
    if (state === 'notsetup') return message('Google sign-in isn’t set up yet', 'Sort needs a Google sign-in for Quarry Go first.');
    if (state === 'signedout' && !v.status) return message('Connect Google Drive', 'Sort reads the X likes Quarry finds on your PC, through your Quarry Sync folder.', { label: 'Connect Google Drive', run: connect });
    if (state === 'loading' && !v.status) return message('Loading…', 'Checking your Quarry Sync folder.');
    if (state === 'nofolder') return message('Nothing from Quarry yet', 'Quarry hasn’t made the phone folder yet. Open Quarry on your PC and sync.');
    if (!q.length) return message('All sorted', `Last looked for new likes ${ago(st && st.x_checked)}.`);
    const post = q[0], next = q[1];
    if (post.id !== shownId) { mediaIx = 0; shownId = post.id; }
    // A background refresh mustn't rebuild the card under a finger or restart its video.
    const k = `${post.id}|${next ? next.id : ''}|${mediaIx}`;
    if (k === stageKey || dragging) return;
    stageKey = k;
    $('soKeys').style.visibility = 'visible';
    // The card underneath already holds the next post, loaded: when it comes up it's moved to the top as it
    // is, rather than built again, so its picture never blanks out for a moment (the flash between posts)
    const stage = $('soStage'), under = stage.querySelector('.so-card.under');
    const underHtml = next ? `<div class="so-card under" data-id="${esc(next.id)}">${media(next, false)}${who(next)}${FEEL}</div>` : '';
    if (under && under.dataset.id === String(post.id) && mediaIx === 0) {
      for (const el of [...stage.children]) if (el !== under) { release(el); el.remove(); }
      under.className = 'so-card top'; under.id = 'soCard'; under.removeAttribute('data-id'); under.style.cssText = ''; under.querySelector('.so-who').style.opacity = '';
      under.insertAdjacentHTML('beforebegin', underHtml);
    } else {
      release(stage);
      stage.innerHTML = underHtml + `<div class="so-card top" id="soCard">${media(post, true)}${who(post)}${FEEL}</div>`;
    }
    // "On X" opens the post in the X app (or x.com) to look at it there; nothing is changed on X
    const top = $('soCard'); top.querySelector('.so-who').id = 'soInfo'; top.querySelector('.so-onx').id = 'soOnX';
    top.querySelector('.so-who').addEventListener('pointerdown', e => { if (e.target.closest('.so-onx')) e.stopPropagation(); });
    $('soKeep').style.transform = $('soSkip').style.transform = '';
    top.querySelector('.so-onx').addEventListener('click', () => { Feel.tap(); Feel.sound('mouse'); });
    wire(top, post);
    startVideo($('soCard'), post);
    // the next post's video: use the hidden player that's been loading it, so nothing downloads twice
    let uv = stage.querySelector('.so-card.under video');
    const w = uv && warm.get(uv.getAttribute('src'));
    if (w && w.tagName === 'VIDEO') {
      warm.delete(uv.getAttribute('src')); w.className = 'so-media'; w.style.cssText = ''; w.loop = true; w.autoplay = true;
      if (uv.poster) w.poster = uv.poster; w.removeAttribute('aria-hidden'); uv.replaceWith(w); uv = w;
    }
    if (uv) { uv.muted = true; uv.playsInline = true; uv.play().catch(() => {}); }
    lookAhead(q.slice(2, 2 + AHEAD));
  }
  // Look-ahead: the 2 posts after the next one start downloading now, so they're already there when they come
  // up (pictures into the browser's cache; videos into hidden players handed to the card when it comes up).
  // Kept to 2: with the post on screen and the next one, that's at most four videos loaded at once.
  const AHEAD = 2, warm = new Map();   // url → hidden <video> or Image
  function lookAhead(posts) {
    const want = new Set();
    const src = m => m.type === 'photo' ? m.url : (m.url_phone || m.url);   // a smaller copy for the phone, when Quarry sends one
    for (const p of posts) { const m = (p.media || [])[0]; if (m && m.url) want.add(src(m)), m.poster && want.add(m.poster); }
    for (const [u, el] of warm) if (!want.has(u)) { if (el.tagName === 'VIDEO') { el.removeAttribute('src'); el.load(); el.remove(); } warm.delete(u); }
    for (const p of posts) {
      const m = (p.media || [])[0]; if (!m || !m.url) continue;
      for (const u of [m.poster, m.type === 'photo' ? m.url : null].filter(Boolean)) if (!warm.has(u)) { const i = new Image(); i.decoding = 'async'; i.src = u; warm.set(u, i); }
      if (m.type !== 'photo' && !warm.has(src(m))) {
        const v = document.createElement('video'); v.muted = true; v.defaultMuted = true; v.playsInline = true; v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.preload = 'auto'; v.src = src(m);
        v.style.cssText = 'position:fixed;width:2px;height:2px;left:-10px;top:0;opacity:0;pointer-events:none';
        v.setAttribute('aria-hidden', 'true'); document.body.append(v); v.load(); warm.set(src(m), v);
      }
    }
  }

  // iOS only autoplays a video that is muted as a property and started from script; a picture that
  // won't play gets a tap-to-play key, and one that can't load says so with a link to the post on X.
  function startVideo(card, post) {
    const v = card.querySelector('video'); if (!v) return;
    v.muted = true; v.defaultMuted = true; v.playsInline = true;
    const badge = (html, cls) => { card.querySelector('.so-vbadge')?.remove(); if (!html) return;
      const b = document.createElement('div'); b.className = 'so-vbadge ' + cls; b.innerHTML = html;
      b.addEventListener('pointerdown', e => e.stopPropagation()); card.append(b); return b; };
    // iPhone won't start videos on their own in Low Power Mode (or when it's short of power): then one tap plays
    // it, on this round key or anywhere on the card
    // Only a real "not allowed" shows the key: a play that's merely interrupted (the video was moved onto the
    // card, or is still loading) just tries again, which before showed the key even with autoplay allowed.
    let tries = 0;
    const key = () => { const b = badge('<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>', 'play'); if (b) { b.setAttribute('aria-label', 'Play'); b.onclick = () => { tries = 0; go(); }; } };
    const go = () => v.play().then(() => badge(''), e => {
      if (!card.isConnected) return;
      if (e && e.name === 'NotAllowedError' || ++tries > 4) return key();
      if (v.readyState >= 3) setTimeout(go, 150); else v.addEventListener('canplay', go, { once: true });
    });
    v.addEventListener('playing', () => badge(''));
    card._play = () => { tries = 0; go(); };
    // can't load: first fall back from the phone-sized copy to the full one, then say so
    const one = (post.media || [])[Math.min(mediaIx, (post.media || []).length - 1)] || {};
    const onErr = () => {
      if (one.url && v.currentSrc !== one.url && v.getAttribute('src') !== one.url) { v.src = one.url; tries = 0; go(); return; }
      v.removeEventListener('error', onErr);
      // a small code under the message says why (for sorting out problems): the error number and the address
      const why = v.error ? `error ${v.error.code}${v.error.message ? ' ' + v.error.message.slice(0, 40) : ''}` : 'no error code';
      let host = ''; try { const u = new URL(v.currentSrc || v.getAttribute('src') || ''); host = u.host + u.pathname.slice(-24); } catch {}
      badge(`Can't play this video here · <a href="${esc(postUrl(post))}" target="_blank" rel="noreferrer">Open on ${siteName(post)}</a><small style="display:block;opacity:.55;font-size:10px;margin-top:4px">${esc(why)} · ${esc(host)}</small>`, 'err');
    };
    v.addEventListener('error', onErr);
    go();
  }

  // The feel: the card follows the finger and leans from where you grabbed it (gently, at most 8°), lifting
  // a touch while held. Toward Keep, a soft glow rings the card and the ✓ badge grows in; toward Skip the
  // picture dims and the ✕ badge grows in; the matching key swells. The next card rises behind it.
  function pose(card, dx, dy, grabTop, held) {
    const w = card.offsetWidth || innerWidth, p = Math.max(-1, Math.min(1, dx / THRESHOLD)), a = Math.abs(p), e = a * a * (3 - 2 * a);
    const lean = (grabTop ? 1 : -1) * Math.max(-8, Math.min(8, dx / w * 14));
    card.style.transformOrigin = `50% ${grabTop ? '115%' : '-15%'}`;
    card.style.transform = dx || dy || held ? `translate(${dx}px,${dy}px) rotate(${lean.toFixed(2)}deg) scale(${held ? 1.02 : 1})` : '';
    card.style.boxShadow = p > 0 ? `0 18px 40px rgba(0,0,0,.5),0 0 0 ${(2 * e).toFixed(2)}px rgba(255,138,155,${(.9 * e).toFixed(2)}),0 0 ${(34 * e).toFixed(1)}px rgba(255,77,103,${(.45 * e).toFixed(2)})` : '';
    const bk = card.querySelector('.so-badge.keep'), bs = card.querySelector('.so-badge.skip'), ek = p > 0 ? e : 0, es = p < 0 ? e : 0;
    bk.style.opacity = ek; bk.style.transform = `scale(${.5 + .5 * ek}) rotate(${(1 - ek) * -30}deg)`;
    bs.style.opacity = es; bs.style.transform = `scale(${.5 + .5 * es}) rotate(${(1 - es) * 30}deg)`;
    card.querySelector('.so-dim').style.opacity = es;
    const u = $('soStage').querySelector('.so-card.under'), r = Math.min(1, Math.abs(dx) / w);
    if (u) { u.style.transform = `scale(${.94 + .06 * r}) translateY(${14 - 14 * r}px)`; u.style.opacity = .5 + .5 * r; u.querySelector('.so-who').style.opacity = r; }
    $('soKeep').style.transform = ek ? `scale(${1 + .14 * ek})` : ''; $('soSkip').style.transform = es ? `scale(${1 + .14 * es})` : '';
  }
  function wire(card, post) {
    let x0 = null, y0 = 0, dx = 0, dy = 0, moved = false, grabTop = true;
    card.onpointerdown = e => {
      if (busy) return; Feel.prime(); Feel.sound('mouse'); side = 0; dragging = true; x0 = e.clientX; y0 = e.clientY; dx = dy = 0; moved = false;
      const b = card.getBoundingClientRect(); grabTop = e.clientY < b.top + b.height / 2;
      card.getAnimations().forEach(a => a.cancel());
      card.setPointerCapture(e.pointerId); card.style.transition = 'none'; pose(card, 0, 0, grabTop, true);
    };
    let side = 0;
    card.onpointermove = e => {
      if (x0 === null) return; dx = e.clientX - x0; dy = (e.clientY - y0) * .25; if (Math.abs(dx) > 6) moved = true;
      pose(card, dx, dy, grabTop, true);
      const now = dx > THRESHOLD ? 1 : dx < -THRESHOLD ? -1 : 0;   // (crossing the keep/skip line: Android tap only; the sound is on pick-up)
      if (now !== side) { side = now; if (now) Feel.tap(); }
    };
    const end = () => {
      if (x0 === null) return; x0 = null; dragging = false;
      if (dx > THRESHOLD) keep(post, { dx, dy, grabTop });
      else if (dx < -THRESHOLD) skip(post, { dx, dy, grabTop });
      else {
        springBack(card, dx, dy, grabTop);
        const vid = card.querySelector('video');
        if (!moved && vid && vid.paused && card._play) card._play();   // a tap plays a video that wouldn't start on its own
        else if (!moved && (post.media || []).length > 1) { mediaIx = (mediaIx + 1) % post.media.length; render(); }
      }
      render();
    };
    card.onpointerup = end; card.onpointercancel = end;
  }
  // let go before the line: it springs back with a small wobble
  function springBack(card, dx, dy, grabTop) {
    const t0 = performance.now(), D = 600;
    const step = now => {
      if (dragging || !card.isConnected) return;
      const t = (now - t0) / 1000, k = Math.exp(-t * 7) * Math.cos(t * 11);
      if (now - t0 >= D) { pose(card, 0, 0, grabTop, false); card.style.transformOrigin = ''; return; }
      pose(card, dx * k, dy * k, grabTop, false); requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  // past the line (or a key): it carries on off the screen the way it was going, speeding up
  function flyOut(dir, from = null) {
    const c = $('soCard'); if (!c) return Promise.resolve();
    const f = from || { dx: 0, dy: 0, grabTop: true }, t0 = performance.now(), D = 280;
    return new Promise(res => {
      const step = now => {
        const k = Math.min(1, (now - t0) / D);
        if (c.isConnected) pose(c, f.dx + dir * (500 * k * k + 120 * k), f.dy + 10 * k, f.grabTop, false);
        if (k < 1) requestAnimationFrame(step); else res();
      };
      requestAnimationFrame(step);
    });
  }

  async function keep(post, from) {
    if (busy) return; busy = true; Feel.tap(); Feel.sound(from ? 'swipeKeep' : 'key');
    try {
      // Keep is one swipe: no folder or tags here. Filing goes in a separate library tagging tab.
      await flyOut(1, from);
      stageKey = '';   // only now: cleared earlier, a redraw during the fly-out rebuilt the old card in the middle (the flicker)
      await phone.act({ op: 'keep', id: post.id, folder: null, tags: [], post });
      history.push(post);
    } finally { busy = false; render(); }
  }
  async function skip(post, from) {
    if (busy) return; busy = true; Feel.tap(); Feel.sound(from ? 'swipeSkip' : 'key');
    try { await flyOut(-1, from); stageKey = ''; await phone.act({ op: 'skip', id: post.id, post }); history.push(post); }
    finally { busy = false; render(); }
  }
  $('soKeep').onclick = () => { const q = phone.current().queue; if (q[0]) keep(q[0]); };
  $('soSkip').onclick = () => { const q = phone.current().queue; if (q[0]) skip(q[0]); };
  $('soUndo').onclick = async () => { const post = history.pop(); if (post) { Feel.tap(); Feel.sound('mouse'); stageKey = ''; await phone.act({ op: 'undo', id: post.id, post }); render(); } };

  async function getLatest() {
    $('soRefresh').classList.add('spin');
    // a first look goes through every like and can take minutes: show what it finds as it goes
    const tick = setInterval(() => phone.deskLoad().then(() => render()).catch(() => {}), 6000);
    try {
      const r = await phone.deskFetch(); await phone.deskLoad();
      toast((r.new ? `${r.new} new to sort` : 'Nothing new') + (r.instagram ? ` (${r.instagram} from Instagram)` : '')
        + (r.walking ? ' · X stopped early: Get latest again later to carry on' : '')
        + (r.instagram_error ? ` · Instagram: ${r.instagram_error}` : ''));
    }
    catch (err) { toast(err.message); }
    finally { clearInterval(tick); $('soRefresh').classList.remove('spin'); stageKey = ''; render(); }
  }
  async function reload() {
    if (desk()) { try { await phone.deskLoad(); state = 'ok'; } catch (err) { toast(err.message); } stageKey = ''; render(); return; }
    if (byFile()) { if (phone.fileReady) await phone.fileReady(); state = 'file'; stageKey = ''; render(); return; }
    $('soRefresh').classList.add('spin');
    try {
      const r = await phone.refresh();
      state = !drive.configured() ? 'notsetup' : r.state;
      if (r.state === 'offline' && r.message) toast(r.message);
      stageKey = ''; render();
    } finally { $('soRefresh').classList.remove('spin'); }
  }
  $('soRefresh').onclick = () => desk() ? getLatest() : reload();
  pullToRefresh(root, null, reload);

  // At the desk: the X likes app's own updates (Check for updates; once one's downloaded, Restart to update)
  let upd = null;
  function showUpd(u) {
    upd = u; const b = $('soUpd'); b.hidden = !desk() || !u; if (!u) return;
    const ready = u.state === 'ready', busy = u.state === 'checking' || u.state === 'downloading';
    b.classList.toggle('pri', ready); b.classList.toggle('busy', busy); b.classList.toggle('wide', ready);
    b.querySelector('.so-upd-t').textContent = ready ? 'Restart to update' : '';
    b.setAttribute('aria-label', ready ? `Restart to update to build ${u.latest}` : busy ? 'Checking for updates' : 'Check for updates');
    b.title = `Build ${u.build || 'dev'}` + (ready ? ` · build ${u.latest} ready` : u.state === 'current' ? ' · the newest' : '');
  }
  async function pollUpd() { try { showUpd(await (await fetch('/api/update', { cache: 'no-store' })).json()); } catch {} }
  $('soUpd').onclick = async () => {
    Feel.sound('mouse');
    if (upd && upd.state === 'ready') {
      toast(`Restarting into build ${upd.latest}…`);
      const was = upd.build;
      try {
        const r = await fetch('/api/update/apply', { method: 'POST' });
        if (!r.ok) { const j = await r.json().catch(() => ({})); toast(`Couldn't restart: ${j.error || 'nothing to swap'}`); return; }
      } catch {}
      for (let i = 0; i < 60; i++) {   // the new build takes over the same address: wait for it, then reload into it
        await new Promise(r => setTimeout(r, 1000));
        try { const u = await (await fetch('/api/update', { cache: 'no-store' })).json(); if (u.build !== was) { location.reload(); return; } } catch {}
      }
      return;
    }
    showUpd({ ...(upd || {}), state: 'checking' });
    try {
      const u = await (await fetch('/api/update/check', { method: 'POST' })).json(); showUpd(u);
      toast(u.state === 'ready' ? `Build ${u.latest} is ready: Restart to update` : u.state === 'current' ? `You're on the newest build (${u.build})` : "Couldn't reach GitHub to check");
    } catch { pollUpd(); }
  };
  if (desk()) { pollUpd(); setInterval(pollUpd, 60000); }

  // At the desk: → keeps, ← skips, Ctrl+Z (or Backspace) undoes
  const onKey = e => {
    if (!root.classList.contains('show') || !desk() || e.target.closest('input,textarea')) return;
    const q = phone.current().queue;
    if (e.key === 'ArrowRight' && q[0]) { e.preventDefault(); keep(q[0]); }
    else if (e.key === 'ArrowLeft' && q[0]) { e.preventDefault(); skip(q[0]); }
    else if ((e.key === 'z' && (e.ctrlKey || e.metaKey)) || e.key === 'Backspace') { e.preventDefault(); $('soUndo').click(); }
  };
  addEventListener('keydown', onKey);
  const off = phone.onChange(render);
  return {
    async open() {
      root.classList.add('show'); stageKey = ''; await phone.init(); render();
      await reload();
    },
    close() { root.classList.remove('show'); for (const v of root.querySelectorAll('video')) v.pause(); },
    destroy() { off(); removeEventListener('keydown', onKey); },
  };
}
