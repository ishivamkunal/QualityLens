'use strict';

/**
 * viewport-settle.js — Confirm the browser's viewport matches the requested width,
 * then wait a brief settle period. Fail-open after 2s.
 */

async function waitForViewport(page, expectedWidth) {
  if (!expectedWidth) expectedWidth = 1440; // desktop default

  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const current = await page.evaluate(() => window.innerWidth).catch(() => 0);
    if (current === expectedWidth) break;
    await new Promise(r => setTimeout(r, 100));
  }

  // Brief settle
  await new Promise(r => setTimeout(r, 150));
}

module.exports = waitForViewport;
