'use strict';

/**
 * audit-reporter.js — Generates a self-contained audit-report.html.
 *
 * Three parts:
 *   1. Score matrix — every URL × category as color-graded tiles.
 *   2. WCAG (Accessibility) issues summary — grouped by failing rule.
 *   3. Per-category breakdown for Performance / Best Practices / SEO.
 */

const fs   = require('fs');
const path = require('path');

const CATEGORY_META = {
  'performance':     { label: 'Performance',     icon: '⚡', color: '#3b82f6' },
  'accessibility':   { label: 'Accessibility',    icon: '♿', color: '#8b5cf6' },
  'best-practices':  { label: 'Best Practices',   icon: '✅', color: '#22c55e' },
  'seo':             { label: 'SEO',              icon: '🔍', color: '#f59e0b' },
};

function scoreBand(score) {
  if (score >= 90) return { label: 'Good', color: '#22c55e', bg: '#22c55e20' };
  if (score >= 50) return { label: 'Needs Work', color: '#f59e0b', bg: '#f59e0b20' };
  return { label: 'Poor', color: '#ef4444', bg: '#ef444420' };
}

function writeAuditReport(results, opts = {}) {
  const outputPath = opts.outputPath || 'audit-report.html';

  // Build summary
  const urlsWithA11yIssues = results.filter(r =>
    r.failingIssues && r.failingIssues.accessibility && r.failingIssues.accessibility.length
  ).length;

  const summary = {
    totalPages: results.length,
    accessibilityIssuePages: urlsWithA11yIssues,
    averageScores: {},
  };

  // Average scores per category
  for (const catId of Object.keys(CATEGORY_META)) {
    const scores = results.filter(r => r.scores && r.scores[catId] !== undefined).map(r => r.scores[catId]);
    summary.averageScores[catId] = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0;
  }

  // Score matrix — each cell is a link to that page's Lighthouse HTML report
  const matrixRows = results.map(r => {
    const lhReportPath = r.reportFile ? `lighthouse/${r.reportFile}` : null;
    const cells = Object.keys(CATEGORY_META).map(catId => {
      const score = r.scores ? r.scores[catId] : null;
      const band = score !== null ? scoreBand(score) : { label: '—', color: '#6b7280', bg: '#1a2236' };
      const content = `<div style="font-size:18px;font-weight:700;color:${band.color}">${score !== null ? score : '—'}</div>
        <div style="font-size:9px;color:#6b7280;text-transform:uppercase">${band.label}</div>`;
      if (lhReportPath) {
        return `<td style="text-align:center;padding:8px;background:${band.bg};cursor:pointer" onclick="window.open('${lhReportPath}','_blank')" title="Open Lighthouse report for this page">
          ${content}
        </td>`;
      }
      return `<td style="text-align:center;padding:8px;background:${band.bg}">${content}</td>`;
    }).join('');
    const reportLink = lhReportPath || r.url;
    return `<tr>
      <td style="padding:8px;font-size:12px;word-break:break-all;max-width:300px"><a href="${reportLink}" target="_blank" style="color:#e2eaf6;text-decoration:none"${lhReportPath ? ' title="Open Lighthouse report"' : ''}>${r.url}</a>${r.error ? '<br><span style="color:#ef4444;font-size:11px">⚠ ' + r.error + '</span>' : ''}</td>
      ${cells}
    </tr>`;
  }).join('');

  // WCAG issues summary
  const a11yIssues = {};
  for (const r of results) {
    if (!r.failingIssues || !r.failingIssues.accessibility) continue;
    for (const issue of r.failingIssues.accessibility) {
      if (!a11yIssues[issue.id]) a11yIssues[issue.id] = { ...issue, pages: [], count: 0 };
      a11yIssues[issue.id].pages.push(r.url);
      a11yIssues[issue.id].count++;
    }
  }

  const a11yRows = Object.entries(a11yIssues)
    .sort((a, b) => b[1].count - a[1].count)
    .map(([id, issue]) => `
      <tr>
        <td style="padding:6px 8px;font-size:11px;color:#8b5cf6"><code>${id}</code></td>
        <td style="padding:6px 8px;font-size:12px">${issue.title}</td>
        <td style="padding:6px 8px;font-size:11px;color:#94a3b8">${Math.round(issue.score * 100)}</td>
        <td style="padding:6px 8px;font-size:11px;color:#eab308">${issue.count} page${issue.count > 1 ? 's' : ''}</td>
      </tr>
      <tr><td colspan="4" style="padding:0 8px 8px;font-size:11px;color:#6b7280">${issue.description || ''}</td></tr>
    `).join('') || '<tr><td colspan="4" style="padding:8px;color:#6b7280;font-size:12px">No accessibility issues found.</td></tr>';

  // Other category issues
  const otherCats = ['performance', 'best-practices', 'seo'];
  const otherSections = otherCats.map(catId => {
    const meta = CATEGORY_META[catId];
    const issues = {};
    for (const r of results) {
      if (!r.failingIssues || !r.failingIssues[catId]) continue;
      for (const issue of r.failingIssues[catId]) {
        if (!issues[issue.id]) issues[issue.id] = { ...issue, pages: [], count: 0 };
        issues[issue.id].pages.push(r.url);
        issues[issue.id].count++;
      }
    }
    const rows = Object.entries(issues).sort((a, b) => b[1].count - a[1].count).map(([id, issue]) => `
      <tr>
        <td style="padding:4px 8px;font-size:11px;color:#94a3b8"><code>${id}</code></td>
        <td style="padding:4px 8px;font-size:12px">${issue.title}</td>
        <td style="padding:4px 8px;font-size:11px;color:#eab308">${issue.count} page${issue.count > 1 ? 's' : ''}</td>
      </tr>`).join('');
    if (!rows) return '';
    return `<div style="margin-top:16px">
      <h3 style="color:${meta.color};font-size:14px;margin-bottom:8px">${meta.icon} ${meta.label}</h3>
      <table style="width:100%;border-collapse:collapse;font-size:12px"><tbody>${rows}</tbody></table>
    </div>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
<title>Audit Report</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:#0a0e17;color:#e2eaf6;font-family:system-ui,-apple-system,sans-serif;font-size:14px;padding:20px}
  h1{font-size:20px;margin-bottom:4px}
  h2{font-size:16px;margin:20px 0 10px;display:flex;align-items:center;gap:8px}
  table{width:100%;border-collapse:collapse}
  th{text-align:left;font-size:10px;color:#6b7280;text-transform:uppercase;padding:6px 8px;border-bottom:1px solid #1f2d45}
  td{padding:6px 8px;border-bottom:1px solid #1a2236}
  tr:hover td{background:#11182750}
  ::-webkit-scrollbar{width:5px}
  ::-webkit-scrollbar-thumb{background:#1f2d45;border-radius:3px}
</style></head><body>
<h1>📊 Audit Report</h1>
<div style="color:#94a3b8;font-size:12px">Generated ${new Date().toLocaleString()} · ${results.length} page${results.length > 1 ? 's' : ''}</div>

<!-- Part 1: Score Matrix -->
<h2>📈 Scores by Page</h2>
<div style="overflow-x:auto">
<table>
  <thead><tr>
    <th style="width:280px">Page</th>
    ${Object.values(CATEGORY_META).map(m => `<th style="text-align:center;width:100px">${m.icon} ${m.label}</th>`).join('')}
  </tr></thead>
  <tbody>${matrixRows}</tbody>
</table></div>

<!-- Part 2: WCAG Issues -->
<h2>♿ Accessibility (WCAG) Issues</h2>
<div style="background:#1a2236;border-radius:8px;padding:12px;border:1px solid #1f2d45">
<div style="font-size:12px;color:#94a3b8;margin-bottom:8px">${urlsWithA11yIssues} of ${results.length} page${results.length > 1 ? 's' : ''} have accessibility issues</div>
<table><thead><tr><th>Rule</th><th>Issue</th><th>Score</th><th>Affects</th></tr></thead><tbody>${a11yRows}</tbody></table></div>

<!-- Part 3: Other Categories -->
${otherSections}
</body></html>`;

  if (outputPath === 'string') return html;

  const dir = path.dirname(outputPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(outputPath, html, 'utf8');
  return { htmlPath: outputPath, summary };
}

module.exports = { writeAuditReport };
