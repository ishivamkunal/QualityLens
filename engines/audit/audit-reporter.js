'use strict';

/**
 * audit-reporter.js — audit-report.html from the Lighthouse results.
 *
 *   1. Score matrix: every URL × category, linking to the native Lighthouse
 *      report, with the change since the previous run and the failure reason
 *      for any page that could not be audited.
 *   2. Core Web Vitals per page.
 *   3. Accessibility (WCAG) issues grouped by rule with affected pages.
 *   4. Performance / Best practices / SEO issues grouped by rule.
 */

const fs = require('fs');
const path = require('path');
const { esc, safeUrl, renderPage } = require('../report/theme');

const CATEGORY_META = {
  performance: { label: 'Performance' },
  accessibility: { label: 'Accessibility' },
  'best-practices': { label: 'Best practices' },
  seo: { label: 'SEO' },
};

function scoreBand(score) {
  if (score == null) return { label: '—', tone: 'muted' };
  if (score >= 90) return { label: 'Good', tone: 'good' };
  if (score >= 50) return { label: 'Needs work', tone: 'warn' };
  return { label: 'Poor', tone: 'bad' };
}

const METRICS = [
  ['largestContentfulPaintMs', 'LCP', (v) => (v / 1000).toFixed(1) + ' s', (v) => (v <= 2500 ? 'good' : v <= 4000 ? 'warn' : 'bad')],
  ['cumulativeLayoutShift', 'CLS', (v) => v.toFixed(3), (v) => (v <= 0.1 ? 'good' : v <= 0.25 ? 'warn' : 'bad')],
  ['totalBlockingTimeMs', 'TBT', (v) => Math.round(v) + ' ms', (v) => (v <= 200 ? 'good' : v <= 600 ? 'warn' : 'bad')],
  ['firstContentfulPaintMs', 'FCP', (v) => (v / 1000).toFixed(1) + ' s', (v) => (v <= 1800 ? 'good' : v <= 3000 ? 'warn' : 'bad')],
  ['speedIndexMs', 'Speed index', (v) => (v / 1000).toFixed(1) + ' s', (v) => (v <= 3400 ? 'good' : v <= 5800 ? 'warn' : 'bad')],
];

function buildSummary(results) {
  const audited = results.filter((r) => r.scores && !r.error);
  const summary = {
    totalPages: results.length,
    auditedPages: audited.length,
    failedPages: results.length - audited.length,
    accessibilityIssuePages: audited.filter((r) => r.failingIssues && (r.failingIssues.accessibility || []).length).length,
    accessibilityIssues: audited.reduce((n, r) => n + ((r.failingIssues && r.failingIssues.accessibility) || []).length, 0),
    averageScores: {},
  };
  for (const catId of Object.keys(CATEGORY_META)) {
    const scores = audited.map((r) => r.scores[catId]).filter((s) => typeof s === 'number');
    summary.averageScores[catId] = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
  }
  return summary;
}

function groupIssues(results, catId) {
  const groups = new Map();
  for (const r of results) {
    for (const issue of ((r.failingIssues && r.failingIssues[catId]) || [])) {
      if (!groups.has(issue.id)) groups.set(issue.id, { ...issue, pages: [], items: 0 });
      const group = groups.get(issue.id);
      group.pages.push(r.url);
      group.items += issue.items || 0;
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.pages.length - a.pages.length || a.score - b.score);
}

/** Markdown links in Lighthouse descriptions → plain text + one "Learn more". */
function describe(text) {
  const raw = String(text || '');
  const link = raw.match(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/);
  const plain = esc(raw.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\.?/g, '').trim());
  return plain + (link ? ` <a href="${esc(link[2])}" target="_blank" rel="noopener">Learn more</a>` : '');
}

function writeAuditReport(results, opts = {}) {
  const outputPath = opts.outputPath || 'audit-report.html';
  const summary = buildSummary(results);
  const categories = Object.keys(CATEGORY_META).filter((c) => results.some((r) => r.scores && r.scores[c] != null));
  const shown = categories.length ? categories : Object.keys(CATEGORY_META);

  // Previous run's scores for the same URL, when a history is available.
  const previous = new Map();
  const history = Array.isArray(opts.history) ? opts.history : [];
  const prior = history.length > 1 ? history[history.length - 2] : null;
  if (prior) for (const page of prior.pages || []) previous.set(page.url, page.scores || {});

  const matrixRows = results.map((r) => {
    const reportHref = r.reportFile ? `lighthouse/${encodeURIComponent(r.reportFile)}` : '';
    const cells = shown.map((catId) => {
      const score = r.scores ? r.scores[catId] : null;
      const band = scoreBand(score);
      const before = previous.get(r.url);
      const delta = before && typeof before[catId] === 'number' && typeof score === 'number' ? score - before[catId] : 0;
      const trend = delta ? `<span class="loc" title="Change since the previous run">${delta > 0 ? '▲ +' : '▼ '}${delta}</span>` : '';
      const inner = `<span class="score ${band.tone}">${score == null ? '—' : score}</span><br><span class="loc">${band.label}</span> ${trend}`;
      return `<td class="num">${reportHref && score != null ? `<a class="cell" href="${reportHref}" target="_blank" rel="noopener" title="Open the Lighthouse report">${inner}</a>` : inner}</td>`;
    }).join('');
    const link = safeUrl(r.url);
    const failure = r.error
      ? `<br><span class="badge bad">${esc(r.statusLabel || 'Audit failed')}</span> <span class="loc">${esc(r.error)}</span>`
      : (r.gate && r.gate.ran ? ' <span class="badge info">gate cleared</span>' : '') + (r.runs > 1 ? ` <span class="badge muted">median of ${r.runs}</span>` : '');
    return `<tr><td>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(r.url)}</a>` : esc(r.url)}${failure}</td>${cells}</tr>`;
  }).join('');

  const vitalsRows = results.filter((r) => r.metrics && Object.keys(r.metrics).length).map((r) => {
    const cells = METRICS.map(([key, , format, tone]) => {
      const value = r.metrics[key];
      return `<td class="num">${typeof value === 'number' ? `<span class="badge ${tone(value)}">${format(value)}</span>` : '—'}</td>`;
    }).join('');
    return `<tr><td>${esc(r.url)}</td>${cells}</tr>`;
  }).join('');

  const issueTable = (catId) => {
    const groups = groupIssues(results, catId);
    if (!groups.length) return '';
    const rows = groups.map((g) => `<tr>
      <td><span class="mono">${esc(g.id)}</span></td>
      <td><strong>${esc(g.title)}</strong>${g.displayValue ? ` <span class="loc">${esc(g.displayValue)}</span>` : ''}<br><span class="loc">${describe(g.description)}</span>
        <details><summary class="loc">${g.pages.length} page${g.pages.length === 1 ? '' : 's'}</summary><ul class="reasons">${g.pages.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></details></td>
      <td class="num">${g.items ? g.items + ' element' + (g.items === 1 ? '' : 's') : '—'}</td>
      <td class="num"><span class="badge ${g.pages.length === results.length ? 'bad' : 'warn'}">${g.pages.length} of ${results.length}</span></td>
    </tr>`).join('');
    return `<h2>${esc(CATEGORY_META[catId].label)} — ${groups.length} rule${groups.length === 1 ? '' : 's'} to fix</h2>
      <details class="page" open><summary>${esc(CATEGORY_META[catId].label)} issues</summary>
      <table><thead><tr><th>Rule</th><th>Issue</th><th>Elements</th><th>Pages</th></tr></thead><tbody>${rows}</tbody></table></details>`;
  };

  const tone = summary.failedPages ? 'issues' : summary.accessibilityIssuePages ? 'review' : 'clean';
  const verdict = summary.failedPages
    ? `${summary.failedPages} of ${summary.totalPages} page${summary.totalPages === 1 ? '' : 's'} could not be audited`
    : summary.accessibilityIssuePages
      ? `${summary.accessibilityIssuePages} of ${summary.totalPages} page${summary.totalPages === 1 ? '' : 's'} have accessibility issues`
      : 'No accessibility issues found by Lighthouse';

  const tiles = shown.map((catId) => {
    const avg = summary.averageScores[catId];
    return `<div class="tile ${scoreBand(avg).tone}"><div class="n">${avg == null ? '—' : avg}</div><div class="l">${esc(CATEGORY_META[catId].label)} avg</div></div>`;
  }).join('');

  const body = `
<div class="verdict ${tone}">${esc(verdict)}</div>
<div class="tiles">${tiles}</div>
<h2>Scores by page</h2>
<details class="page" open><summary>${summary.auditedPages} audited${summary.failedPages ? `, ${summary.failedPages} failed` : ''}</summary>
<table><thead><tr><th>Page</th>${shown.map((c) => `<th class="num">${esc(CATEGORY_META[c].label)}</th>`).join('')}</tr></thead><tbody>${matrixRows}</tbody></table></details>
${vitalsRows ? `<h2>Core Web Vitals (lab)</h2>
<details class="page" open><summary>Loading and stability metrics</summary>
<table><thead><tr><th>Page</th>${METRICS.map(([, label]) => `<th class="num">${label}</th>`).join('')}</tr></thead><tbody>${vitalsRows}</tbody></table></details>
<p class="loc">Lab measurements from a simulated ${esc(opts.formFactor || 'desktop')} profile. Field data from real users can differ.</p>` : ''}
${issueTable('accessibility') || '<h2>Accessibility</h2><div class="empty">Lighthouse found no failing accessibility rules. Automated checks cover only part of WCAG; manual review is still needed.</div>'}
${['performance', 'best-practices', 'seo'].map(issueTable).join('')}`;

  const css = `
.num{text-align:center;white-space:nowrap}
.score{font-size:20px;font-weight:700}.score.good{color:var(--good)}.score.warn{color:var(--warn)}.score.bad{color:var(--bad)}.score.muted{color:var(--muted)}
a.cell{display:block;text-decoration:none;color:inherit;border-radius:6px;padding:2px}a.cell:hover{background:var(--panel-2)}
div.tile{cursor:default}`;

  const html = renderPage({
    title: 'Performance & accessibility audit',
    siteName: opts.siteName,
    subtitle: `${summary.totalPages} page${summary.totalPages === 1 ? '' : 's'} · Lighthouse · ${opts.formFactor || 'desktop'}`,
    body,
    css,
  });

  if (outputPath === 'string') return html;
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, html, 'utf8');
  return { htmlPath: outputPath, summary };
}

module.exports = { writeAuditReport, buildSummary, groupIssues };
