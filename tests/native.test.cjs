'use strict';

// The Rust engine (native/) against the JavaScript engine and a local site.
// Skipped when the binary has not been built (cargo build --release).

const { listenSafe } = require('./helpers/listen.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PNG } = require('pngjs');
const { nativeBinary, runNative } = require('../engines/native/qlens');
const { comparePixels } = require('../forks/backstopjs/core/qualitylens/compare');
const { validateLinks } = require('../engines/link/validator');

const bin = nativeBinary();
const skip = bin ? false : 'native engine not built';

function png(width, height, paint) {
  const img = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = paint(x, y);
      img.data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return img;
}

test('native diff is bit-identical to the JavaScript comparator', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-native-diff-'));
  try {
    const a = png(203, 151, (x, y) => [(x * 7) % 256, (y * 5) % 256, (x + y) % 256, 255]);
    const b = png(203, 157, (x, y) => (x > 40 && x < 90 && y > 30 && y < 70 ? [255, 0, 0, 200] : [(x * 7) % 256, (y * 5) % 256, (x + y) % 256, 255]));
    fs.writeFileSync(path.join(dir, 'a.png'), PNG.sync.write(a));
    fs.writeFileSync(path.join(dir, 'b.png'), PNG.sync.write(b));
    const options = { mode: 'hybrid', maxMismatch: 1, ignoreRegions: [{ x: 0, y: 0, width: 20, height: 20 }] };
    const js = comparePixels(PNG.sync.read(fs.readFileSync(path.join(dir, 'a.png'))), PNG.sync.read(fs.readFileSync(path.join(dir, 'b.png'))), options);
    const { result } = await runNative(['diff', path.join(dir, 'a.png'), path.join(dir, 'b.png'), '--heatmap', path.join(dir, 'h.png'), '--options', JSON.stringify(options)]);
    for (const k of ['misMatchPercentage', 'perceptualMismatchPercentage', 'ssim', 'worstTileSSIM', 'changedPixels', 'comparedPixels', 'ignoredPixels', 'isSameDimensions']) {
      assert.equal(result.diff[k], js.diff[k], k);
    }
    assert.equal(result.status, js.status);
    assert.deepEqual({ ...result.diff.bounds }, { ...js.diff.bounds });
    assert.equal(Buffer.compare(PNG.sync.read(fs.readFileSync(path.join(dir, 'h.png'))).data, js.heatmap.data), 0, 'heatmaps are identical');
    assert.ok(result.diff.regions.length >= 1, 'changed regions are reported');
    assert.equal(result.schema, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function site() {
  const pages = {
    '/': '<title>Home</title><a href="/a">A</a> <a href="/b?utm_source=x">B</a> <a href="/private/x">P</a> <a href="/doc.pdf">PDF</a> <a href="https://elsewhere.invalid/">Out</a>',
    '/a': '<title>A</title><a href="/a/deep">Deep</a> <a href="/">Home</a> <a href="/gone">Gone</a>',
    '/b': '<title>B</title><a href="/redirect">R</a>',
    '/a/deep': '<title>Deep</title><a href="/a/deep/deeper">Deeper</a>',
    '/a/deep/deeper': '<title>Deeper</title>',
    '/robots.txt': 'User-agent: *\nDisallow: /private\n',
  };
  return http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (url === '/redirect') { res.writeHead(301, { Location: '/b' }); res.end(); return; }
    if (url === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(pages[url]); return; }
    if (pages[url]) { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(req.method === 'HEAD' ? '' : pages[url]); return; }
    res.writeHead(404, { 'Content-Type': 'text/html' }); res.end('missing');
  });
}

test('native crawler is bounded, scope-safe and respects robots.txt', { skip }, async () => {
  const server = site();
  await listenSafe(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const events = [];
    const { result } = await runNative(['crawl', `${origin}/`, '--max-depth', '2', '--host-spacing-ms', '0'], { onEvent: (e) => events.push(e) });
    const urls = result.pages.map((p) => p.url);
    assert.ok(urls.includes(`${origin}/a`));
    assert.ok(urls.includes(`${origin}/b`), 'tracking parameters are stripped, so /b is one page');
    assert.ok(urls.includes(`${origin}/a/deep`));
    assert.ok(!urls.includes(`${origin}/a/deep/deeper`), 'max depth 2 is respected');
    assert.ok(!urls.some((u) => u.includes('/private')), 'robots.txt Disallow is respected');
    assert.ok(!urls.some((u) => u.endsWith('.pdf')), 'files are not crawled');
    assert.equal(result.skipped.robots, 1);
    assert.ok(result.limitsHit.includes('maxDepth'));
    assert.equal(result.pages.find((p) => p.url === `${origin}/gone`).status, 404);
    assert.ok(!result.urls.includes(`${origin}/gone`), 'broken pages are not offered for scanning');
    assert.ok(events.some((e) => e.event === 'page'), 'progress is streamed');

    const capped = (await runNative(['crawl', `${origin}/`, '--max-pages', '2', '--host-spacing-ms', '0'])).result;
    assert.equal(capped.pages.length, 2);
    assert.ok(capped.limitsHit.includes('maxPages'));
    assert.equal(capped.partial, true);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('cancelling a native crawl returns the partial result, marked partial', { skip }, async () => {
  // The first pages (and robots.txt) answer immediately so the partial result
  // is deterministic; later pages are slow enough that the crawl cannot finish
  // before the cancellation is sent.
  let requests = 0;
  const server = http.createServer((req, res) => {
    const n = Number((req.url.match(/\/p(\d+)/) || [0, 0])[1]);
    const delay = requests++ < 3 ? 0 : 400;
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<title>p${n}</title>` + [1, 2, 3, 4, 5].map((i) => `<a href="/p${n * 5 + i}">x</a>`).join(''));
    }, delay);
  });
  await listenSafe(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1200);
    const started = Date.now();
    const { result } = await runNative(['crawl', `${origin}/p0`, '--max-pages', '5000', '--host-spacing-ms', '0', '--no-sitemaps'], { signal: controller.signal });
    assert.equal(result.cancelled, true);
    assert.equal(result.partial, true);
    assert.ok(result.pages.length > 0, 'pages found before the stop are kept');
    assert.ok(Date.now() - started < 4000, 'stops promptly');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('native link check agrees with the JavaScript validator', { skip }, async () => {
  const server = site();
  await listenSafe(server);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-native-links-'));
  try {
    fs.writeFileSync(path.join(dir, 'home__desktop.json'), JSON.stringify({
      requestedUrl: `${origin}/`, pageUrl: `${origin}/`, pageLabel: 'home', viewport: 'desktop',
      links: [
        { href: `${origin}/a`, text: 'A' }, { href: `${origin}/gone`, text: 'Gone' },
        { href: `${origin}/redirect`, text: 'R' }, { href: 'https://staging.127.0.0.1.nip.io.invalid/', text: 'Staging' },
      ],
    }));
    const js = await validateLinks(dir, {});
    const { result } = await runNative(['links', dir, '--host-spacing-ms', '0']);
    const cats = (r) => Object.fromEntries(r.pages[0].links.map((l) => [l.text, l.category]));
    assert.deepEqual(cats(result), cats(js));
    assert.equal(cats(result).Gone, 'broken');
    assert.equal(cats(result).R, 'redirect');
    assert.equal(result.partial, false);
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
