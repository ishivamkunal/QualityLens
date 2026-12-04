'use strict';
// Browser identity and site-only headers (2026-11-27). Akamai-protected sites
// answered 403: the user-agent said Chrome 122 while the client hints said
// HeadlessChrome 149. These tests pin one consistent identity everywhere and
// check that site headers and credentials never leave the site's own hosts.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { chromium } = require('playwright');
const profile = require('../utils/browser-profile');

function server(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve({ s, port: s.address().port }));
  });
}

test('the browser presents one current identity with no HeadlessChrome anywhere', async () => {
  const seen = [];
  const { s, port } = await server((req, res) => {
    seen.push(req.headers);
    res.setHeader('content-type', 'text/html');
    res.end('<html><body><a id="pop" href="/popup" target="_blank">x</a></body></html>');
  });
  const browser = await chromium.launch(profile.launchOptions({}));
  try {
    const context = await browser.newContext(profile.contextOptions());
    await profile.prepareContext(context);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    const js = await page.evaluate(() => ({ ua: navigator.userAgent, brands: navigator.userAgentData.brands.map((b) => b.brand + ' ' + b.version) }));
    const major = browser.version().split('.')[0];
    const h = seen[0];
    assert.match(h['user-agent'], new RegExp(`Chrome/${major}\\.0\\.0\\.0`));
    assert.doesNotMatch(h['user-agent'], /Headless/);
    assert.doesNotMatch(h['sec-ch-ua'], /Headless/);
    assert.match(h['sec-ch-ua'], new RegExp(`"Chromium";v="${major}"`));
    assert.equal(js.ua, h['user-agent']);
    assert.ok(js.brands.every((b) => !/Headless/.test(b)), js.brands.join(', '));
    // A tab the page opens itself gets the identity too, from its next request
    // on: its very first document loads before the override can attach.
    const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#pop')]);
    await popup.waitForLoadState();
    await profile.identify(popup);
    await popup.reload();
    assert.doesNotMatch(seen[seen.length - 1]['sec-ch-ua'], /Headless/);
    // The HTTP checkers announce the same version and platform.
    assert.equal(profile.CLIENT_HINTS['sec-ch-ua'].includes(`v="${profile.FULL_VERSION.split('.')[0]}"`), true);
    assert.match(profile.USER_AGENT, new RegExp(`Chrome/${profile.FULL_VERSION.split('.')[0]}\\.0\\.0\\.0`));
  } finally {
    await browser.close();
    s.close();
  }
});

test('site headers reach the site only, never a third-party host on the page', async () => {
  const seen = [];
  const { s, port } = await server((req, res) => {
    seen.push({ host: req.headers.host.split(':')[0], path: req.url, allow: req.headers['x-qa-allow'] || null });
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html');
      // The script is served by the same server under another host name,
      // standing in for a third-party CDN.
      res.end(`<html><body><script src="http://localhost:${port}/third-party.js"></script></body></html>`);
    } else res.end('');
  });
  const before = process.env.QL_SITE_HEADERS;
  process.env.QL_SITE_HEADERS = JSON.stringify({ headers: { 'X-QA-Allow': 'token-1', Host: 'evil' }, hosts: ['127.0.0.1'] });
  const browser = await chromium.launch(profile.launchOptions({}));
  try {
    const context = await browser.newContext(profile.contextOptions());
    await profile.prepareContext(context);
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    const site = seen.find((r) => r.path === '/');
    const third = seen.find((r) => r.path === '/third-party.js');
    assert.equal(site.allow, 'token-1');
    assert.equal(site.host, '127.0.0.1', 'a Host header in the list is refused');
    assert.ok(third, 'the third-party script loaded');
    assert.equal(third.allow, null, 'the third party never sees the header');
    assert.deepEqual(profile.siteHeadersFor(`http://localhost:${port}/`), {});
  } finally {
    if (before === undefined) delete process.env.QL_SITE_HEADERS; else process.env.QL_SITE_HEADERS = before;
    await browser.close();
    s.close();
  }
});

test('the link checker drops credentials and site headers on a redirect to another host', async () => {
  const seen = [];
  const { s, port } = await server((req, res) => {
    seen.push({ host: req.headers.host.split(':')[0], auth: req.headers.authorization || null, allow: req.headers['x-qa-allow'] || null });
    if (req.headers.host.startsWith('127.0.0.1')) { res.statusCode = 302; res.setHeader('location', `http://localhost:${port}/landing`); }
    res.end('');
  });
  const before = process.env.QL_SITE_HEADERS;
  process.env.QL_SITE_HEADERS = JSON.stringify({ headers: { 'X-QA-Allow': 'token-2' }, hosts: ['127.0.0.1'] });
  try {
    const { resolveUrl } = require('../engines/link/validator');
    const r = await resolveUrl(`http://127.0.0.1:${port}/start`, { authorization: 'Basic c2VjcmV0', method: 'GET' });
    assert.equal(r.status, 200);
    const own = seen.find((x) => x.host === '127.0.0.1');
    const other = seen.find((x) => x.host === 'localhost');
    assert.equal(own.auth, 'Basic c2VjcmV0');
    assert.equal(own.allow, 'token-2');
    assert.equal(other.auth, null, 'Basic auth never follows a redirect to another host');
    assert.equal(other.allow, null, 'site headers never follow it either');
  } finally {
    if (before === undefined) delete process.env.QL_SITE_HEADERS; else process.env.QL_SITE_HEADERS = before;
    s.close();
  }
});

test('a 403 from a bot manager is named and says what to do', () => {
  const { botWall, gradeHealth } = require('../engines/scan/page-scanner');
  assert.equal(botWall({ Server: 'AkamaiGHost' }), 'Akamai');
  assert.equal(botWall({ server: 'cloudflare', 'cf-ray': 'x' }), 'Cloudflare');
  assert.equal(botWall({ 'x-iinfo': '1' }), 'Imperva');
  assert.equal(botWall({ server: 'nginx' }), '');
  const g = gradeHealth({ status: 403, botProtection: 'Akamai', facts: {} }, 8000);
  assert.equal(g.verdict, 'untested', 'a refused page must never count as a pass');
  assert.match(g.reasons[0], /Akamai bot protection.*Site headers/);
  assert.deepEqual(profile.siteHeaders({ QL_SITE_HEADERS: '{"headers":{"X-A":"a\\r\\nb","Content-Length":"1","Ok":"v"},"hosts":["A.test"]}' }), { headers: { Ok: 'v' }, hosts: ['a.test'] });
});
