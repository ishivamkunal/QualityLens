'use strict';

// Lighthouse must score the page BEHIND an access gate, on a cold HTTP cache.
// The fixture shows real content only when the gate cookie is present and
// records which requests carried it.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { runLighthouseAudits, classifyError, medianRecord, AUDIT_STATUS } = require('../engines/audit/lighthouse-runner');

const GATED = `<!doctype html><html lang="en"><head><title>Gated</title>
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="fixture"></head><body>
<div id="app"></div><script>
if (document.cookie.includes('ok=1')) document.getElementById('app').innerHTML = '<main><h1>Real content</h1><p>Visible only after the gate.</p></main>';
else { document.getElementById('app').innerHTML = '<div id="gate"><p>Confirm to continue</p><button id="yes">Yes</button></div>';
  document.getElementById('yes').onclick = function () { document.cookie = 'ok=1; path=/'; location.reload(); }; }
</script></body></html>`;

test('Lighthouse measures the page behind a cleared gate with a cold cache', async () => {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push((req.headers.cookie || '').includes('ok=1'));
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'max-age=3600' });
    res.end(GATED);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const dismissConfig = {
    entryGates: [{
      key: 'g', name: 'fixture gate', hosts: ['127.0.0.1'], components: ['gate'], signalSelectors: ['#yes'],
      steps: [{ type: 'click', selectors: ['#yes'], affirmative: true, signal: true, awaitNav: true, navTimeoutMs: 4000, timeoutMs: 6000 }],
    }],
  };
  try {
    const [record] = await runLighthouseAudits([url], { categories: ['performance', 'accessibility'], dismissConfig, retries: 0 });
    assert.equal(record.status, AUDIT_STATUS.SUCCESS, record.error);
    assert.deepEqual(record.gate, { name: 'fixture gate', ran: true, ok: true });
    assert.equal(hits[0], false, 'the first visit sees the gate');
    // The cached document was dropped, so Lighthouse fetched it again — and
    // that request carried the cookie set by clearing the gate.
    assert.ok(hits.length >= 3, 'Lighthouse re-requested the page instead of using the cache');
    assert.equal(hits[hits.length - 1], true);
    assert.ok(record.metrics.firstContentfulPaintMs > 0);
    assert.equal(typeof record.scores.performance, 'number');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('audit failures are classified and the median run is reported whole', () => {
  assert.equal(classifyError(new Error('Protocol error (Target.attach): Target closed')), AUDIT_STATUS.PROTOCOL_TIMEOUT);
  assert.equal(classifyError(new Error('browserType.launch: Failed to launch')), AUDIT_STATUS.INFRASTRUCTURE);
  assert.equal(classifyError(Object.assign(new Error('Website access/capture failed (HTTP 403): Forbidden'), { code: 'PAGE_ACCESS_DENIED' })), AUDIT_STATUS.AUTHENTICATION);
  assert.equal(classifyError(Object.assign(new Error('x'), { auditStatus: AUDIT_STATUS.GATE_FAILURE })), AUDIT_STATUS.GATE_FAILURE);
  assert.equal(classifyError(new Error('something else')), AUDIT_STATUS.AUDIT_FAILURE);
  const runs = [60, 90, 75].map((performance) => ({ scores: { performance }, tag: performance }));
  assert.equal(medianRecord(runs).tag, 75);
});

test('Lighthouse signs in to the audited origin without leaking the password to other servers', async () => {
  const AUTH = 'Basic ' + Buffer.from('demo:s3cret').toString('base64');
  const seen = { thirdPartyAuth: 0, thirdPartyHits: 0, mainOk: 0 };
  const third = http.createServer((req, res) => {
    seen.thirdPartyHits += 1;
    if (req.headers.authorization) seen.thirdPartyAuth += 1;
    res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  });
  const main = http.createServer((req, res) => {
    if (req.headers.authorization !== AUTH) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); res.end('no'); return; }
    seen.mainOk += 1;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<!doctype html><html lang="en"><head><title>Protected</title><meta name="viewport" content="width=device-width"></head><body><h1>Protected</h1><img alt="logo" src="http://localhost:${third.address().port}/logo.svg" width="10" height="10"></body></html>`);
  });
  await new Promise((r) => third.listen(0, '127.0.0.1', r));
  await new Promise((r) => main.listen(0, '127.0.0.1', r));
  try {
    const [record] = await runLighthouseAudits([`http://127.0.0.1:${main.address().port}/`], { categories: ['performance'], auth: { username: 'demo', password: 's3cret' }, retries: 0 });
    assert.equal(record.status, AUDIT_STATUS.SUCCESS, record.error);
    assert.ok(seen.mainOk > 0, 'the protected page was reached with credentials');
    assert.ok(seen.thirdPartyHits > 0, 'the page did load the third-party resource');
    assert.equal(seen.thirdPartyAuth, 0, 'the password never reached the third-party server');
  } finally {
    await new Promise((r) => main.close(r));
    await new Promise((r) => third.close(r));
  }
});
