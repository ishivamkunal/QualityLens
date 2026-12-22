// Motion helpers on the Web Animations API, using the tokens in app.css.
//
// Rules every helper keeps:
// - Motion only decorates a change that has already happened. Callers update
//   the DOM, data and focus first; nothing waits for an animation to finish
//   before the app is usable, and nothing breaks if it never runs.
// - Each helper does nothing (or the plainest fade) when the engine cannot
//   animate, the window is hidden, or motion is reduced.
// - Only transform and opacity move, so the compositor does the work.

import { reducedMotion } from './lib.js';
import { durationMs } from './pure.js';

/** A motion token from app.css: '--dur-*' as milliseconds, '--ease-*' as a timing function. */
export function token(name) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (name.startsWith('--dur')) return durationMs(raw);
  return raw || 'ease';
}

/** 1 when movement is allowed, 0 when motion is reduced (movement becomes a fade). */
export const moveScale = () => (reducedMotion() ? 0 : 1);

function canAnimate(el) {
  return !!el && typeof el.animate === 'function' && !document.hidden && el.isConnected;
}

/**
 * Plays keyframes on el. Returns a promise that resolves when it ends, is
 * cancelled, or could not run — never rejects, so callers may await it.
 */
export function play(el, keyframes, { dur = '--dur-base', ease = '--ease-enter', delay = 0, fill = 'none' } = {}) {
  const ms = typeof dur === 'number' ? dur : token(dur);
  if (!canAnimate(el) || ms <= 0) return Promise.resolve(null);
  try {
    const anim = el.animate(keyframes, { duration: ms, easing: ease.startsWith('--') ? token(ease) : ease, delay, fill });
    // A window that is covered or minimised can stop painting frames while
    // its timers keep running; an animation would then wait at its first
    // frame (for a fade-in, invisible). Timers still fire, so land it.
    const guard = setTimeout(() => { try { if (anim.playState !== 'finished') anim.finish(); } catch (_) { /* cancelled */ } }, ms + delay + 400);
    return anim.finished.then(() => anim, () => null).finally(() => clearTimeout(guard));
  } catch (_) {
    return Promise.resolve(null);
  }
}

/** Fades el in, rising `rise` px when movement is allowed. */
export function enter(el, { dur = '--dur-base', rise = 0, scale = 1, delay = 0 } = {}) {
  const m = moveScale();
  const from = { opacity: 0 };
  if (m && (rise || scale !== 1)) from.transform = `translateY(${rise}px) scale(${scale})`;
  const to = { opacity: 1 };
  if (from.transform) to.transform = 'none';
  return play(el, [from, to], { dur, ease: '--ease-enter', delay, fill: 'backwards' });
}

/** Fades el out (and holds it hidden). The caller removes or hides it after. */
export function exit(el, { dur = '--dur-fast' } = {}) {
  return play(el, [{ opacity: 1 }, { opacity: 0 }], { dur, ease: '--ease-exit', fill: 'forwards' });
}

/**
 * A short tint on a value that just changed, fading back to nothing. Colour
 * only, no movement; off under reduced motion, where the change itself is
 * the signal.
 */
export function tint(el, { color = 'color-mix(in srgb, var(--accent) 16%, transparent)', dur = 700 } = {}) {
  if (reducedMotion()) return Promise.resolve(null);
  const resolved = resolveColor(el, color);
  return play(el, [{ backgroundColor: resolved }, { backgroundColor: 'transparent' }], { dur, ease: '--ease-exit' });
}

// WAAPI needs a concrete colour, not color-mix() with custom properties.
function resolveColor(el, color) {
  const probe = document.createElement('span');
  probe.style.cssText = `position:absolute;visibility:hidden;background-color:${color}`;
  (el.parentElement || document.body).append(probe);
  const value = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return value || 'transparent';
}

/**
 * FLIP: records where keyed elements are, runs mutate() (which may replace
 * them with innerHTML), then slides each surviving element from its old
 * position to its new one. keyOf(el) names an element across the re-render.
 * Elements far off screen are skipped, and at most `limit` move.
 */
export function flip(container, selector, keyOf, mutate, { limit = 24 } = {}) {
  const before = new Map();
  const view = window.innerHeight || 800;
  if (container && !reducedMotion() && !document.hidden) {
    for (const el of container.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (r.bottom < -view || r.top > view * 2) continue;
      before.set(keyOf(el), r);
    }
  }
  mutate();
  if (!before.size || !container) return;
  const moves = [];
  for (const el of container.querySelectorAll(selector)) {
    const first = before.get(keyOf(el));
    if (!first) continue;
    const last = el.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    moves.push([el, dx, dy]);
    if (moves.length >= limit) break;
  }
  // All reads above, all writes below: one layout pass.
  for (const [el, dx, dy] of moves) {
    play(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { dur: '--dur-base', ease: '--ease-standard' });
  }
}

/**
 * Runs update() inside a same-document View Transition when the engine has
 * one and motion is not reduced; otherwise runs it directly. update may be
 * async. Always resolves after the DOM is updated.
 */
export function viewTransition(update) {
  if (reducedMotion() || document.hidden || typeof document.startViewTransition !== 'function') return Promise.resolve().then(update);
  try {
    const t = document.startViewTransition(update);
    t.finished.catch(() => {}); // a transition skipped by a newer one is not an error
    t.ready.catch(() => {});
    return t.updateCallbackDone;
  } catch (_) {
    return Promise.resolve().then(update);
  }
}

/** Draws an SVG path or polyline from its start, once. Reduced motion: a fade. */
export function drawLine(path) {
  if (!path || typeof path.getTotalLength !== 'function') return Promise.resolve(null);
  if (reducedMotion()) return enter(path, { dur: '--dur-fast' });
  let len = 0;
  try { len = path.getTotalLength(); } catch (_) { return Promise.resolve(null); }
  if (!(len > 0)) return Promise.resolve(null);
  path.style.strokeDasharray = `${len}`;
  return play(path, [{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { dur: '--dur-draw', ease: '--ease-standard' })
    .then((a) => { path.style.strokeDasharray = ''; return a; });
}
