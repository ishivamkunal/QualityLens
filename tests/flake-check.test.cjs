'use strict';

// A visual difference whose flake-check retry could not be captured must stay
// "unverified", never be mistaken for a stable regression or for flake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildFindings, groupVisualChanges } = require('../engines/report/insights');

test('a missing retry pair is reported as unverified flake', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-flake-'));
  const runId = '20261202-120000';
  const runDir = path.join(dir, runId);
  const shots = path.join(runDir, 'bitmaps_test', runId);
  fs.mkdirSync(shots, { recursive: true });
  try {
    fs.writeFileSync(path.join(runDir, 'run-plan.json'), JSON.stringify({
      pages: [{ label: 'home', url: 'https://shop.test/' }],
      viewports: [{ label: 'desktop' }],
    }));
    fs.writeFileSync(path.join(shots, 'report.json'), JSON.stringify({
      tests: [{
        status: 'fail',
        pair: {
          label: 'home', url: 'https://shop.test/', viewportLabel: 'desktop',
          fileName: 'home_desktop.png', test: 'abc123.png',
          diff: { regions: [{ x: 0, y: 0, width: 10, height: 10 }] },
        },
      }],
    }));
    fs.writeFileSync(path.join(shots, 'qualitylens-review.json'), JSON.stringify({
      runId, images: [{ fileName: 'home_desktop.png', testHash: 'abc123' }],
    }));
    fs.writeFileSync(path.join(runDir, 'flake-check.json'), JSON.stringify({
      checkedAt: new Date().toISOString(),
      pairs: [{ fileName: 'home_desktop.png', stable: null, reason: 'retry capture missing' }],
    }));

    const { findings } = buildFindings(runDir, '/r');
    const finding = findings.find((f) => f.engine === 'visual');
    assert.ok(finding, 'the visual change is still reported');
    assert.equal(finding.flake.status, 'unknown');
    assert.match(finding.flake.reason, /retry capture missing/);
    groupVisualChanges([finding]);
    assert.ok(finding.causes.every((c) => c.kind !== 'flaky'), 'an unverified pair must not be called flake');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
