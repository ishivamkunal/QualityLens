'use strict';

// A page the tool never tested must never count as a pass: not in the health
// verdict, not in the CLI gate, not in the score and not in the findings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { gradeHealth } = require('../engines/scan/page-scanner');
const { buildHealthResults } = require('../engines/health/health-reporter');
const { buildFindings, scoreRun } = require('../engines/report/insights');

const refused = {
  pageUrl: 'https://shop.test/',
  pageLabel: 'home',
  viewport: 'desktop',
  status: 403,
  botProtection: 'Cloudflare',
  loadMs: 250,
};

test('a bot-walled page is untested and fails the health gate', () => {
  const graded = gradeHealth(refused, 5000);
  assert.equal(graded.verdict, 'untested');
  assert.match(graded.reasons[0], /not tested/);
  const results = buildHealthResults([{ ...refused, verdict: graded.verdict, reasons: graded.reasons }]);
  assert.equal(results.summary.down, 0);
  assert.equal(results.summary.untested, 1, 'the untested page is counted explicitly');
  // This is the exact condition used by `node cli.js health`.
  assert.equal(results.summary.down > 0 || results.summary.untested > 0, true);
});

test('an untested page is a critical finding and scores zero', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-health-gate-'));
  const runDir = path.join(dir, '20261202-120000');
  fs.mkdirSync(runDir, { recursive: true });
  try {
    fs.writeFileSync(path.join(runDir, 'run-plan.json'), JSON.stringify({
      pages: [{ label: 'home', url: refused.pageUrl }],
      viewports: [{ label: 'desktop' }],
    }));
    fs.writeFileSync(path.join(runDir, 'health-results.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      summary: { pages: 1, checks: 1, healthy: 0, 'needs-review': 0, untested: 1, down: 0 },
      pages: [{
        pageUrl: refused.pageUrl, pageLabel: 'home', verdict: 'untested',
        checks: [{ ...refused, verdict: 'untested', reasons: ['HTTP 403 from Cloudflare bot protection'] }],
      }],
    }));
    const finding = buildFindings(runDir, '/r').findings.find((f) => f.engine === 'health');
    assert.ok(finding, 'the untested page is surfaced as a finding');
    assert.equal(finding.severity, 'critical');
    assert.match(finding.title, /not tested/);
    assert.equal(scoreRun(runDir).engines.health, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
