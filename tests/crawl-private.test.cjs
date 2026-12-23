// /api/crawl must not start on a private, loopback or link-local address
// unless the user explicitly confirmed it (allowPrivate), however the address
// is spelled and whether it is written or only resolved to.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

function post(port, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({host: '127.0.0.1', port, method: 'POST', path: '/api/crawl', agent: false, // a kept-alive socket can be closed between slow calls
      headers: {Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data)}}, (res) => {
      let buf = '';
      res.on('data', (d) => (buf += d));
      res.on('end', () => resolve({status: res.statusCode, json: JSON.parse(buf || '{}')}));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('timeout')));
    req.end(data);
  });
}

test('a crawl seed that is or resolves to a private address needs allowPrivate', {timeout: 60000}, async (t) => {
  const {start} = require('../studio/platform-server');
  const app = start({port: 0, env: {...process.env, QUALITYLENS_MODE: 'local'}, dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ql-data-'))});
  await new Promise((resolve) => app.server.once('listening', resolve));
  const port = app.server.address().port;
  try {
    const probe = await post(port, {url: 'http://127.0.0.1:9/'});
    if (probe.json.fallback === 'sitemap') return t.skip('native engine not installed');
    for (const url of [
      'http://127.0.0.1:9/',
      'http://0.0.0.0:9/',
      'http://[::1]:9/',
      'http://[::ffff:127.0.0.1]:9/',   // URL() writes this as [::ffff:7f00:1]
      'http://169.254.169.254/latest/meta-data/',
      'http://localhost.:9/',           // a name, resolved by the OS to loopback
    ]) {
      const r = await post(port, {url});
      assert.equal(r.status, 400, `${url} should need allowPrivate`);
      assert.match(r.json.error, /allowPrivate/);
    }
  } finally {
    await app.close();
  }
});
