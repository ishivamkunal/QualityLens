'use strict';

// JUnit, SARIF and CSV: valid, honest about what did not run, and safe with
// whatever text a website put in a link or an error message.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { junit, sarif, csv } = require('../engines/report/export');
const { setTriage, buildIssues } = require('../engines/report/issues');

const NASTY = '=cmd|calc <b>"x"&\'\u0007\u0000 ]]> 日本 \u{1F600}, line\nbreak';
function makeRun({ outcome = 'issues-found', checks = { links: true, images: true } } = {}) {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-export-'));
  const dir = path.join(site, 'runs', '20260101-000000');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'run-summary.json'), JSON.stringify({ runId: '20260101-000000', siteName: 'Shop <1>', finishedAt: '2026-01-01T10:00:00.000Z', durationMs: 1500, outcome, checks }));
  fs.writeFileSync(path.join(dir, 'link-results.json'), JSON.stringify({ pages: [{ pageUrl: 'https://s.test/', pageLabel: 'home', links: [
    { href: 'https://s.test/gone?a=1&b=2', category: 'broken', status: 404, text: NASTY, devices: ['desktop'] },
    { href: 'https://s.test/private', category: 'blocked', status: 401, text: 'Private', devices: ['desktop'] }] }] }));
  return { site, dir, done: () => fs.rmSync(site, { recursive: true, force: true }) };
}
/** Enough of an XML parser to prove the file is well formed. */
function wellFormed(text) {
  const stack = [];
  for (const m of text.replace(/^<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([a-z-]+)((?:\s+[a-z]+="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/g)) {
    assert.equal(m[6], undefined, 'stray < near ' + text.slice(m.index, m.index + 60));
    if (m[5]) { assert.doesNotMatch(m[5], /&(?!(lt|gt|amp|quot|apos);)/); continue; }
    if (m[1]) assert.equal(stack.pop(), m[2]); else if (!m[4]) stack.push(m[2]);
  }
  assert.equal(stack.length, 0);
}

test('JUnit: failures by severity, checks that did not run are skipped, never passed', () => {
  const r = makeRun();
  try {
    const x = junit(r.dir);
    wellFormed(x);
    assert.doesNotMatch(x, /[\u0000-\u0008]/);
    assert.match(x, /<testsuites name="QualityLens Shop &lt;1&gt; 20260101-000000" tests="9" failures="1" errors="0" skipped="6" time="1\.500">/);
    assert.match(x, /name="Images" tests="1" failures="0"[^>]*>\s*<testcase[^>]*name="No problems found"\/>/);
    assert.match(x, /name="Lighthouse"[^>]*skipped="1"[^>]*>\s*<testcase[^>]*name="Not part of this run"/);
    assert.match(junit(r.dir, { failOn: 'minor' }), /failures="2"/);
    assert.match(junit(r.dir, { failOn: 'critical' }), /failures="1"/);
    // Accepted by a person: set aside, not failed.
    const fp = buildIssues(r.dir).issues.find((i) => i.severity === 'critical').fingerprint;
    setTriage(r.site, fp, { state: 'accepted', note: 'known "one"' });
    assert.match(junit(r.dir), /failures="0"[\s\S]*<skipped message="accepted: known &quot;one&quot;"\/>/);
  } finally { r.done(); }
});

test('JUnit: a run that was stopped or failed is an error, even with nothing found', () => {
  for (const outcome of ['stopped', 'failed']) {
    const r = makeRun({ outcome });
    fs.rmSync(path.join(r.dir, 'link-results.json'));
    try { const x = junit(r.dir); wellFormed(x); assert.match(x, /errors="2"/); assert.doesNotMatch(x, /No problems found/); } finally { r.done(); }
  }
});

test('a check that could not run on some pages is an error in JUnit, whatever else it found', () => {
  const r = makeRun();
  try {
    const f = path.join(r.dir, 'run-summary.json');
    fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f)), checks: { links: true, a11y: true }, incompleteChecks: { a11y: { failed: 1, total: 2, reason: "Cannot find module <x>" } } }));
    const x = junit(r.dir);
    wellFormed(x);
    assert.match(x, /name="Accessibility" tests="1" failures="0" errors="1"/);
    assert.match(x, /Could not run on 1 of 2 page views/);
    assert.doesNotMatch(x.slice(x.indexOf('name="Accessibility"')).split('</testsuite>')[0], /No problems found/);
  } finally { r.done(); }
});

test('SARIF: valid shape, one rule per kind, suppressed when accepted', () => {
  const r = makeRun();
  try {
    let s = JSON.parse(sarif(r.dir));
    assert.equal(s.version, '2.1.0');
    const run = s.runs[0];
    assert.equal(run.results.length, 2);
    for (const x of run.results) {
      assert.equal(run.tool.driver.rules[x.ruleIndex].id, x.ruleId);
      assert.ok(['error', 'warning', 'note'].includes(x.level));
      assert.ok(x.locations[0].physicalLocation.artifactLocation.uri);
      assert.match(x.partialFingerprints['qualitylens/v1'], /^[0-9a-f]{16}$/);
    }
    assert.equal(run.results.find((x) => x.level === 'error').ruleId, 'links/broken-link', 'the status code is not part of the rule');
    setTriage(r.site, run.results[0].partialFingerprints['qualitylens/v1'], { state: 'ignored' });
    s = JSON.parse(sarif(r.dir));
    assert.equal(s.runs[0].results.filter((x) => x.suppressions).length, 1);
    fs.writeFileSync(path.join(r.dir, 'run-summary.json'), JSON.stringify({ outcome: 'failed', finishedAt: '2026-01-01T10:00:00Z' }));
    assert.equal(JSON.parse(sarif(r.dir)).runs[0].invocations[0].executionSuccessful, false);
  } finally { r.done(); }
});

test('CSV: opens as a table, and a cell from a website cannot run as a formula', () => {
  const r = makeRun();
  try {
    setTriage(r.site, buildIssues(r.dir).issues[0].fingerprint, { state: 'accepted', note: '=HYPERLINK("http://evil")' });
    const text = csv(r.dir);
    assert.ok(text.startsWith('\uFEFF"severity"'));
    assert.ok(text.includes('"\'=HYPERLINK(""http://evil"")"'));
    for (const cell of text.slice(1).match(/"(?:[^"]|"")*"/g)) assert.doesNotMatch(cell, /^"[=+@-]/);
  } finally { r.done(); }
  assert.throws(() => csv(path.join(os.tmpdir(), 'nope')), /No finished run/);
});
