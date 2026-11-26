'use strict';

// Approving a visual change replaces the baseline screenshot, keeps the old
// one as a version, refuses stale requests and cross-site runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PROJECT_ROOT, PROJECTS_DIR } = require('../src/utils/project-paths');
const { approveBaseline } = require('../studio/server');

const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const SLUG = 'approve_probe';

function makeRun({ crossEnv = false } = {}) {
  const base = path.join(PROJECTS_DIR, SLUG);
  const runId = '20990101-000000';
  const runDir = path.join(base, 'runs', runId);
  const rel = (p) => path.relative(PROJECT_ROOT, p);
  const refDir = crossEnv ? path.join(runDir, 'bitmaps_reference') : path.join(base, 'reference', 'bitmaps_reference');
  const testDir = path.join(runDir, 'bitmaps_test');
  fs.mkdirSync(refDir, { recursive: true });
  fs.mkdirSync(path.join(testDir, runId), { recursive: true });
  const before = Buffer.from('old screenshot');
  const after = Buffer.from('new screenshot');
  fs.writeFileSync(path.join(refDir, 'home.png'), before);
  fs.writeFileSync(path.join(testDir, runId, 'home.png'), after);
  fs.writeFileSync(path.join(testDir, runId, 'qualitylens-review.json'), JSON.stringify({ runId, images: [{ fileName: 'home.png', referenceHash: hash(before), testHash: hash(after), error: null }] }));
  fs.writeFileSync(path.join(runDir, 'runtime-backstop.json'), JSON.stringify({ paths: { bitmaps_reference: rel(refDir), bitmaps_test: rel(testDir) } }));
  return { runDir, runId, refDir, after };
}

test('approving makes the capture the baseline and keeps the old one', async () => {
  try {
    const { runDir, runId, refDir, after } = makeRun();
    const r = await approveBaseline(runDir, runId, ['home.png']);
    assert.equal(r.approved, 1);
    assert.deepEqual(fs.readFileSync(path.join(refDir, 'home.png')), after);
    const versions = fs.readdirSync(`${refDir}.versions`);
    assert.equal(versions.length, 1);
    assert.equal(fs.readFileSync(path.join(`${refDir}.versions`, versions[0], 'home.png'), 'utf8'), 'old screenshot');
    await assert.rejects(approveBaseline(runDir, runId, ['home.png']), /already match|Stale/);
  } finally {
    fs.rmSync(path.join(PROJECTS_DIR, SLUG), { recursive: true, force: true });
  }
});

test('a cross-site run has no baseline to approve', async () => {
  try {
    const { runDir, runId } = makeRun({ crossEnv: true });
    await assert.rejects(approveBaseline(runDir, runId, []), /two live sites/);
  } finally {
    fs.rmSync(path.join(PROJECTS_DIR, SLUG), { recursive: true, force: true });
  }
});
