// The X likes title card: after the hold on the logo key, the Quarry block sits whole under "X likes";
// a tap (which also lets iPhone play sound from then on) breaks its corner off like the start screen,
// and as the corner lands, X likes ripples open from the block.
import { drawIntro, markMiddle, REL, LANDS, SPIN } from './intro.js';
import * as Feel from './feel.js';
import * as phone from './phone.js';

export function showTitle(onGo) {
  document.getElementById('xTitle')?.remove();
  const el = document.createElement('div'); el.id = 'xTitle';
  el.innerHTML = `<canvas></canvas><div class="xt-glow"></div>
    <div class="xt-text"><h1>X likes</h1><p id="xtStats">&nbsp;</p></div><div class="xt-hint">TAP ANYWHERE TO START</div>`;
  document.body.append(el);
  const cv = el.querySelector('canvas'), c = cv.getContext('2d'), dpr = Math.min(3, devicePixelRatio || 1);
  const size = () => { cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; c.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size();
  const place = () => { const w = innerWidth, h = innerHeight, s = Math.min(w, h) * 0.085; return { s, ox: w / 2 - s * 0.3, oy: h * 0.36, stay: true }; };
  const draw = t => drawIntro(c, innerWidth, innerHeight, t, null, null, place());
  draw(SPIN + 0.05);                                   // whole, at rest
  const txt = el.querySelector('.xt-text'); txt.style.top = (innerHeight * 0.36 + place().s * 2.9) + 'px';
  phone.init().then(() => {
    try { const v = phone.current(), n = phone.unsentCount ? phone.unsentCount() : 0;
      el.querySelector('#xtStats').textContent = v.queue.length ? `${v.queue.length} to sort${n ? ` · ${n} waiting to send` : ''}` : (n ? `${n} waiting to send` : 'Bring in a file to start'); } catch {}
  }).catch(() => {});
  requestAnimationFrame(() => el.classList.add('show'));
  let went = false, pressed = false;
  // only a tap that starts on the card counts (the finger that held the logo key lifts over it first)
  el.addEventListener('pointerdown', () => { pressed = true; });
  el.addEventListener('click', () => {
    if (went || !pressed) return; went = true;
    Feel.prime(); Feel.sound('key');                   // the knock (and this tap unlocks sound)
    el.classList.add('going');
    const t0 = performance.now(), from = REL - 0.02, D = LANDS + 0.35 - from;
    let started = false;
    const step = now => {
      const t = from + (now - t0) / 1000; draw(Math.min(t, from + D));
      if (!started && t >= LANDS - 0.02) {             // the corner lands: open X likes from the block
        started = true; Feel.sound('open');
        const [x, y] = markMiddle(innerWidth, innerHeight, place());
        Promise.resolve(onGo(x, y)).then(() => el.remove());
      }
      if (t < from + D && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  return el;
}
