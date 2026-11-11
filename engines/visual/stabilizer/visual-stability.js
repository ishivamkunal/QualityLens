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
  const quietMs = Number(DEFAULTS.domQuietMs) || Number(vs.pollIntervalMs) * 2;
  const capMs = Math.max(quietMs + 200, Number(DEFAULTS.domQuietCapMs) || Number(vs.timeoutMs) + 1000);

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

  // Two full-width bands (top of the viewport and its lower part) catch hero
  // carousels and late-rendering content that a small corner sample misses.
  const size = (typeof page.viewportSize === 'function' && page.viewportSize()) || {};
  const width = Math.max(200, Math.min(size.width || 1280, 1920));
  const height = Math.max(200, size.height || 800);
  const bandHeight = Math.min(160, Math.floor(height / 3));
  const bands = [
    { x: 0, y: 0, width, height: bandHeight },
    { x: 0, y: Math.max(0, Math.floor(height * 0.6)), width, height: bandHeight },
  ];
  const shootBands = async () => {
    const shots = [];
    for (const clip of bands) {
      let timer;
      shots.push(await Promise.race([
        page.screenshot({ clip, animations: 'disabled', caret: 'hide' }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('band screenshot timed out')), 4000); }),
      ]).finally(() => clearTimeout(timer)));
    }
    return shots;
  };

  while (Date.now() - start < timeoutMs && Date.now() - start < hardCapMs) {
    let shot;
    try {
      shot = await shootBands();
    } catch (_) { break; }

    if (previous) {
      const diff = Math.max(...shot.map((band, i) => approximateDiffPercent(previous[i], band)));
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
module.exports.approximateDiffPercent = approximateDiffPercent;
