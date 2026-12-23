'use strict';

/**
 * export.js — a run in the formats other tools read.
 *
 *   junit  every CI server's test view: one suite per check, one case per issue
 *   sarif  GitHub code scanning, Azure DevOps, IDEs (SARIF 2.1.0)
 *   csv    a spreadsheet, one row per issue
 *
 * The same rule in all three: a check that did not run is never shown as
 * passed, and an issue a person ignored or accepted is shown as set aside,
 * not hidden and not failed.
 */

const fs = require('fs');
const path = require('path');
const { buildIssues } = require('./issues');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const ENGINES = { health: 'Page health', links: 'Links', images: 'Images', console: 'Browser errors', a11y: 'Accessibility', layout: 'Layout', audit: 'Lighthouse', visual: 'Visual' };
const RANK = { critical: 3, major: 2, minor: 1 };
const setAside = (i) => !!i.triage && ['ignored', 'accepted'].includes(i.triage.state);

function load(runDir) {
  const summary = readJson(path.join(runDir, 'run-summary.json'));
  if (!summary) throw new Error(`No finished run in ${runDir}`);
  const { issues, findings } = buildIssues(runDir, '');
  return { summary, issues, byId: new Map(findings.map((f) => [f.id, f])), site: summary.siteName || path.basename(path.dirname(path.dirname(runDir))), runId: path.basename(runDir) };
}

// Control characters are not allowed in XML at all, not even escaped.
const xml = (s) => String(s ?? '').replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

function junit(runDir, { failOn = 'major' } = {}) {
  const { summary, issues, site, runId } = load(runDir);
  const limit = RANK[failOn] || RANK.major;
  const incomplete = ['failed', 'stopped'].includes(summary.outcome);
  const suites = Object.entries(ENGINES).map(([key, name]) => {
    const ran = !!(summary.checks && summary.checks[key]);
    const mine = issues.filter((i) => i.engine === key);
    const cases = [];
    let failures = 0; let skipped = 0; let errors = 0;
    for (const i of mine) {
      const label = `${i.title}${i.target ? ` → ${i.target}` : ''}`;
      const body = `${i.detail || ''}\n\nPages (${i.pages.length}):\n${i.pages.slice(0, 50).join('\n')}${i.pages.length > 50 ? `\n… and ${i.pages.length - 50} more` : ''}\nStatus: ${i.status}\nFingerprint: ${i.fingerprint}`;
      let inner = `<system-out>${xml(`${i.severity}: ${body}`)}</system-out>`;
      if (setAside(i)) { skipped += 1; inner = `<skipped message="${xml(`${i.triage.state}${i.triage.note ? `: ${i.triage.note}` : ''}`)}"/>`; } else if ((RANK[i.severity] || 0) >= limit) { failures += 1; inner = `<failure type="${xml(i.severity)}" message="${xml(label)}">${xml(body)}</failure>`; }
      cases.push(`    <testcase classname="${xml(`${site}.${name}`)}" name="${xml(`${label} [${i.fingerprint}]`)}">${inner}</testcase>`);
    }
    const gap = (summary.incompleteChecks || {})[key];
    if (gap) { errors += 1; cases.push(`    <testcase classname="${xml(`${site}.${name}`)}" name="Check completed"><error message="${xml(`Could not run on ${gap.failed} of ${gap.total} page views`)}">${xml(gap.reason || '')}</error></testcase>`); } else if (ran && incomplete) { errors += 1; cases.push(`    <testcase classname="${xml(`${site}.${name}`)}" name="Check completed"><error message="${xml(`The run ${summary.outcome === 'stopped' ? 'was stopped' : 'failed'} before it finished, so this check proves nothing.`)}">${xml(summary.error || '')}</error></testcase>`); } else if (ran && !mine.length) cases.push(`    <testcase classname="${xml(`${site}.${name}`)}" name="No problems found"/>`);
    else if (!ran && !mine.length) { skipped += 1; cases.push(`    <testcase classname="${xml(`${site}.${name}`)}" name="Not part of this run"><skipped message="This check did not run"/></testcase>`); }
    return { tests: cases.length, failures, errors, skipped, text: `  <testsuite name="${xml(name)}" tests="${cases.length}" failures="${failures}" errors="${errors}" skipped="${skipped}" timestamp="${xml(String(summary.finishedAt || '').replace(/\.\d+Z$/, 'Z'))}">\n${cases.join('\n')}\n  </testsuite>` };
  });
  const sum = (k) => suites.reduce((n, s) => n + s[k], 0);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${xml(`QualityLens ${site} ${runId}`)}" tests="${sum('tests')}" failures="${sum('failures')}" errors="${sum('errors')}" skipped="${sum('skipped')}" time="${((summary.durationMs || 0) / 1000).toFixed(3)}">\n${suites.map((s) => s.text).join('\n')}\n</testsuites>\n`;
}

function sarif(runDir) {
  const { summary, issues, byId, site, runId } = load(runDir);
  const LEVEL = { critical: 'error', major: 'warning', minor: 'note' };
  const rules = new Map();
  const ruleOf = (i) => `${i.engine}/${String(i.ruleId || i.title).toLowerCase().replace(/\(http \w+\)/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80)}`;
  const results = issues.map((i) => {
    const id = ruleOf(i);
    const first = byId.get(i.occurrences[0]) || {};
    if (!rules.has(id)) rules.set(id, { id, name: i.title, shortDescription: { text: i.title }, ...(first.helpUrl ? { helpUri: first.helpUrl } : {}), defaultConfiguration: { level: LEVEL[i.severity] || 'warning' }, properties: { tags: [ENGINES[i.engine] || i.engine] } });
    const seen = new Set();
    const locations = [];
    for (const occ of i.occurrences) {
      const f = byId.get(occ) || {};
      if (!f.page || seen.has(f.page) || locations.length >= 100) continue;
      seen.add(f.page);
      locations.push({ physicalLocation: { artifactLocation: { uri: f.page }, region: { startLine: 1 } }, ...(f.where ? { logicalLocations: [{ fullyQualifiedName: f.where, kind: 'element' }] } : {}) });
    }
    return {
      ruleId: id, level: LEVEL[i.severity] || 'warning', kind: 'fail',
      message: { text: `${i.title}. ${i.detail || ''}`.trim() },
      locations: locations.length ? locations : [{ physicalLocation: { artifactLocation: { uri: site }, region: { startLine: 1 } } }],
      partialFingerprints: { 'qualitylens/v1': i.fingerprint },
      baselineState: i.status === 'ongoing' ? 'unchanged' : 'new',
      ...(setAside(i) ? { suppressions: [{ kind: 'external', status: 'accepted', justification: i.triage.note || i.triage.state }] } : {}),
      properties: { severity: i.severity, pages: i.pages.length, screens: i.devices },
    };
  });
  const order = [...rules.keys()];
  for (const r of results) r.ruleIndex = order.indexOf(r.ruleId);
  return `${JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'QualityLens', version: require('../../package.json').version, rules: [...rules.values()] } },
      automationDetails: { id: `qualitylens/${site}/${runId}` },
      invocations: [{ executionSuccessful: !['failed', 'stopped'].includes(summary.outcome), endTimeUtc: summary.finishedAt, ...(summary.startedAt ? { startTimeUtc: summary.startedAt } : {}) }],
      results,
    }],
  }, null, 2)}\n`;
}

function csv(runDir) {
  const { issues } = load(runDir);
  // A cell starting with = + - @ would run as a formula when opened.
  const cell = (v) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
  const rows = [['severity', 'status', 'check', 'issue', 'detail', 'target', 'pages', 'first page', 'screens', 'triage', 'note', 'fingerprint'],
    ...issues.map((i) => [i.severity, i.status, ENGINES[i.engine] || i.engine, i.title, i.detail, i.target, i.pages.length, i.pages[0], i.devices.join(' '), i.triage ? i.triage.state : '', i.triage ? i.triage.note : '', i.fingerprint])];
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

const FORMATS = {
  junit: { make: junit, type: 'application/xml; charset=utf-8', file: 'junit.xml' },
  sarif: { make: sarif, type: 'application/sarif+json; charset=utf-8', file: 'sarif' },
  csv: { make: csv, type: 'text/csv; charset=utf-8', file: 'csv' },
};
module.exports = { FORMATS, junit, sarif, csv };
