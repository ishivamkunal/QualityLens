'use strict';

/**
 * evidence-pack.js — one self-contained HTML file a client or auditor can
 * open anywhere: the summary, budgets, issues with their history, visual root
 * causes, page screenshots (embedded), and the run's seal with instructions
 * to verify it. No scripts, no external requests.
 */

const fs = require('fs');
const path = require('path');
const { buildIssues } = require('./issues');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ENGINE = { health: 'Page health', links: 'Links', images: 'Images', console: 'Browser errors', layout: 'Layout', a11y: 'Accessibility', audit: 'Lighthouse', visual: 'Visual' };
const MAX_EMBED = 6 * 1024 * 1024;

function embed(file, budget) {
  try {
    const buf = fs.readFileSync(file);
    if (buf.length > 400 * 1024 || budget.left < buf.length) return null;
    budget.left -= buf.length;
    const type = file.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch (_) { return null; }
}

async function evidencePack(runDir, { verify, detail }) {
  const issues = buildIssues(runDir, '');
  const verdict = await verify(runDir);
  const seal = readJson(path.join(runDir, 'evidence.json'));
  const budget = readJson(path.join(runDir, 'budget-results.json'));
  const embedBudget = { left: MAX_EMBED };
  const thumbs = (detail.thumbs || []).slice(0, 24).map((t) => ({ ...t, data: embed(path.join(runDir, 'scan-thumbs', path.basename(decodeURIComponent(String(t.thumb || '').split('/').pop() || ''))), embedBudget) })).filter((t) => t.data);
  const sev = { critical: '#c8102e', major: '#b26a00', minor: '#1f5fbf' };
  const status = { new: 'New', regressed: 'Regressed', ongoing: 'Still open' };
  const generated = new Date().toISOString();
  const row = (i) => `<tr><td><b style="color:${sev[i.severity]}">${esc(i.severity)}</b></td><td>${esc(ENGINE[i.engine] || i.engine)}</td><td>${esc(i.title)}${i.triage ? `<br><small>Triage: ${esc(i.triage.state)}${i.triage.note ? ` — ${esc(i.triage.note)}` : ''}</small>` : ''}</td><td>${i.pages.length}</td><td>${esc(issues.previousRunId ? status[i.status] : 'New')}</td></tr>`;
  const visual = issues.findings.filter((f) => f.engine === 'visual');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>QualityLens evidence — ${esc(detail.siteName)} — ${esc(detail.runId)}</title>
<meta name="generator" content="QualityLens">
<style>
  :root { color-scheme: light; }
  body { font: 15px/1.55 "Segoe UI", system-ui, sans-serif; color: #14181f; margin: 0; background: #f4f6fa; }
  main { max-width: 1040px; margin: 0 auto; padding: 32px 20px 60px; }
  header { background: linear-gradient(120deg, #0b1020, #1b2450); color: #fff; padding: 28px 20px; }
  header .in { max-width: 1040px; margin: 0 auto; display: flex; flex-wrap: wrap; gap: 24px; align-items: center; justify-content: space-between; }
  h1 { margin: 0 0 4px; font-size: 26px; } h2 { margin: 32px 0 10px; font-size: 19px; }
  .score { font-size: 54px; font-weight: 800; line-height: 1; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .card { background: #fff; border: 1px solid #dde3ee; border-radius: 10px; padding: 12px 14px; }
  .card b { display: block; font-size: 24px; }
  table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #dde3ee; border-radius: 10px; overflow: hidden; font-size: 13.5px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #edf0f6; vertical-align: top; }
  th { background: #f0f3f9; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #4a5568; }
  .ok { color: #11795c; font-weight: 700; } .bad { color: #c8102e; font-weight: 700; }
  .thumbs { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
  .thumbs figure { margin: 0; background: #fff; border: 1px solid #dde3ee; border-radius: 10px; overflow: hidden; }
  .thumbs img { width: 100%; display: block; } .thumbs figcaption { padding: 6px 10px; font-size: 12px; color: #4a5568; }
  code, .mono { font-family: Consolas, "Cascadia Code", monospace; font-size: 12.5px; word-break: break-all; }
  .seal { background: #fff; border: 1px solid #dde3ee; border-left: 4px solid ${verdict.status === 'intact' ? '#11795c' : '#c8102e'}; border-radius: 10px; padding: 14px 16px; }
  footer { color: #6b7280; font-size: 12.5px; margin-top: 40px; }
  @media print { header { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style></head>
<body>
<header><div class="in">
  <div><div style="opacity:.75;font-size:13px">QualityLens evidence pack</div><h1>${esc(detail.siteName)}</h1>
    <div style="opacity:.85">Run ${esc(detail.runId)} · finished ${esc(detail.finishedAt)} · ${(detail.plan.pages || []).length} pages × ${(detail.plan.viewports || []).length} screens</div></div>
  <div style="text-align:right"><div class="score">${detail.score ?? '—'}</div><div style="opacity:.8">quality score</div></div>
</div></header>
<main>
  <div class="cards">
    <div class="card"><b>${issues.counts.active}</b>open issues</div>
    <div class="card"><b>${issues.counts.new}</b>new</div>
    <div class="card"><b>${issues.counts.regressed}</b>regressed</div>
    <div class="card"><b>${issues.counts.fixed}</b>fixed since last run</div>
    <div class="card"><b>${issues.counts.findings}</b>individual findings</div>
  </div>

  ${budget ? `<h2>Quality budgets — <span class="${budget.passed ? 'ok' : 'bad'}">${budget.passed ? 'all met' : 'broken'}</span></h2>
  <table><tr><th>Budget</th><th>Limit</th><th>Actual</th><th>Result</th></tr>${budget.checks.map((c) => `<tr><td>${esc(c.label)}</td><td>${esc(c.limit)}${esc(c.unit || '')}</td><td>${c.actual == null ? 'not measured' : `${esc(c.actual)}${esc(c.unit || '')}`}</td><td class="${c.passed ? 'ok' : 'bad'}">${c.passed ? 'met' : 'broken'}</td></tr>`).join('')}</table>` : ''}

  <h2>Issues</h2>
  ${issues.issues.length ? `<table><tr><th>Severity</th><th>Check</th><th>Issue</th><th>Pages</th><th>Since last run</th></tr>${issues.issues.slice(0, 300).map(row).join('')}</table>${issues.issues.length > 300 ? `<p>And ${issues.issues.length - 300} more.</p>` : ''}` : '<p>No issues were found.</p>'}
  ${issues.fixed.length ? `<h2>Fixed since the previous run</h2><ul>${issues.fixed.map((i) => `<li>${esc(ENGINE[i.engine] || i.engine)} · ${esc(i.title)}</li>`).join('')}</ul>` : ''}

  ${visual.length ? `<h2>Visual changes</h2><table><tr><th>Page</th><th>Screen</th><th>What changed</th></tr>${visual.map((f) => `<tr><td class="mono">${esc(f.page)}</td><td>${esc((f.devices || []).join(', '))}</td><td>${(f.causes || []).filter((c) => c.kind !== 'shifted').map((c) => `<div><code>${esc(c.selector)}</code> ${esc(c.summary)}</div>`).join('') || esc(f.detail)}</td></tr>`).join('')}</table>` : ''}

  ${thumbs.length ? `<h2>What the browser saw</h2><div class="thumbs">${thumbs.map((t) => `<figure><img src="${t.data}" alt="${esc(t.url)} on ${esc(t.viewport)}"><figcaption>${esc(t.url)} · ${esc(t.viewport)}${t.verdict ? ` · ${esc(t.verdict)}` : ''}</figcaption></figure>`).join('')}</div>` : ''}

  <h2>Evidence seal</h2>
  <div class="seal">
    <p style="margin:0 0 8px"><b class="${verdict.status === 'intact' ? 'ok' : 'bad'}">${verdict.status === 'intact' ? 'Intact' : verdict.status === 'unsealed' ? 'Not sealed' : 'Changed since sealing'}</b> when this pack was generated (${esc(generated)}).
      ${verdict.changed && verdict.changed.length ? `Changed: ${verdict.changed.map(esc).join(', ')}.` : ''}</p>
    ${seal ? `<div class="mono">Files: ${seal.fileCount} · ${Math.round(seal.totalBytes / 1024)} KB<br>Root: ${esc(seal.root)}<br>Chain: ${esc(seal.chain)}<br>Previous run: ${esc(seal.previous ? `${seal.previous.run} (${seal.previous.chain.slice(0, 16)}…)` : 'none — first sealed run')}<br>Signed: ${seal.signature ? 'yes (HMAC-SHA-256)' : 'no'}</div>
    <p style="margin:10px 0 0">To check that the run's files are unchanged, copy the run folder and run <code>qlens verify &lt;run folder&gt;</code> (exit code 0 = intact). The chain value links this run to the previous one, so an edited earlier run breaks the next link.</p>` : ''}
  </div>

  <footer>Generated by QualityLens on ${esc(generated)}. This file is self-contained: it makes no network requests and runs no scripts.</footer>
</main>
</body></html>`;
}

module.exports = { evidencePack };
