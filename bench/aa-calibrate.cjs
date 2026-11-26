'use strict';

/**
 * aa-calibrate.cjs — decide the anti-aliasing default from real captures.
 *
 * For each page it takes:
 *   base     the page as served
 *   same     a second capture in a fresh browser (should pass)
 *   noise    a fresh browser with LCD text off, the kind of rendering
 *            difference a different machine or GPU produces (should pass)
 *   text / colour / hidden / shift   one real change each (should fail)
 *
 * Every variant is compared with the base by the native engine at the
 * thresholds the product uses, once with ignoreAntialiasing off and once on.
 * A false positive is a "should pass" that fails; a false negative is a real
 * change that passes.
 *
 *   node bench/aa-calibrate.cjs [--out bench/results/aa-calibration.json] [url ...]
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const { runNative, nativeBinary } = require('../engines/native/qlens');

const DEFAULT_URLS = [
  'https://books.toscrape.com/',
  'https://books.toscrape.com/catalogue/page-2.html',
  'https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html',
  'https://quotes.toscrape.com/',
  'https://quotes.toscrape.com/tag/love/',
  'https://example.com/',
];

const CHANGES = {
  text: () => {
    const el = document.querySelector('h1, h2, h3, p');
    if (el) el.textContent = `${el.textContent.trim()} (changed)`;
  },
  colour: () => {
    const el = document.querySelector('a, button, .btn');
    if (el) el.style.setProperty('color', '#d0006f', 'important');
  },
  hidden: () => {
    const el = document.querySelector('img, .quote, article, p');
    if (el) el.style.setProperty('visibility', 'hidden', 'important');
  },
  shift: () => {
    document.body.style.setProperty('padding-top', '12px', 'important');
  },
};

const VIEWPORT = { width: 1280, height: 900 };

async function capture(url, file, { args = [], change } = {}) {
  const browser = await chromium.launch({ args });
  try {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' });
    if (change) await page.evaluate(change);
    await page.evaluate(() => document.fonts && document.fonts.ready);
    await page.waitForTimeout(300);
    await page.screenshot({ path: file, fullPage: true });
  } finally {
    await browser.close();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const outIdx = argv.indexOf('--out');
  const out = outIdx >= 0 ? argv.splice(outIdx, 2)[1] : path.join('bench', 'results', 'aa-calibration.json');
  const urls = argv.length ? argv : DEFAULT_URLS;
  if (!nativeBinary()) throw new Error('Build the native engine first: npm run native:build');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-aa-'));
  const pairs = [];
  for (const [i, url] of urls.entries()) {
    const shot = (name) => path.join(dir, `${i}-${name}.png`);
    process.stdout.write(`capturing ${url} `);
    try {
      await capture(url, shot('base'));
      await capture(url, shot('same'));
      await capture(url, shot('noise'), { args: ['--disable-lcd-text', '--disable-font-subpixel-positioning'] });
      for (const [name, change] of Object.entries(CHANGES)) await capture(url, shot(name), { change });
    } catch (e) {
      console.log(`skipped (${e.message.split('\n')[0]})`);
      continue;
    }
    console.log('ok');
    for (const variant of ['same', 'noise', ...Object.keys(CHANGES)]) {
      pairs.push({ url, variant, expect: variant === 'same' || variant === 'noise' ? 'pass' : 'fail', reference: shot('base'), test: shot(variant) });
    }
  }

  const settings = [];
  for (const maxMismatch of [0.1, 1]) {
    for (const ignoreAntialiasing of [false, true]) settings.push({ mode: 'pixel', maxMismatch, ignoreAntialiasing, heatmap: false });
  }

  const rows = [];
  for (const options of settings) {
    const input = path.join(dir, 'batch.json');
    fs.writeFileSync(input, JSON.stringify(pairs.map((p) => ({ reference: p.reference, test: p.test, options }))));
    const { result } = await runNative(['diff-batch', input], { timeoutMs: 600000 });
    const results = (result && result.results) || [];
    let fp = 0; let fn = 0;
    const detail = pairs.map((p, i) => {
      const r = results[i] || {};
      const status = r.status || 'error';
      if (p.expect === 'pass' && status !== 'pass') fp += 1;
      if (p.expect === 'fail' && status === 'pass') fn += 1;
      const d = r.diff || {};
      const regions = d.regions || [];
      return {
        url: p.url, variant: p.variant, expect: p.expect, status,
        mismatch: d.misMatchPercentage, antialiasedPixels: d.antialiasedPixels, changedPixels: d.changedPixels,
        worstTileSSIM: d.worstTileSSIM, regions: regions.length,
        worstRegionSsim: regions.length ? Math.min(...regions.map((g) => g.worstSsim)) : 1,
        maxSolidRegion: regions.length ? Math.max(...regions.map((g) => g.changedPixels - g.antialiasedPixels)) : 0,
      };
    });
    rows.push({ options, falsePositives: fp, falseNegatives: fn, shouldPass: pairs.filter((p) => p.expect === 'pass').length, shouldFail: pairs.filter((p) => p.expect === 'fail').length, detail });
  }

  console.log('\nthreshold  ignoreAA  false+  false-');
  for (const r of rows) console.log(`${String(r.options.maxMismatch).padEnd(10)} ${String(r.options.ignoreAntialiasing).padEnd(9)} ${`${r.falsePositives}/${r.shouldPass}`.padEnd(7)} ${r.falseNegatives}/${r.shouldFail}`);

  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ measuredAt: new Date().toISOString(), viewport: VIEWPORT, urls, rows }, null, 2));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nwrote ${out}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
