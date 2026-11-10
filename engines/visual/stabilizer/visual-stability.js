'use strict';

/**
 * visual-stability.js — "Is the page still moving?"
 *
 * Two signals combined:
 *   1. DOM-quiet (MutationObserver) — checks if DOM structure stopped changing.
 *   2. Pixel poll — repeated top/bottom band screenshots, byte-diff comparison.
 *
 * The page is "stable" only when both signals pass their thresholds.
 * Both are fail-open — if the page never settles, capture proceeds anyway.
 */

const { DEFAULTS } = require('./defaults');
const log = require('../../../utils/logger');

async function waitForStability(page) {
  const vs = DEFAULTS.visualStability;
  const started = Date.now();

  // Signal 1: DOM quiet
  const domSettled = await waitForDomQuiet(page, vs);

  // Signal 2: Pixel stability poll
  const pixelStable = await waitForPixelStability(page, vs);

  const elapsed = Date.now() - started;
  log.debug(`Stability: DOM=${domSettled ? 'settled' : 'timeout'} Pixel=${pixelStable ? 'stable' : 'timeout'} (${elapsed}ms)`);
  return {domSettled,pixelStable,elapsedMs:elapsed};
}

// ── Signal 1: DOM-quiet via MutationObserver ────────────────────────────────────

async function waitForDomQuiet(page, vs) {
  const quietMs = Number(vs.pollIntervalMs) * 2; // ~500ms by default
  const capMs = Number(vs.timeoutMs) + 1000;     // ~3s by default

  try {
    return await page.evaluate(({ quiet, cap }) => new Promise((resolve) => {
      let last = Date.now();
      let obs;
      try {
        obs = new MutationObserver(() => { last = Date.now(); });
        obs.observe(document.documentElement, {
          subtree: true, childList: true, attributes: true,
        });
      } catch (_) { resolve(false); return; }

      const begin = Date.now();
      const iv = setInterval(() => {
        const now = Date.now();
        if (now - last >= quiet || now - begin >= cap) {
          clearInterval(iv);
          try { obs.disconnect(); } catch (_) { /* ignore */ }
          resolve(now - last >= quiet);
        }
      }, 100);
    }), { quiet: quietMs, cap: capMs });
  } catch (_) { return false; }
}

// ── Signal 2: Pixel poll (Percy-style) ──────────────────────────────────────────

async function waitForPixelStability(page, vs) {
  const pollIntervalMs = Number(vs.pollIntervalMs) || 250;
  const thresholdPct = Number(vs.pixelDiffThresholdPct) || 0.5;
  const requiredStableFrames = Number(vs.requiredStableFrames) || 2;
  const timeoutMs = Number(vs.timeoutMs) || 2000;
  const hardCapMs = timeoutMs + 5000; // hard wall-clock cap

  let previous = null;
  let stableFrames = 0;
  const start = Date.now();

  while (Date.now() - start < timeoutMs && Date.now() - start < hardCapMs) {
    let shot;
    try {
      shot = await page.screenshot({
        clip: { x: 0, y: 0, width: 200, height: 100 },
      });
    } catch (_) { break; }

    if (previous) {
      const diff = approximateDiffPercent(previous, shot);
      if (diff < thresholdPct) {
        stableFrames += 1;
        if (stableFrames >= requiredStableFrames) return true;
      } else {
        stableFrames = 0;
      }
    }
    previous = shot;
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  return false; // timed out — fail-open
}

// ── Byte-diff heuristic (no PNG decoding) ────────────────────────────────────────

function approximateDiffPercent(a, b) {
  if (!a || !b) return 100;
  if (a.length === 0 && b.length === 0) return 0;

  const lenDelta = Math.abs(a.length - b.length) / Math.max(a.length, b.length);
  const sampleCount = Math.min(a.length, b.length);
  const stride = Math.max(1, Math.floor(sampleCount / 2048));
  let diffBytes = 0;
  let sampled = 0;

  for (let i = 0; i < sampleCount; i += stride) {
    if (a[i] !== b[i]) diffBytes += 1;
    sampled += 1;
  }

  const byteDelta = sampled ? diffBytes / sampled : 0;
  return Math.max(lenDelta, byteDelta) * 100;
}

module.exports = waitForStability;
