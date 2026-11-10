'use strict';

/**
 * font-readiness.js — Wait for web fonts to load before screenshot.
 * Uses a 2s fail-open timeout so a hung font server never blocks capture.
 */

const { DEFAULTS } = require('./defaults');

async function waitForFonts(page) {
  await page.evaluate((timeoutMs) => {
    return Promise.race([
      (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve(),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }, DEFAULTS.fontTimeoutMs);
}

module.exports = waitForFonts;
