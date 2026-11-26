'use strict';

// End-to-end proof of the scan runner against a local fixture site: one real
// browser visit per page × screen must feed links, images, browser errors,
// layout and health, and each report builder must reach the right verdict.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runScan, gradeHealth } = require('../engines/scan/page-scanner');
const { validateLinks, classify, environmentToken, mergePageFiles } = require('../engines/link/validator');
const { analyzeImages, writeImageReport } = require('../engines/image/image-reporter');
const { classifyImage } = require('../engines/image/collector');
const { writeHealthReport } = require('../engines/health/health-reporter');
const { writeLinkReport } = require('../engines/link/link-reporter');
const { hostMatchesGate } = require('../engines/visual/stabilizer/core-handlers');

// 1×1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const HOME = `<!doctype html><html lang="en"><head><title>Fixture home</title></head><body>
<div id="banner"><button id="accept">Accept cookies</button></div>
<h1>Fixture home</h1>
<p>${'Real page content for the health check. '.repeat(6)}</p>
<nav><a href="/about">About</a> <a href="/about">Learn more about us</a> <a href="/missing">Dead link</a>
<a href="mailto:x@example.com">Mail</a> <a href="#top">Top</a></nav>
<img id="ok" src="/ok.png" alt="A fine image" width="40" height="40">
<img id="noalt" src="/ok.png?v=2" width="40" height="40">
<img id="gone" src="/gone.png" alt="Missing file" width="40" height="40">
<img id="soft" src="/soft.png" alt="Soft 404" width="40" height="40">
<img id="lazy" data-src="/lazy-gone.png" alt="Lazy" width="40" height="40">
<script>
document.getElementById('accept').addEventListener('click', function () {
  document.cookie = 'consent=1; path=/'; document.getElementById('banner').remove();
});
console.error('fixture console error');
setTimeout(function () { throw new Error('fixture uncaught exception'); }, 0);
fetch('/api/broken');
</script></body></html>`;

const ABOUT = `<!doctype html><html lang="en"><head><title>About</title></head><body>
<h1>About the fixture</h1><p>${'Another paragraph of visible text. '.repeat(6)}</p><a href="/">Home</a></body></html>`;

function startSite() {
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const send = (status, type, body) => { res.writeHead(status, { 'Content-Type': type }); res.end(req.method === 'HEAD' ? undefined : body); };
    if (url === '/') return send(200, 'text/html', HOME);
    if (url === '/about') return send(200, 'text/html', ABOUT);
    if (url === '/ok.png') return send(200, 'image/png', PNG);
    if (url === '/soft.png') return send(200, 'text/html', '<html><body>Not found</body></html>');
    if (url === '/blank') return send(200, 'text/html', '<!doctype html><title>Blank</title><body></body>');
    if (url === '/api/broken') return send(500, 'application/json', '{}');
    return send(404, 'text/html', '<h1>Not found</h1>');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

test('scan runner feeds links, images, browser errors and health from one visit', async () => {
  const server = await startSite();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-scan-'));
  const out = {
    linkDataDir: path.join(run, 'link-data'),
    imageDataDir: path.join(run, 'image-data'),
    consoleDataDir: path.join(run, 'console-data'),
    healthDataDir: path.join(run, 'health-data'),
    thumbsDir: path.join(run, 'scan-thumbs'),
  };
  const cfg = {
    output: out,
    entryGates: [{ key: 'fixture', name: 'fixture', hosts: ['127.0.0.1'], components: ['cookie'], signalSelectors: [], steps: [{ type: 'click', selectors: ['#accept'], optional: true, timeoutMs: 3000 }] }],
    scan: {
      pages: [
        { label: 'fixture-home', url: origin + '/' },
        { label: 'fixture-about', url: origin + '/about' },
        { label: 'fixture-gone', url: origin + '/nope' },
        { label: 'fixture-blank', url: origin + '/blank' },
      ],
      viewports: [{ label: 'desktop', width: 1280, height: 800 }, { label: 'phone', width: 390, height: 844 }],
      checks: { links: true, images: true, console: true, health: true },
      concurrency: 2,
    },
  };

  try {
    const progress = [];
    const summary = await runScan({ cfg, onProgress: (p) => progress.push(p) });
    assert.equal(summary.total, 8);
    assert.equal(summary.scanned, 8);
    assert.equal(progress.length, 8);
    assert.equal(summary.failed, 2, 'the 404 page fails on both screens');

    // Links: text-keyed dedupe, device merge, broken detection.
    const links = await validateLinks(out.linkDataDir, {});
    const home = links.pages.find((p) => p.pageLabel === 'fixture-home');
    assert.deepEqual(home.devices.sort(), ['desktop', 'phone']);
    const about = home.links.filter((l) => l.href === origin + '/about');
    assert.equal(about.length, 2, 'two anchors with different text stay two rows');
    assert.ok(about.every((l) => l.category === 'ok' && l.deviceScope === 'all'));
    assert.equal(home.links.find((l) => l.href === origin + '/missing').category, 'broken');
    assert.ok(!home.links.some((l) => /^mailto:/.test(l.href)));
    assert.equal(links.summary.broken, 1);
    const linkReport = writeLinkReport(links, { outputPath: path.join(run, 'link-report.html') });
    assert.ok(fs.existsSync(linkReport.htmlPath));

    // Images: missing file, soft 404, lazy candidate, missing alt.
    const images = await analyzeImages(out.imageDataDir, {});
    const homeImages = images.pages.find((p) => p.pageLabel === 'fixture-home').images;
    const byPath = (suffix) => homeImages.find((i) => i.href.endsWith(suffix));
    assert.equal(byPath('/ok.png').category, 'ok');
    assert.equal(byPath('/gone.png').category, 'broken');
    assert.equal(byPath('/soft.png').softNotFound, true);
    assert.equal(byPath('/lazy-gone.png').category, 'broken', 'lazy data-src candidates are verified');
    assert.equal(images.summary.broken, 3);
    assert.equal(images.summary.missingAlt, 1);
    writeImageReport(images, { outputPath: path.join(run, 'image-report.html'), jsonPath: path.join(run, 'image-results.json') });
    assert.match(fs.readFileSync(path.join(run, 'image-report.html'), 'utf8'), /Download CSV/);

    // Browser errors: exception, console.error and the failed first-party request.
    const consoleData = JSON.parse(fs.readFileSync(path.join(out.consoleDataDir, 'fixture-home__desktop.json'), 'utf8'));
    const types = consoleData.errors.map((e) => e.type);
    assert.ok(types.includes('js-exception'));
    assert.ok(types.includes('console.error'));
    assert.ok(consoleData.errors.some((e) => e.type === 'http-error' && /HTTP 500/.test(e.message) && /api\/broken/.test(e.message)));

    // Health: healthy, down (404) and needs-review (blank page).
    const health = writeHealthReport(out.healthDataDir, { htmlPath: path.join(run, 'health-report.html'), jsonPath: path.join(run, 'health-results.json') });
    const results = JSON.parse(fs.readFileSync(path.join(run, 'health-results.json'), 'utf8'));
    const verdict = (label) => results.pages.find((p) => p.pageLabel === label).verdict;
    assert.equal(verdict('fixture-about'), 'healthy');
    assert.equal(verdict('fixture-gone'), 'down');
    assert.equal(verdict('fixture-blank'), 'needs-review');
    assert.equal(health.summary.down, 1);
    // The gate ran on the first page of the host and cleared the banner.
    const homeHealth = results.pages.find((p) => p.pageLabel === 'fixture-home').checks[0];
    assert.equal(homeHealth.gate.ok, true);
    assert.ok(fs.existsSync(path.join(run, homeHealth.screenshot)));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(run, { recursive: true, force: true });
  }
});

test('link classification avoids false environment leaks', () => {
  const ok = { status: 200, finalUrl: 'https://shop.example.com/', redirects: 0 };
  // A sibling sub-domain of the same site is not a leak.
  assert.equal(classify('https://shop.example.com/', 'www.example.com', ok, []).category, 'ok');
  // A staging build linked from production is.
  assert.equal(classify('https://staging.example.com/', 'www.example.com', { status: 200, finalUrl: 'https://staging.example.com/', redirects: 0 }, []).category, 'env-leak');
  // On a staging page, staging links are expected.
  assert.equal(classify('https://staging.example.com/a', 'staging.example.com', { status: 200, finalUrl: 'https://staging.example.com/a', redirects: 0 }, []).category, 'ok');
  // Declared hosts win, tokens match on label boundaries only.
  assert.equal(classify('https://uat-brand.com/', 'brand.com', { status: 200 }, ['uat']).category, 'env-leak');
  assert.equal(classify('https://evaluation.com/', 'brand.com', { status: 200 }, ['uat']).category, 'external');
  // Bot walls are not broken links.
  assert.equal(classify('https://www.linkedin.com/x', 'brand.com', { status: 999 }, []).category, 'external');
  assert.equal(classify('https://brand.com/x', 'brand.com', { status: 403 }, []).category, 'blocked');
  assert.equal(classify('https://brand.com/x', 'brand.com', { status: 404 }, []).category, 'broken');
  assert.equal(environmentToken('preview-app.vercel.app'), 'platform origin');
  assert.equal(environmentToken('www.contest.com'), '');
});

test('links merge across screens and keep device scope', () => {
  const merged = mergePageFiles([
    { pageLabel: 'p', pageUrl: 'https://a.test/', viewport: 'desktop', links: [{ href: 'https://a.test/x', text: 'X' }] },
    { pageLabel: 'p', pageUrl: 'https://a.test/', viewport: 'phone', links: [{ href: 'https://a.test/x', text: 'X' }, { href: 'https://a.test/m', text: 'Menu' }] },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].links.find((l) => l.text === 'X').deviceScope, 'all');
  assert.equal(merged[0].links.find((l) => l.text === 'Menu').deviceScope, 'phone only');
});

test('image verdicts separate broken, restricted and hidden-but-valid', () => {
  const img = { href: 'https://a.test/i.png', source: 'img', complete: true, naturalWidth: 0, rendered: false };
  assert.equal(classifyImage(img, { status: 200, contentType: 'image/png' }).category, 'ok');
  assert.equal(classifyImage({ ...img, rendered: true }, { status: 200, contentType: 'image/png' }).category, 'broken');
  assert.equal(classifyImage(img, { status: 403 }).category, 'blocked');
  assert.equal(classifyImage(img, { status: 200, contentType: 'text/html; charset=utf-8' }).softNotFound, true);
  assert.equal(classifyImage(img, { status: 0, error: 'timeout' }).category, 'broken');
});

test('health grading and gate host matching', () => {
  assert.equal(gradeHealth({ navigationError: 'DNS' }, 5000).verdict, 'down');
  assert.equal(gradeHealth({ status: 403, facts: { h1Visible: true, textLength: 500 } }, 5000).verdict, 'needs-review');
  assert.equal(gradeHealth({ status: 200, loadMs: 9000, facts: { h1Visible: true, textLength: 500 } }, 5000).verdict, 'needs-review');
  assert.equal(gradeHealth({ status: 200, loadMs: 900, facts: { h1Visible: true, textLength: 500 } }, 5000).verdict, 'healthy');
  assert.equal(hostMatchesGate('stage.brand.com', 'brand.com'), true);
  assert.equal(hostMatchesGate('brand-stage.com', 'brand.com'), true);
  assert.equal(hostMatchesGate('notbrand.com', 'brand.com'), false);
});
