'use strict';

// Credentials are scoped to the origin the user asked about. A redirect to a
// different hostname OR a different port on the same hostname must drop them.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { resolveUrl } = require('../engines/link/validator');
const { fetchSitemap } = require('../engines/link/sitemap');

const SECRET = 'Basic ' + Buffer.from('alice:s3cret-password').toString('base64');
const XML = '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>http://example.com/ok</loc></url></urlset>';

function listen() {
  return new Promise((resolve) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => resolve({ s, port: s.address().port }));
  });
}
function close(s) { return new Promise((r) => s.close(r)); }

test('the link checker drops credentials on a redirect to a different port', async () => {
  const first = await listen();
  const second = await listen();
  const seen = { first: [], second: [] };
  first.s.on('request', (req, res) => {
    seen.first.push(req.headers.authorization || null);
    res.writeHead(302, { Location: `http://127.0.0.1:${second.port}/landing` });
    res.end();
  });
  second.s.on('request', (req, res) => {
    seen.second.push(req.headers.authorization || null);
    res.end('ok');
  });
  try {
    const result = await resolveUrl(`http://127.0.0.1:${first.port}/start`, { authorization: SECRET, method: 'GET' });
    assert.equal(result.status, 200);
    assert.deepEqual(seen.first, [SECRET]);
    assert.deepEqual(seen.second, [null], 'same host, different port: still another service');
  } finally {
    await close(first.s);
    await close(second.s);
  }
});

test('sitemap import drops credentials on a redirect to a different origin', async () => {
  const first = await listen();
  const second = await listen();
  const seen = { first: [], second: [] };
  first.s.on('request', (req, res) => {
    seen.first.push(req.headers.authorization || null);
    res.writeHead(302, { Location: `http://127.0.0.1:${second.port}/evil.xml` });
    res.end();
  });
  second.s.on('request', (req, res) => {
    seen.second.push(req.headers.authorization || null);
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.end(XML);
  });
  try {
    const result = await fetchSitemap(`http://127.0.0.1:${first.port}/sitemap.xml`, {
      auth: { username: 'alice', password: 's3cret-password' },
      timeoutMs: 5000,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(seen.first, [SECRET]);
    assert.deepEqual(seen.second, [null], 'the imported sitemap must not receive the password');
  } finally {
    await close(first.s);
    await close(second.s);
  }
});
