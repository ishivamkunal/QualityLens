'use strict';

const fs = require('fs');
const path = require('path');
const { TOKENS_CSS } = require('../report/theme');

/**
 * engines/console/console-reporter.js
 * Writes a self-contained console-report.html + console-results.json from the
 * per-page console-error data collected during the capture pass.
 */

const TYPE_LABEL = {
  'js-exception': 'JS exception',
  'console.error': 'console.error',
  'promise-rejection': 'Promise rejection',
  'http-error': 'Failed request (HTTP)',
  'network-failure': 'Network failure',
};

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Build page records with per-page deduped errors + a run-wide total.
 * @param {Array} pages [{ pageUrl, pageLabel, errors:[{type,message,location}] }]
 * @returns {{ pages, totalErrors, pagesWithErrors }}
 */
function buildData(pages) {
  const seen = new Set();
  let totalErrors = 0;
  let pagesWithErrors = 0;
  const out = [];

  // The scan runner writes one record per page × screen size. Fold them into
  // one record per page and remember which screens showed each error.
  const merged = new Map();
  for (const page of pages || []) {
    const key = page.pageUrl || page.pageLabel;
    if (!merged.has(key)) merged.set(key, { pageUrl: page.pageUrl, pageLabel: (page.pageLabel || page.pageUrl || '').replace(/ \([^)]*\)$/, ''), errors: new Map() });
    const target = merged.get(key);
    for (const e of (page.errors || [])) {
      const id = `${e.type}|${e.message}|${String(e.location || '').split('?')[0]}`;
      if (!target.errors.has(id)) target.errors.set(id, { ...e, devices: [] });
      if (page.viewport && !target.errors.get(id).devices.includes(page.viewport)) target.errors.get(id).devices.push(page.viewport);
    }
  }
  pages = Array.from(merged.values()).map((p) => ({ ...p, errors: Array.from(p.errors.values()) }));

  for (const page of pages || []) {
    let origin = '';
    try { origin = new URL(page.pageUrl).origin; } catch (_) { origin = page.pageUrl || ''; }
    const rows = [];
    for (const e of (page.errors || [])) {
      const locKey = String(e.location || '').split('?')[0];
      const key = `${origin}|${e.type}|${e.message}|${locKey}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(e);
    }
    if (rows.length) pagesWithErrors += 1;
    totalErrors += rows.length;
    out.push({ pageUrl: page.pageUrl, pageLabel: page.pageLabel || page.pageUrl, errors: rows });
  }
  return { pages: out, totalErrors, pagesWithErrors };
}

function renderHtml(data, meta) {
  const clean = data.totalErrors === 0;
  const verdictClass = clean ? 'clean' : 'issues';
  const verdictText = clean
    ? 'No console errors detected'
    : `${data.totalErrors} console error${data.totalErrors === 1 ? '' : 's'} across ${data.pagesWithErrors} page${data.pagesWithErrors === 1 ? '' : 's'}`;

  const pagesHtml = (data.pages || []).map((p) => {
    if (!p.errors.length) return '';
    const rows = p.errors.map((e) => `
      <tr class="row" data-type="${escapeHtml(e.type)}">
        <td><span class="cat cat-${e.type}">${escapeHtml(TYPE_LABEL[e.type] || e.type)}</span></td>
        <td class="msg">${escapeHtml(e.message)}</td>
        <td class="loc">${escapeHtml(e.location || '—')}</td>
      </tr>`).join('');
    return `<details class="page" open><summary>${p.pageUrl
        ? `<a href="${escapeHtml(p.pageUrl)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(p.pageLabel)}</a>`
        : escapeHtml(p.pageLabel)}
        <span class="host">${p.errors.length} error(s)</span></summary>
      <table><thead><tr><th>Type</th><th>Message</th><th>Location</th></tr></thead><tbody>${rows}</tbody></table>
    </details>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Console Errors — QualityLens</title>
<style>
${TOKENS_CSS}
  * { box-sizing:border-box; }
  body { margin:0; font:400 14px/1.55 var(--font); background:var(--bg); color:var(--text); -webkit-font-smoothing:antialiased; }
  header { max-width:1280px; margin:0 auto; padding:40px 32px 24px; border-bottom:1px solid var(--text);
           display:flex; align-items:flex-end; gap:16px; flex-wrap:wrap; }
  h1 { margin:0; font-size:34px; font-weight:400; letter-spacing:-.035em; line-height:1.1; width:100%; }
  .verdict { display:inline-flex; align-items:center; gap:8px; font-size:14px; }
  .verdict::before { content:""; width:9px; height:9px; border-radius:2px; background:currentColor; }
  .verdict.clean { color:var(--good); }
  .verdict.issues { color:var(--bad); }
  .meta { color:var(--muted); font-size:13px; margin-left:auto; text-align:right; }
  main { max-width:1280px; margin:0 auto; padding:24px 32px 64px; }
  .empty { margin:24px 0; padding:16px 20px; border-radius:var(--radius); background:var(--good-bg); color:var(--good); font-size:14px; }
  .scope { color:var(--muted); font-size:13px; margin:0 0 16px; }
  .page { border-top:1px solid var(--line); }
  .page:last-of-type { border-bottom:1px solid var(--line); }
  .page > summary { cursor:pointer; padding:14px 4px; font-weight:500; list-style:none; display:flex; align-items:center; gap:10px; }
  .page > summary::-webkit-details-marker { display:none; }
  .page > summary a { color:var(--accent); text-decoration:none; }
  .page > summary .host { margin-left:auto; color:var(--muted); font-weight:400; font-size:13px; }
  table { width:100%; border-collapse:collapse; font-size:13px; margin-bottom:16px; }
  th, td { text-align:left; padding:10px 12px; border-bottom:1px solid var(--line); vertical-align:top; }
  th { color:var(--muted); font-weight:400; border-bottom-color:var(--text); }
  .cat { display:inline-flex; align-items:center; gap:6px; font-size:13px; white-space:nowrap; }
  .cat::before { content:""; width:7px; height:7px; border-radius:2px; background:currentColor; }
  .cat-js-exception { color:var(--bad); }
  .cat-promise-rejection { color:var(--warn); }
  .cat-console\\.error { color:var(--info); }
  .cat-http-error { color:var(--accent); }
  .cat-network-failure { color:var(--muted); }
  .msg { font-family:var(--mono); font-size:12px; word-break:break-word; }
  .loc { color:var(--muted); font-family:var(--mono); font-size:12px; word-break:break-all; }
  .filters { display:flex; flex-wrap:wrap; gap:8px; margin:0 0 16px; }
  .chip { background:var(--panel); color:var(--text); border:1px solid var(--line-strong); border-radius:999px;
          height:32px; padding:0 12px; font:inherit; font-size:13px; cursor:pointer; }
  .chip:hover { background:var(--panel-2); }
  .chip.active { background:var(--accent-bg); border-color:var(--accent); }
  @media (max-width:720px) { header, main { padding-left:16px; padding-right:16px; } h1 { font-size:28px; } }
</style>
</head>
<body>
<header>
  <h1>Browser errors</h1>
  <span class="verdict ${verdictClass}">${escapeHtml(verdictText)}</span>
  <div class="meta">${escapeHtml(meta.siteName || '')}<br>generated ${escapeHtml(meta.generatedAt ? new Date(meta.generatedAt).toUTCString().replace(/:\d\d GMT$/, ' UTC') : '')}</div>
</header>
<main>
  <p class="scope">Captures uncaught JS exceptions, the site's own console.error() calls, and unhandled promise
    rejections on page load (+ the lazy-load scroll). Network/CORS/deprecation noise and third-party
    (analytics/consent) origins are filtered out. Interaction-only errors (clicks/modals) are not covered.
    Errors thrown during the cookie/access gate transition (before the gate is cleared) are included, since
    they are genuine errors that occurred on the way to the content.</p>
  ${data.totalErrors === 0
    ? '<div class="empty">No genuine browser errors were detected on any captured page.</div>'
    : '<div class="filters" id="cfilters"></div>' + pagesHtml}
</main>
<script>
(function () {
  var rows = Array.prototype.slice.call(document.querySelectorAll('tr.row'));
  var bar = document.getElementById('cfilters');
  if (!rows.length || !bar) return;
  var LABEL = { 'js-exception': 'JS exception', 'promise-rejection': 'Promise rejection', 'console.error': 'console.error' };
  var counts = {};
  rows.forEach(function (r) { var t = r.getAttribute('data-type'); counts[t] = (counts[t] || 0) + 1; });
  function chip(key, label, n) { return '<button class="chip" data-f="' + key + '">' + label + (n != null ? ' (' + n + ')' : '') + '</button>'; }
  bar.innerHTML = chip('all', 'All', rows.length) + Object.keys(counts).map(function (t) { return chip(t, LABEL[t] || t, counts[t]); }).join('');
  function apply(f) {
    rows.forEach(function (r) { r.style.display = (f === 'all' || r.getAttribute('data-type') === f) ? '' : 'none'; });
    Array.prototype.slice.call(document.querySelectorAll('details.page')).forEach(function (d) {
      var any = false;
      Array.prototype.slice.call(d.querySelectorAll('tr.row')).forEach(function (r) { if (r.style.display !== 'none') any = true; });
      d.style.display = any ? '' : 'none';
    });
    Array.prototype.slice.call(bar.querySelectorAll('.chip')).forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-f') === f); });
  }
  bar.addEventListener('click', function (e) { var b = e.target.closest('.chip'); if (b) apply(b.getAttribute('data-f')); });
  apply('all');
})();
</script>
</body>
</html>`;
}

/**
 * @param {Array} pages page records [{ pageUrl, pageLabel, errors:[] }]
 * @param {Object} meta { siteName, backstopData }
 * @returns {{ htmlPath, jsonPath, summary:{ totalErrors, pagesWithErrors } }}
 */
function writeConsoleReport(pages, meta = {}) {
  const backstopData = meta.backstopData || path.join(process.cwd(), 'backstop_data');
  fs.mkdirSync(backstopData, { recursive: true });
  const data = buildData(pages);
  const generatedAt = new Date().toISOString();

  const jsonPath = meta.jsonPath || path.join(backstopData, 'console-results.json');
  const htmlPath = meta.htmlPath || path.join(backstopData, 'console-report.html');
  fs.writeFileSync(jsonPath, JSON.stringify({ generatedAt, ...data }, null, 2), 'utf8');
  fs.writeFileSync(htmlPath, renderHtml(data, { ...meta, generatedAt }), 'utf8');

  return { htmlPath, jsonPath, summary: { totalErrors: data.totalErrors, pagesWithErrors: data.pagesWithErrors } };
}

/**
 * Write console-report.xlsx (a real Excel workbook) so developers can filter,
 * sort and triage the errors. Two sheets: a Summary and a colour-coded Errors
 * table (Page · Type · Message · Location) with an auto-filter and frozen
 * header. Fail-open: if exceljs is not installed, returns null and the HTML
 * report still stands.
 * @returns {Promise<string|null>} the .xlsx path, or null if it could not be written.
 */
async function writeConsoleExcel(pages, meta = {}) {
  let ExcelJS;
  try { ExcelJS = require('exceljs'); } catch (_) { return null; }

  const backstopData = meta.backstopData || path.join(process.cwd(), 'backstop_data');
  fs.mkdirSync(backstopData, { recursive: true });
  const data = buildData(pages);
  const xlsxPath = meta.xlsxPath || path.join(backstopData, 'console-report.xlsx');

  const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF11202E' } };
  const HEADER_FONT = { bold: true, color: { argb: 'FFFFFFFF' } };
  // Severity colours mirror the HTML report.
  const TYPE_COLOR = {
    'js-exception': 'FFF85149',       // red
    'promise-rejection': 'FFD29922',  // amber
    'console.error': 'FF58A6FF',      // blue
    'http-error': 'FFF0883E',         // orange
    'network-failure': 'FFBC8CFF',    // violet
  };

  const wb = new ExcelJS.Workbook();
  wb.creator = 'QualityLens';
  try { wb.created = new Date(); } catch (_) { /* ignore */ }

  // --- Summary sheet ---
  const sum = wb.addWorksheet('Summary');
  sum.columns = [{ header: 'Field', key: 'k', width: 24 }, { header: 'Value', key: 'v', width: 70 }];
  sum.getRow(1).font = HEADER_FONT;
  sum.getRow(1).fill = HEADER_FILL;
  sum.addRow({ k: 'Site', v: meta.siteName || '' });
  sum.addRow({ k: 'Generated', v: new Date().toISOString() });
  sum.addRow({ k: 'Total console errors', v: data.totalErrors });
  sum.addRow({ k: 'Pages with errors', v: data.pagesWithErrors });
  sum.addRow({ k: 'Pages scanned', v: (data.pages || []).length });

  // --- Errors sheet ---
  const ws = wb.addWorksheet('Errors');
  ws.columns = [
    { header: 'Page', key: 'page', width: 44 },
    { header: 'Type', key: 'type', width: 20 },
    { header: 'Message', key: 'message', width: 90 },
    { header: 'Location', key: 'location', width: 55 },
  ];
  ws.getRow(1).font = HEADER_FONT;
  ws.getRow(1).fill = HEADER_FILL;
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.getColumn('message').alignment = { wrapText: true, vertical: 'top' };
  ws.getColumn('location').alignment = { wrapText: true, vertical: 'top' };
  ws.getColumn('page').alignment = { vertical: 'top' };

  for (const p of (data.pages || [])) {
    for (const e of (p.errors || [])) {
      const row = ws.addRow({
        page: p.pageLabel || p.pageUrl,
        type: TYPE_LABEL[e.type] || e.type,
        message: e.message,
        location: e.location || '',
      });
      const cell = row.getCell('type');
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TYPE_COLOR[e.type] || 'FF6E7681' } };
      cell.font = { bold: true, color: { argb: 'FF0B0F14' } };
    }
  }
  ws.autoFilter = { from: 'A1', to: 'D1' };
  if (data.totalErrors === 0) ws.addRow({ page: '(no console errors detected)', type: '', message: '', location: '' });

  await wb.xlsx.writeFile(xlsxPath);
  return xlsxPath;
}

module.exports = { writeConsoleReport, writeConsoleExcel, buildData };
