'use strict';

// Run evidence: every finished run is sealed (hashes chained to the previous
// run). The JavaScript and native implementations must verify each other.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { seal, verify } = require('../engines/report/evidence');
const { nativeBinary } = require('../engines/native/qlens');

function makeRun(parent, name, files) {
  const dir = path.join(parent, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ql-evidence-'));

test('a sealed run verifies, and edits, deletions and additions are named', () => {
  const root = tmp();
  try {
    const run = makeRun(root, '20260101-000000', { 'run-summary.json': '{}', 'bitmaps_test/a.png': 'png', '.linkscan_tmp/x': 'scratch' });
    const m = seal(run);
    assert.equal(m.fileCount, 2, 'scratch folders are not evidence');
    assert.equal(verify(run).status, 'intact');
    fs.writeFileSync(path.join(run, 'run-summary.json'), '{"score":100}');
    fs.rmSync(path.join(run, 'bitmaps_test', 'a.png'));
    fs.writeFileSync(path.join(run, 'extra.json'), '{}');
    const v = verify(run);
    assert.equal(v.status, 'tampered');
    assert.deepEqual([v.changed, v.missing, v.added], [['run-summary.json'], ['bitmaps_test/a.png'], ['extra.json']]);
    assert.throws(() => seal(run), /already sealed/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('runs chain: forging and re-sealing an earlier run breaks the next one', () => {
  const root = tmp();
  try {
    const a = makeRun(root, '20260101-000000', { 'x.json': '1' });
    const b = makeRun(root, '20260102-000000', { 'y.json': '2' });
    const ma = seal(a);
    const mb = seal(b);
    assert.deepEqual(mb.previous, { run: '20260101-000000', chain: ma.chain });
    fs.writeFileSync(path.join(a, 'x.json'), 'forged');
    seal(a, { force: true });
    assert.equal(verify(a).status, 'intact');
    const vb = verify(b);
    assert.equal(vb.previousMatches, false);
    assert.equal(vb.status, 'tampered');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('with QL_EVIDENCE_KEY the seal is signed and a wrong key fails it', () => {
  const root = tmp();
  const saved = process.env.QL_EVIDENCE_KEY;
  try {
    const a = makeRun(root, 'r1', { 'x.json': '1' });
    process.env.QL_EVIDENCE_KEY = 'correct horse';
    assert.match(seal(a).signature, /^[0-9a-f]{64}$/);
    assert.equal(verify(a).signatureValid, true);
    process.env.QL_EVIDENCE_KEY = 'wrong';
    assert.equal(verify(a).status, 'tampered');
  } finally {
    if (saved === undefined) delete process.env.QL_EVIDENCE_KEY; else process.env.QL_EVIDENCE_KEY = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('native and JavaScript seals verify each other', { skip: !nativeBinary() && 'native engine not built' }, () => {
  const root = tmp();
  const env = { ...process.env, QL_EVIDENCE_KEY: 'shared key' };
  const saved = process.env.QL_EVIDENCE_KEY;
  try {
    const files = { 'run-summary.json': '{"a":1}', 'html_report/index.html': '<p>é</p>', 'B/z.png': 'z', 'a b/c.json': '[]' };
    const a = makeRun(root, '20260101-000000', files);
    const b = makeRun(root, '20260102-000000', files);
    process.env.QL_EVIDENCE_KEY = 'shared key';
    // Native seals the first run, JavaScript chains the second onto it.
    execFileSync(nativeBinary(), ['seal', a, '--sealed-at', '2026-01-01T00:00:00Z'], { env, stdio: 'pipe' });
    const mb = seal(b);
    const ma = JSON.parse(fs.readFileSync(path.join(a, 'evidence.json'), 'utf8'));
    assert.equal(mb.previous.chain, ma.chain);
    assert.equal(mb.root, ma.root, 'identical content gives the identical root');
    assert.equal(verify(a).status, 'intact');
    const native = JSON.parse(execFileSync(nativeBinary(), ['verify', b], { env, encoding: 'utf8' }));
    assert.equal(native.status, 'intact');
    assert.equal(native.signatureValid, true);
    assert.equal(native.previousMatches, true);
  } finally {
    if (saved === undefined) delete process.env.QL_EVIDENCE_KEY; else process.env.QL_EVIDENCE_KEY = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
