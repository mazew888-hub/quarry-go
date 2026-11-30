import { prime, tap } from './feel.js';
// Dev lab: X likes and Tag, kept out of the way on other people's phones. There's no way in from
// Settings: hold the Quarry logo key for 3 seconds and they open. Unlocked until the app closes.
export const HOLD_MS = 3000;
// Tests on this machine (localhost only) may start unlocked; the real site never can.
let unlocked = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && localStorage.getItem('qg_devlab_test') === '1';
export const isUnlocked = () => unlocked;
export const lock = () => { unlocked = false; };
export function unlock() { unlocked = true; }

// Holding a key: fires after HOLD_MS without moving off it, and swallows the tap that ends the hold.
export function holdToOpen(el, onHold) {
  // hold: once it's long enough it opens right away, finger still down (the X likes title card's tap is what
  // unlocks sound, so there's no need to wait for the release). Only lifting the finger or sliding it well off
  // stops the hold: iPhone sends "cancel" and "leave" during a long press of its own accord, and stopping on
  // those made the hold hit and miss.
  let timer = null, held = false, x0 = 0, y0 = 0;
  const stop = () => { clearTimeout(timer); timer = null; removeEventListener('pointermove', move); };
  const move = e => { if (Math.hypot(e.clientX - x0, e.clientY - y0) > 24) stop(); };
  el.addEventListener('pointerdown', e => {
    prime(); held = false; stop(); x0 = e.clientX; y0 = e.clientY; addEventListener('pointermove', move);
    timer = setTimeout(() => { held = true; stop(); tap(); onHold(); }, HOLD_MS);
  });
  addEventListener('pointerup', stop);
  el.addEventListener('contextmenu', e => e.preventDefault());
  el.addEventListener('click', e => { if (held) { held = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
}
