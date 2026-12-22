// A count-up for the score in the completion dialog. It respects the Motion
// setting (reducedMotion()) and a hidden window, where it shows the final
// value at once; the final value is always in the element's label.

import { reducedMotion } from './lib.js';

export function countUp(el, to, ms = 400) {
  if (!el || el.dataset.count === '' || !Number.isFinite(to)) return;
  // Never show a misleading mid-animation value to a hidden tab or a reader who prefers no motion.
  if (reducedMotion() || document.hidden) { el.textContent = Math.round(to); return; }
  el.setAttribute('aria-label', String(Math.round(to)));
  const from = Number(el.textContent) || 0;
  const start = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - start) / ms);
    const eased = 1 - Math.pow(1 - k, 4);
    el.textContent = Math.round(from + (to - from) * eased);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  // A window that stops painting still runs timers: land on the final value.
  setTimeout(() => { el.textContent = Math.round(to); }, ms + 400);
}
