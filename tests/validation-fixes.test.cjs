'use strict';

// Regression tests for the defects the validation study (validation/) found
// and fixed. Each names the measurement that exposed it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const https = require('node:https');
const { execFileSync } = require('node:child_process');
const { PNG } = require('pngjs');
const { buildFindings, scoreRun } = require('../engines/report/insights');
const { resolveUrl } = require('../engines/link/validator');
const { comparePixels } = require('../forks/backstopjs/core/qualitylens/compare');

// W3C ACT cases: axe's "needs review" results carried 12 points of recall.
test('accessibility results axe cannot decide become minor "check by hand" findings that do not move the score', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-review-'));
  const runDir = path.join(dir, '20261127-120000');
  fs.mkdirSync(runDir, { recursive: true });
  const write = (name, data) => fs.writeFileSync(path.join(runDir, name), JSON.stringify(data));
  write('run-plan.json', { pages: [{ label: 'home', url: 'https://shop.test/' }], viewports: [{ label: 'desktop' }] });
  const page = { pageUrl: 'https://shop.test/', pageLabel: 'home', devices: ['desktop'], nodeCount: 1, nodes: [{ target: 'video' }] };
  try {
    write('a11y-results.json', { violations: [], needsReview: [] });
    const before = scoreRun(runDir).score;
    write('a11y-results.json', { violations: [], needsReview: [{ id: 'video-caption', help: 'Videos must have captions', description: 'Ensure video elements have captions.', wcag: ['1.2.2'], pages: [page] }] });
    const { findings } = buildFindings(runDir, '/r');
    const f = findings.find((x) => x.ruleId === 'review:video-caption');
    assert.ok(f, 'the needs-review result is surfaced');
    assert.equal(f.severity, 'minor');
    assert.equal(f.review, true);
    assert.match(f.title, /^Check by hand: /);
    assert.equal(scoreRun(runDir).score, before, 'unconfirmed items do not change the score');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

function blank(w, h) {
  const png = new PNG({ width: w, height: h });
  png.data.fill(255);
  return png;
}

// Fault injection: a 1-line text change on a long page is under 1 % of its
// pixels, so the percentage threshold alone passed it.
test('the absolute changed-pixel floor fails a small change the percentage passes (JS engine, parity with native)', () => {
  const a = blank(200, 2000);
  const b = blank(200, 2000);
  for (let x = 10; x < 30; x++) for (let y = 10; y < 12; y++) { const i = (y * 200 + x) * 4; b.data[i] = b.data[i + 1] = b.data[i + 2] = 0; }
  const base = { mode: 'pixel', maxMismatch: 0.01, minTileSSIM: -1, heatmap: false };
  assert.equal(comparePixels(a, b, base).status, 'pass', '40 px is 0.01 % of the page');
  const floored = comparePixels(a, b, { ...base, maxChangedPixels: 7 });
  assert.equal(floored.status, 'fail');
  assert.equal(floored.diff.thresholds.maxChangedPixels, 7);
  assert.equal(comparePixels(a, a, { ...base, maxChangedPixels: 0 }).status, 'pass');
});

function selfSignedServer(t) {
  // PATH first, then the copy every Git for Windows install carries.
  const candidates = ['openssl', ...(process.platform === 'win32' ? [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'openssl.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'mingw64', 'bin', 'openssl.exe'),
  ] : [])];
  const openssl = candidates.find((c) => { try { execFileSync(c, ['version'], { stdio: 'ignore' }); return true; } catch (_) { return false; } });
  if (!openssl) { t.skip('openssl not available'); return null; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-tls-'));
  const key = path.join(dir, 'k.pem');
  const cert = path.join(dir, 'c.pem');
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const seen = [];
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    seen.push(req.headers.authorization || null);
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  return { server, seen, dir };
}

// Semgrep: the relaxed-TLS retry re-sent the Authorization header over a
// connection whose certificate was not verified.
test('credentials are never sent over an unverified TLS connection, and strictTls refuses it', async (t) => {
  const s = selfSignedServer(t);
  if (!s) return;
  await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
  const url = `https://127.0.0.1:${s.server.address().port}/`;
  try {
    const relaxed = await resolveUrl(url, { authorization: 'Basic dXNlcjpzZWNyZXQ=', timeoutMs: 5000 });
    assert.equal(relaxed.status, 200, 'preview origins with self-signed certificates still resolve');
    assert.ok(s.seen.length > 0);
    assert.ok(s.seen.every((h) => h === null), 'no Authorization header reached the unverified server');
    const n = s.seen.length;
    const strict = await resolveUrl(url, { authorization: 'Basic dXNlcjpzZWNyZXQ=', strictTls: true, timeoutMs: 5000 });
    assert.notEqual(strict.status, 200);
    assert.equal(s.seen.length, n, 'strict mode never completes a request');
  } finally {
    await new Promise((r) => s.server.close(r));
    fs.rmSync(s.dir, { recursive: true, force: true });
  }
});

// Fault injection (shift1): an element nudged 1 px with relative positioning
// was reported as a page-wide layout shift and blamed on the element above.
test('one element moving with its contents is that element moving, not a layout shift', () => {
  const { explain } = require('../engines/report/root-cause');
  const el = (s, x, y, w, h) => ({ s, x, y, w, h, t: 'div', text: s });
  const before = [el('header', 0, 0, 800, 60), el('nav', 0, 60, 800, 40), el('main > p.a', 0, 120, 800, 20), el('main > p.b', 0, 150, 800, 20)];
  const card = [el('section.card', 0, 200, 800, 200), el('section.card > h3', 10, 210, 300, 30), el('section.card > p', 10, 250, 700, 20), el('section.card > p.x', 10, 280, 700, 20), el('section.card > a', 10, 320, 100, 20), el('section.card > img', 10, 350, 100, 40)];
  const reference = { elements: [...before, ...card] };
  const test2 = { elements: [...before, ...card.map((e) => ({ ...e, y: e.y + 1 }))] };
  const { causes } = explain([{ x: 0, y: 200, width: 800, height: 201 }], reference, test2);
  assert.ok(!causes.some((c) => c.kind === 'shift'), JSON.stringify(causes));
  assert.equal(causes[0].selector, 'section.card');
  assert.match(causes[0].summary, /moved 1 px down/);
});

// Ask evaluation: the local model miscounted long issue lists (2 of 18).
test('the Ask digest carries totals so the model never has to count', () => {
  const { digest } = require('../engines/report/ask');
  const projects = path.join(__dirname, '..', 'backstop_data', 'projects');
  const { sites } = digest(projects);
  for (const s of sites.filter((x) => x.counts)) {
    assert.equal(typeof s.counts.openIssues, 'number');
    const sev = Object.values(s.counts.bySeverity).reduce((a, b) => a + b, 0);
    assert.equal(sev, s.counts.openIssues, `${s.site}: severities add up to the open total`);
  }
});

// Ask is experimental: off unless QL_ASK=1.
test('Ask is off by default and on only with QL_ASK=1', () => {
  const { askEnabled } = require('../engines/report/ask');
  const saved = process.env.QL_ASK;
  try {
    delete process.env.QL_ASK;
    assert.equal(askEnabled(), false);
    process.env.QL_ASK = 'true';
    assert.equal(askEnabled(), false, 'only the exact value 1 turns it on');
    process.env.QL_ASK = '1';
    assert.equal(askEnabled(), true);
  } finally { if (saved === undefined) delete process.env.QL_ASK; else process.env.QL_ASK = saved; }
});

// Fault injection on a real site: a content-visibility:auto section came out
// blank in full-page screenshots, and the element map listed text inside
// closed <details> that nobody can see.
test('off-screen content-visibility sections are painted and unpainted elements stay out of the element map', { timeout: 30000 }, async () => {
  const { chromium } = require('playwright');
  const { renderSkippedContent } = require('../engines/visual/stabilizer/core-handlers');
  const { collectInPage } = require('../engines/visual/runtime/element-map');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 300 } });
    await page.setContent(`<body style="margin:0">
      <div style="height:2000px"></div>
      <section style="content-visibility:auto;contain-intrinsic-size:auto 200px"><p id="far" style="background:#f00;height:200px;margin:0">far</p></section>
      <details><summary>More</summary><p id="inside">Hidden detail text</p></details></body>`);
    const redRows = async () => {
      const png = PNG.sync.read(await page.screenshot({ fullPage: true }));
      let red = 0;
      for (let i = 0; i < png.data.length; i += 4) if (png.data[i] > 200 && png.data[i + 1] < 40 && png.data[i + 2] < 40) red += 1;
      return red;
    };
    await renderSkippedContent(page);
    assert.ok(await redRows() > 1000, 'the off-screen section is painted in the full-page screenshot');
    const map = await page.evaluate(collectInPage, 500);
    assert.ok(map.elements.some((e) => e.s === '#far'));
    assert.ok(!map.elements.some((e) => e.s === '#inside'), 'text inside a closed <details> is not in the map');
    assert.equal(await page.evaluate(() => document.querySelector('details').open), false, 'details stay closed');
  } finally { await browser.close(); }
});

// Stress test on www.gov.uk: its CSP (style-src 'self') blocked the
// stabiliser's injected <style> rules and the baseline capture failed.
test('capture contexts bypass a strict page CSP so stabiliser styles apply', { timeout: 30000 }, async () => {
  const http = require('node:http');
  const { chromium } = require('playwright');
  const browserProfile = require('../utils/browser-profile');
  const { freezeAnimations } = require('../engines/visual/stabilizer/core-handlers');
  const server = http.createServer((req, res) => {
    const csp = { 'content-security-policy': "default-src 'self'; style-src 'self'" };
    if (req.url === '/s.css') { res.writeHead(200, { 'content-type': 'text/css', ...csp }); res.end('#a { transition: color 5s; }'); return; }
    res.writeHead(200, { 'content-type': 'text/html', ...csp });
    res.end('<!doctype html><title>csp</title><link rel="stylesheet" href="/s.css"><p id="a">x</p>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext(browserProfile.contextOptions());
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('a')).transitionDuration), '5s');
    await freezeAnimations(page);
    const duration = await page.evaluate(() => getComputedStyle(document.getElementById('a')).transitionDuration);
    assert.equal(duration, '0s', 'the injected freeze rule applied despite the page CSP');
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
});
