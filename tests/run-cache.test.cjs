'use strict';

// Remembered answers must be fast and never stale.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRunCache, runSignature, historySignature } = require('../studio/run-cache');

test('the same signature is answered from memory, a new one is computed', () => {
  const c = createRunCache();
  let n = 0;
  const f = () => { n += 1; return 'v' + n; };
  assert.equal(c.get('k', 's1', f), 'v1');
  assert.equal(c.get('k', 's1', f), 'v1');
  assert.equal(c.get('k', 's2', f), 'v2');
  assert.equal(c.get('k', 's1', f), 'v3', 'the old answer is gone, not resurrected');
  assert.equal(c.stats().entries, 1);
});

test('it stays within its budget, oldest unused first, and never stores what cannot fit', () => {
  const c = createRunCache(100);
  const text = (len) => () => 'x'.repeat(len);
  c.get('a', 's', text(20)); c.get('b', 's', text(20)); // 40 bytes each
  c.get('a', 's', text(20)); // a is used again
  c.get('c', 's', text(20));
  assert.equal(c.stats().entries, 2);
  let recomputed = false;
  c.get('a', 's', () => { recomputed = true; return ''; });
  assert.equal(recomputed, false, 'a survived, b left');
  assert.equal(c.get('huge', 's', text(500)).length, 500);
  assert.ok(c.stats().bytes <= 100);
});

test('a failure is not remembered', () => {
  const c = createRunCache();
  assert.throws(() => c.get('k', 's', () => { throw new Error('unreadable'); }));
  assert.equal(c.get('k', 's', () => 'fine'), 'fine');
});

test('a run in progress is computed every time; history follows new runs and triage', () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-cache-'));
  try {
    const run = path.join(site, 'runs', '20260101-000000');
    fs.mkdirSync(run, { recursive: true });
    const c = createRunCache();
    let n = 0;
    const read = () => c.json('issues', run, historySignature(run), () => ({ n: (n += 1) }));
    assert.equal(read(), '{"n":1}');
    assert.equal(read(), '{"n":2}', 'no summary yet: still running');
    fs.writeFileSync(path.join(run, 'run-summary.json'), '{}');
    assert.equal(read(), '{"n":3}');
    assert.equal(read(), '{"n":3}');
    const own = runSignature(run);
    fs.writeFileSync(path.join(site, 'triage.json'), '{}');
    assert.equal(runSignature(run), own, "triage is not part of the run's own results");
    assert.equal(read(), '{"n":4}');
    fs.mkdirSync(path.join(site, 'runs', '20260102-000000'));
    assert.equal(read(), '{"n":5}');
  } finally { fs.rmSync(site, { recursive: true, force: true }); }
});
