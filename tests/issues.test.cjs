'use strict';

// Findings group into issues by fingerprint; history across runs says what is
// new, regressed, still open or fixed; triage follows an issue across runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildIssues, groupFindings, fingerprint, normaliseMessage, setTriage, readTriage } = require('../engines/report/issues');

function run(site, runId, links, checks = { links: true }) {
  const dir = path.join(site, 'runs', runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-summary.json'), JSON.stringify({ runId, finishedAt: runId, checks }));
  fs.writeFileSync(path.join(dir, 'link-results.json'), JSON.stringify({ pages: Object.entries(links).map(([page, hrefs]) => ({ pageUrl: page, pageLabel: page, links: hrefs.map((href) => ({ href, category: 'broken', status: 404, text: 'x', devices: ['desktop'] })) })) }));
  return dir;
}

test('the same broken link on many pages is one issue', () => {
  const findings = ['a', 'b', 'c'].map((p, i) => ({ id: `l${i}`, engine: 'links', severity: 'critical', title: `Broken link (HTTP ${500 + i})`, page: `https://s.test/${p}`, target: 'https://x.test/dead?utm=1', devices: ['desktop'] }));
  const issues = groupFindings(findings);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].pages.length, 3);
  assert.equal(normaliseMessage('Error at app.js:12:40 id 9f8e7d6c5b4a'), 'Error at app.js:L:C id #');
  assert.notEqual(fingerprint({ engine: 'a11y', ruleId: 'color-contrast' }), fingerprint({ engine: 'a11y', ruleId: 'image-alt' }));
});

test('history: new, still open, fixed, regressed; triage follows the issue', () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-issues-'));
  try {
    run(site, '20260101-000000', { 'https://s.test/': ['https://x.test/a', 'https://x.test/b'] });
    run(site, '20260102-000000', { 'https://s.test/': ['https://x.test/a'] });
    const third = run(site, '20260103-000000', { 'https://s.test/': ['https://x.test/a', 'https://x.test/b', 'https://x.test/c'] });
    const r = buildIssues(third, '/x');
    const byTarget = Object.fromEntries(r.issues.map((i) => [i.target, i.status]));
    assert.equal(byTarget['https://x.test/a'], 'ongoing');
    assert.equal(byTarget['https://x.test/b'], 'regressed');
    assert.equal(byTarget['https://x.test/c'], 'new');
    const second = buildIssues(path.join(site, 'runs', '20260102-000000'), '/x');
    assert.equal(second.fixed.length, 1);
    assert.equal(second.fixed[0].title.startsWith('Broken link'), true);
    // Nothing is written inside a run folder (they are sealed as evidence).
    assert.deepEqual(fs.readdirSync(third).sort(), ['link-results.json', 'run-summary.json']);

    const fp = r.issues.find((i) => i.target === 'https://x.test/a').fingerprint;
    setTriage(site, fp, { state: 'ignored', note: 'third-party' });
    assert.equal(buildIssues(third, '/x').issues.find((i) => i.fingerprint === fp).triage.state, 'ignored');
    assert.equal(buildIssues(third, '/x').counts.active, 2);
    assert.throws(() => setTriage(site, fp, { state: 'deleted' }), /Unknown triage state/);
    assert.throws(() => setTriage(site, fp, { state: 'ticketed', link: 'javascript:alert(1)' }), /http/);
    setTriage(site, fp, null);
    assert.deepEqual(readTriage(site), {});
  } finally {
    fs.rmSync(site, { recursive: true, force: true });
  }
});

test('a run of fewer pages does not mark issues on the pages it skipped as fixed', () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-issues-'));
  const plan = (dir, urls) => fs.writeFileSync(path.join(dir, 'run-plan.json'), JSON.stringify({ pages: urls.map((url) => ({ label: url, url })) }));
  try {
    plan(run(site, '20260101-000000', { 'https://s.test/a': ['https://x.test/1'], 'https://s.test/b': ['https://x.test/2'] }), ['https://s.test/a', 'https://s.test/b']);
    // Only page a is checked again, and its broken link is gone.
    const second = run(site, '20260102-000000', {});
    plan(second, ['https://s.test/a']);
    const r = buildIssues(second, '/x');
    assert.equal(r.fixed.length, 1, `only page a's issue is fixed: ${JSON.stringify(r.fixed.map((i) => i.title))}`);
    assert.equal(r.counts.notChecked, 1, "page b's issue is reported as not checked");
  } finally {
    fs.rmSync(site, { recursive: true, force: true });
  }
});

test('an engine that did not run cannot mark its issues fixed', () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-issues-'));
  try {
    run(site, '20260101-000000', { 'https://s.test/': ['https://x.test/a'] });
    const second = run(site, '20260102-000000', {}, { visual: true });
    assert.equal(buildIssues(second, '/x').fixed.length, 0);
  } finally {
    fs.rmSync(site, { recursive: true, force: true });
  }
});
