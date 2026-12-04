// QualityLens does not hide that it is automated (SECURITY.md, TERMS.md).
// A bot wall is reported as "not tested"; it is never evaded. These tests
// keep it that way: a removed stealth patch must not come back quietly.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SHIPPED = ['cli.js', 'studio', 'engines', 'utils', 'platform', 'src', 'forks/backstopjs/core', 'scripts'];
const EVASION = [
  /AutomationControlled/,                       // hides navigator.webdriver
  /defineProperty\([^)]*['"]webdriver['"]/,     // lies about navigator.webdriver
  /\[\s*['"]webdriver['"]\s*,\s*false\s*\]/,
  /stealth-patch/,
  /puppeteer-extra|playwright-extra|stealth-plugin/,
];

function* files(p) {
  const full = path.join(ROOT, p);
  if (!fs.existsSync(full)) return;
  if (fs.statSync(full).isFile()) { yield full; return; }
  for (const e of fs.readdirSync(full, {withFileTypes: true})) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const rel = path.join(p, e.name);
    if (e.isDirectory()) yield* files(rel);
    else if (/\.(c?js|mjs|ts)$/.test(e.name)) yield path.join(ROOT, rel);
  }
}

test('no shipped code hides automation or patches browsers to evade bot detection', () => {
  const hits = [];
  for (const dir of SHIPPED) for (const f of files(dir)) {
    if (f === __filename) continue;
    const src = fs.readFileSync(f, 'utf8');
    for (const re of EVASION) if (re.test(src)) hits.push(`${path.relative(ROOT, f)}: ${re}`);
  }
  assert.deepEqual(hits, []);
});

test('the CLI does not inject code into child processes through NODE_OPTIONS', () => {
  for (const f of ['cli.js', 'studio/server.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, f), 'utf8'), /NODE_OPTIONS\s*=/, f);
  }
  assert.equal(require(path.join(ROOT, 'package.json')).scripts.postinstall, undefined);
});

test('a page loaded with the QualityLens profile sees navigator.webdriver === true', {timeout: 60000}, async () => {
  const {chromium} = require('playwright');
  const profile = require('../utils/browser-profile');
  const {launchArgs} = require('../engines/scan/page-scanner');
  const browser = await chromium.launch(profile.launchOptions({args: launchArgs || []}));
  try {
    const context = await browser.newContext(profile.contextOptions());
    await profile.prepareContext(context);
    const page = await context.newPage();
    await page.setContent('<p>x</p>');
    assert.equal(await page.evaluate(() => navigator.webdriver), true);
    assert.doesNotMatch(await page.evaluate(() => navigator.userAgent), /Headless/);
  } finally { await browser.close(); }
});
