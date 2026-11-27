'use strict';

/**
 * capture.cjs — capture a page the way QualityLens does, optionally after a
 * scripted mutation, and compare two captures with the shipped rules.
 *
 * Uses the product's own pieces, not copies: preparePage (the stabiliser the
 * visual and scan engines share), the element-map collector, the native diff
 * with the shipped strict profile, and the root-cause engine. What this does
 * NOT exercise is BackstopJS orchestration; e2e.cjs covers that path.
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { preparePage } = require('../../engines/visual/runtime/prepare-page');
const { collectInPage } = require('../../engines/visual/runtime/element-map');
const { runNative, nativeBinary } = require('../../engines/native/qlens');
const { VISUAL_SENSITIVITY } = require('../../studio/config-generator');

const VIEWPORT = { label: 'desktop', width: 1440, height: 900 };
const STRICT = { ...VISUAL_SENSITIVITY.strict, heatmap: false };
const FLAKE = { mode: 'pixel', maxMismatch: 0, minTileSSIM: -1, heatmap: false };

let browser = null;
async function getBrowser() {
  if (!browser) browser = await chromium.launch({ args: ['--hide-scrollbars'] });
  return browser;
}
async function closeBrowser() { if (browser) await browser.close(); browser = null; }

/**
 * @param {string} url
 * @param {string} file          PNG output path
 * @param {{mutate?: Function, mutateArg?: any, viewport?: object, before?: Function}} opts
 * @returns {{file, map, mutation, ms}}
 */
async function capture(url, file, opts = {}) {
  const started = Date.now();
  const b = await getBrowser();
  const viewport = opts.viewport || VIEWPORT;
  const context = await b.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1, ignoreHTTPSErrors: true, bypassCSP: true });
  const page = await context.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (opts.before) await opts.before(page);
    await preparePage(page, { label: 'validation', url }, viewport, {}, { clearedGateHosts: new Set() });
    let mutation = null;
    if (opts.mutate) {
      mutation = await page.evaluate(opts.mutate, opts.mutateArg ?? null);
      await page.waitForTimeout(250);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    const map = await page.evaluate(collectInPage, 4000);
    const extracted = opts.extract ? await page.evaluate(opts.extract) : undefined;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await page.screenshot({ path: file, fullPage: true, animations: 'disabled', timeout: 30000 });
    return { file, map, mutation, extracted, ms: Date.now() - started };
  } finally {
    await context.close();
  }
}

/** Diff many pairs with one native call. pairs: [{reference, test, options?}] */
async function diffMany(pairs, options = STRICT) {
  if (!nativeBinary()) throw new Error('Build the native engine first (npm run native:install)');
  if (!pairs.length) return [];
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'ql-val-'));
  const input = path.join(dir, 'pairs.json');
  fs.writeFileSync(input, JSON.stringify(pairs.map((p) => ({ reference: p.reference, test: p.test, options: p.options || options }))));
  const { result } = await runNative(['diff-batch', input], { timeoutMs: 900000 });
  fs.rmSync(dir, { recursive: true, force: true });
  return result.results;
}

module.exports = { capture, diffMany, closeBrowser, VIEWPORT, STRICT, FLAKE };
