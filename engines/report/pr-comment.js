'use strict';

/**
 * pr-comment.js — a pull-request comment for a run, in GitHub Markdown:
 * score and change, budgets, what is new / regressed / fixed, visual changes
 * with their causes, and the evidence chain. CI posts it (for example with
 * `gh pr comment --body-file`); QualityLens itself sends nothing anywhere.
 */

const fs = require('fs');
const path = require('path');
const { buildIssues } = require('./issues');
const { scoreRun } = require('./insights');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const ENGINE = { health: 'Page health', links: 'Links', images: 'Images', console: 'Browser errors', layout: 'Layout', a11y: 'Accessibility', audit: 'Lighthouse', visual: 'Visual' };
const ICON = { critical: '🔴', major: '🟠', minor: '🔵' };
const code = (s) => String(s ?? '').replace(/`/g, "'").replace(/\s+/g, ' ').trim();
const md = (s) => String(s ?? '').replace(/[|<>]/g, (c) => ({ '|': '\\|', '<': '&lt;', '>': '&gt;' }[c])).replace(/\s+/g, ' ').trim();

function prComment(runDir) {
  const summary = readJson(path.join(runDir, 'run-summary.json')) || {};
  const issues = buildIssues(runDir, '');
  const score = scoreRun(runDir).score;
  let previousScore = null;
  if (issues.previousRunId) {
    const prev = readJson(path.join(path.dirname(runDir), issues.previousRunId, 'run-summary.json'));
    if (prev && typeof prev.score === 'number') previousScore = prev.score;
  }
  const budget = readJson(path.join(runDir, 'budget-results.json'));
  const seal = readJson(path.join(runDir, 'evidence.json'));
  const changed = issues.issues.filter((i) => i.status !== 'ongoing' && !(i.triage && ['ignored', 'accepted'].includes(i.triage.state)));
  const delta = score != null && previousScore != null ? score - previousScore : null;
  const lines = [];
  const verdict = budget ? (budget.passed ? '✅ budgets met' : '❌ budgets broken') : changed.length ? `⚠️ ${changed.length} new or regressed` : '✅ nothing new';
  lines.push(`### QualityLens · ${md(summary.siteName || path.basename(path.dirname(path.dirname(runDir))))} · ${verdict}`);
  lines.push('');
  lines.push(`**Score ${score ?? '—'}**${delta != null ? ` (${delta >= 0 ? '+' : ''}${delta} vs previous run)` : ''} · ${issues.counts.active} open issue${issues.counts.active === 1 ? '' : 's'} · ${issues.counts.new} new · ${issues.counts.regressed} regressed · ${issues.counts.fixed} fixed`);
  if (budget) {
    lines.push('');
    lines.push('| Budget | Limit | Actual | |');
    lines.push('|---|---|---|---|');
    for (const c of budget.checks) lines.push(`| ${md(c.label)} | ${c.limit}${c.unit || ''} | ${c.actual == null ? '—' : `${c.actual}${c.unit || ''}`} | ${c.passed ? '✅' : '❌'} |`);
  }
  if (changed.length) {
    lines.push('');
    lines.push('<details open><summary><b>New and regressed</b></summary>');
    lines.push('');
    lines.push('| | Check | Issue | Pages | |');
    lines.push('|---|---|---|---|---|');
    for (const i of changed.slice(0, 40)) lines.push(`| ${ICON[i.severity] || ''} | ${ENGINE[i.engine] || i.engine} | ${md(i.title)} | ${i.pages.length} | ${i.status === 'regressed' ? 'regressed' : 'new'} |`);
    if (changed.length > 40) lines.push(`| | | …and ${changed.length - 40} more | | |`);
    lines.push('');
    lines.push('</details>');
  }
  const visual = issues.findings.filter((f) => f.engine === 'visual' && (f.causes || []).length);
  if (visual.length) {
    lines.push('');
    lines.push('<details><summary><b>Visual changes</b></summary>');
    lines.push('');
    for (const f of visual.slice(0, 20)) {
      const causes = f.causes.filter((c) => c.kind !== 'shifted').slice(0, 4).map((c) => `\`${code(c.selector.split(' > ').slice(-2).join(' > '))}\` ${md(c.summary)}`);
      lines.push(`- **${md(new URL(f.page).pathname || '/')}** (${md((f.devices || []).join(', '))}): ${causes.join('; ')}`);
    }
    lines.push('');
    lines.push('</details>');
  }
  if (issues.fixed.length) {
    lines.push('');
    lines.push(`<details><summary><b>Fixed (${issues.fixed.length})</b></summary>`);
    lines.push('');
    for (const i of issues.fixed.slice(0, 30)) lines.push(`- ${ENGINE[i.engine] || i.engine} · ${md(i.title)}`);
    lines.push('');
    lines.push('</details>');
  }
  lines.push('');
  lines.push(`<sub>Run ${path.basename(runDir)}${seal ? ` · evidence chain \`${seal.chain.slice(0, 16)}\`${seal.signature ? ' (signed)' : ''} — verify with \`qlens verify\`` : ''}</sub>`);
  return lines.join('\n');
}

module.exports = { prComment };
