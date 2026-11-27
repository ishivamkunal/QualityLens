// Small visual helpers: the score ring shown when a scan completes, and a
// count-up for its number. Both respect prefers-reduced-motion.

import { reducedMotion, tone, esc } from './lib.js';

const RING_COLOR = { good: 'var(--good)', warn: 'var(--warn)', bad: 'var(--bad)', muted: 'var(--dim)' };

export function scoreRing(score, { size = '', label = 'Quality' } = {}) {
  const r = 84;
  const c = 2 * Math.PI * r;
  const value = typeof score === 'number' ? score : 0;
  return `<div class="score-ring ${size}" data-score="${value}">
    <svg viewBox="0 0 200 200" aria-hidden="true">
      <circle class="track" cx="100" cy="100" r="${r}" fill="none" stroke-width="10"/>
      <circle class="arc" cx="100" cy="100" r="${r}" fill="none" stroke="${RING_COLOR[tone(score)]}" stroke-width="10" stroke-linecap="round"
        stroke-dasharray="${c}" stroke-dashoffset="${c}" data-target="${c * (1 - value / 100)}"/>
    </svg>
    <div class="center"><div><div class="num" data-count="${typeof score === 'number' ? value : ''}">${typeof score === 'number' ? 0 : '—'}</div><div class="lbl">${esc(label)}</div></div></div>
  </div>`;
}

/** Fill every ring and counter inside root. */
export function animateIn(root) {
  requestAnimationFrame(() => {
    root.querySelectorAll('.score-ring .arc').forEach((arc) => { arc.style.strokeDashoffset = arc.dataset.target; });
    root.querySelectorAll('[data-count]').forEach((el) => countUp(el, Number(el.dataset.count)));
  });
}

export function countUp(el, to, ms = 550) {
  if (el.dataset.count === '' || !Number.isFinite(to)) return;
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
}
