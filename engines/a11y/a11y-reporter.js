'use strict';

/**
 * engines/a11y/a11y-reporter.js
 *
 * Accessibility (WCAG 2.2 A/AA) from axe-core. The scan runner writes one file
 * per page × screen; this module groups violations by rule across pages,
 * maps each rule to its WCAG success criteria, and writes a11y-results.json
 * and a11y-report.html.
 */

const fs = require('fs');
const path = require('path');
const { describe } = require('../../platform/accessibility');
const { esc, safeUrl, renderPage } = require('../report/theme');

const IMPACT_ORDER = { critical: 0, serious: 1, moderate: 2, minor: 3 };
const IMPACT_TONE = { critical: 'bad', serious: 'bad', moderate: 'warn', minor: 'info' };

function readA11yData(dir) {
  const files = [];
  if (!dir || !fs.existsSync(dir)) return files;
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    try { files.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch (_) { /* skip */ }
  }
  return files;
}

function buildA11yResults(files) {
  const rules = new Map();
  const review = new Map();
  const pages = new Set();
  let engine = null;
  const fold = (map, v, file) => {
    if (!map.has(v.id)) {
      map.set(v.id, { id: v.id, impact: v.impact, help: v.help, description: v.description, helpUrl: v.helpUrl, wcag: describe(v.tags), bestPractice: (v.tags || []).includes('best-practice') && !describe(v.tags).criteria.length, nodeCount: 0, pages: new Map() });
    }
    const rule = map.get(v.id);
    if ((IMPACT_ORDER[v.impact] ?? 9) < (IMPACT_ORDER[rule.impact] ?? 9)) rule.impact = v.impact;
    const key = file.requestedUrl || file.pageUrl;
    if (!rule.pages.has(key)) rule.pages.set(key, { pageUrl: key, pageLabel: file.pageLabel, devices: [], nodeCount: 0, nodes: [] });
    const page = rule.pages.get(key);
    if (!page.devices.includes(file.viewport)) page.devices.push(file.viewport);
    // The same element on two screens is one problem, not two.
    for (const n of v.nodes || []) if (!page.nodes.some((m) => m.target === n.target)) page.nodes.push(n);
    page.nodeCount = Math.max(page.nodeCount, v.nodeCount || 0, page.nodes.length);
  };
  for (const file of files) {
    pages.add(file.requestedUrl || file.pageUrl);
    engine = engine || file.engine;
    for (const v of file.violations || []) fold(rules, v, file);
    for (const v of file.incomplete || []) fold(review, v, file);
  }
  const finish = (map) => Array.from(map.values()).map((r) => {
    const list = Array.from(r.pages.values());
    return { ...r, pages: list, nodeCount: list.reduce((n, p) => n + p.nodeCount, 0) };
  }).sort((a, b) => (IMPACT_ORDER[a.impact] ?? 9) - (IMPACT_ORDER[b.impact] ?? 9) || b.pages.length - a.pages.length);

  const violations = finish(rules);
  const summary = { pages: pages.size, rules: violations.length, elements: 0, critical: 0, serious: 0, moderate: 0, minor: 0, criteria: [], needsReview: review.size };
  const criteria = new Set();
  for (const r of violations) {
    summary.elements += r.nodeCount;
    summary[r.impact] = (summary[r.impact] || 0) + 1;
    r.wcag.criteria.forEach((c) => criteria.add(c));
  }
  summary.criteria = [...criteria].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { engine, summary, violations, needsReview: finish(review) };
}

function renderHtml(results, meta) {
  const s = results.summary;
  const blocking = s.critical + s.serious;
  const tone = blocking ? 'issues' : s.rules ? 'review' : 'clean';
  const verdict = blocking ? `${blocking} serious accessibility rule${blocking === 1 ? '' : 's'} fail` : s.rules ? `${s.rules} rule${s.rules === 1 ? '' : 's'} to review` : 'No automated WCAG failures found';
  const rows = results.violations.map((r) => `<details class="page"${IMPACT_ORDER[r.impact] <= 1 ? ' open' : ''}>
    <summary><span class="badge ${IMPACT_TONE[r.impact] || 'muted'}">${esc(r.impact)}</span>${esc(r.help)}
      <span class="spacer"></span>${r.wcag.criteria.map((c) => `<span class="badge info">WCAG ${esc(c)}</span>`).join(' ')}${r.wcag.level ? ` <span class="badge muted">Level ${esc(r.wcag.level)}</span>` : ''}
      <span class="meta">${r.nodeCount} element${r.nodeCount === 1 ? '' : 's'} · ${r.pages.length} page${r.pages.length === 1 ? '' : 's'}</span></summary>
    <table><tbody><tr><td colspan="2">${esc(r.description)} ${safeUrl(r.helpUrl) ? `<a href="${esc(r.helpUrl)}" target="_blank" rel="noopener">How to fix</a>` : ''} <span class="loc">rule ${esc(r.id)}</span></td></tr>
    ${r.pages.map((p) => `<tr><td style="width:30%"><strong>${esc(p.pageUrl)}</strong><br><span class="loc">${esc(p.devices.join(', '))}</span></td>
      <td>${p.nodes.map((n) => `<div style="margin-bottom:8px"><span class="mono">${esc(n.target)}</span><br><span class="loc">${esc(n.summary)}</span></div>`).join('')}</td></tr>`).join('')}
    </tbody></table></details>`).join('');
  const body = `
<div class="verdict ${tone}">${esc(verdict)}</div>
<div class="tiles">
  <div class="tile bad"><div class="n">${s.critical}</div><div class="l">Critical</div></div>
  <div class="tile bad"><div class="n">${s.serious}</div><div class="l">Serious</div></div>
  <div class="tile warn"><div class="n">${s.moderate}</div><div class="l">Moderate</div></div>
  <div class="tile"><div class="n">${s.minor}</div><div class="l">Minor</div></div>
  <div class="tile"><div class="n">${s.criteria.length}</div><div class="l">WCAG criteria</div></div>
</div>
<p class="loc">Automated checks find roughly a third of WCAG issues. Keyboard use, focus order, zoom and screen readers still need a person.</p>
<div id="pages">${rows || '<div class="empty">No automated WCAG 2.2 A/AA failures on the checked pages.</div>'}</div>
${results.needsReview.length ? `<h2>Needs a person to check (${results.needsReview.length})</h2><p class="loc">axe could not decide these automatically, for example text contrast over images.</p>${results.needsReview.map((r) => `<details class="page"><summary><span class="badge muted">review</span>${esc(r.help)}<span class="spacer"></span><span class="meta">${r.pages.length} page(s)</span></summary></details>`).join('')}` : ''}`;
  const css = 'div.tile{cursor:default}';
  return renderPage({ title: 'Accessibility (WCAG 2.2)', siteName: meta.siteName, subtitle: `${s.pages} page${s.pages === 1 ? '' : 's'} · axe-core ${results.engine && results.engine.version ? results.engine.version : ''}`, body, css });
}

function writeA11yReport(dataDir, meta) {
  const results = buildA11yResults(readA11yData(dataDir));
  const generatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(meta.htmlPath), { recursive: true });
  if (meta.jsonPath) fs.writeFileSync(meta.jsonPath, JSON.stringify({ generatedAt, ...results }, null, 2), 'utf8');
  fs.writeFileSync(meta.htmlPath, renderHtml(results, meta), 'utf8');
  return { htmlPath: meta.htmlPath, summary: results.summary };
}

module.exports = { writeA11yReport, buildA11yResults, readA11yData };
