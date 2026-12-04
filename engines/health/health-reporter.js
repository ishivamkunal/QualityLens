'use strict';

/**
 * engines/health/health-reporter.js
 *
 * Health / smoke check: "does each page load and look sane?" — no baseline
 * needed. The scan runner grades every page × viewport (see gradeHealth in
 * engines/scan/page-scanner.js); this module aggregates those records and
 * writes health-report.html + health-results.json.
 */

const fs = require('fs');
const path = require('path');
const { esc, safeUrl, renderPage } = require('../report/theme');

const ORDER = { down: 0, untested: 0, 'needs-review': 1, healthy: 2 };
const LABEL = { down: 'Down', untested: 'Not tested', 'needs-review': 'Needs review', healthy: 'Healthy' };
const TONE = { down: 'bad', untested: 'bad', 'needs-review': 'warn', healthy: 'good' };

function readHealthData(dir) {
  const records = [];
  if (!dir || !fs.existsSync(dir)) return records;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (record && record.pageUrl) records.push(record);
    } catch (_) { /* skip corrupt */ }
  }
  return records;
}

/** Group page × viewport records into one entry per page; the worst wins. */
function buildHealthResults(records) {
  const pages = new Map();
  for (const record of records) {
    const key = record.pageLabel || record.pageUrl;
    if (!pages.has(key)) pages.set(key, { pageUrl: record.pageUrl, pageLabel: record.pageLabel || '', verdict: 'healthy', checks: [] });
    const page = pages.get(key);
    const verdict = ORDER[record.verdict] != null ? record.verdict : 'needs-review';
    if (ORDER[verdict] < ORDER[page.verdict]) page.verdict = verdict;
    page.checks.push({ ...record, verdict });
  }
  const list = Array.from(pages.values()).sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict] || a.pageUrl.localeCompare(b.pageUrl));
  const summary = { pages: list.length, checks: records.length, healthy: 0, 'needs-review': 0, untested: 0, down: 0, slowest: null };
  for (const page of list) summary[page.verdict] += 1;
  const timed = records.filter((r) => typeof r.loadMs === 'number').sort((a, b) => b.loadMs - a.loadMs);
  if (timed.length) {
    summary.slowest = { pageUrl: timed[0].pageUrl, viewport: timed[0].viewport, loadMs: timed[0].loadMs };
    summary.medianLoadMs = timed[Math.floor(timed.length / 2)].loadMs;
  }
  return { summary, pages: list };
}

function renderCheck(check) {
  const facts = check.facts || {};
  const timing = facts.timing || {};
  const numbers = [
    check.status != null ? `HTTP ${check.status}` : '',
    check.loadMs != null ? `ready in ${(check.loadMs / 1000).toFixed(1)} s` : '',
    timing.ttfbMs ? `first byte ${timing.ttfbMs} ms` : '',
    facts.firstContentfulPaintMs ? `first paint ${facts.firstContentfulPaintMs} ms` : '',
  ].filter(Boolean).join(' · ');
  const reasons = (check.reasons || []).length
    ? `<ul class="reasons">${check.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`
    : '<span class="loc">No problems found.</span>';
  const shot = check.screenshot
    ? `<a href="${esc(check.screenshot)}" target="_blank" rel="noopener"><img class="shot" loading="lazy" src="${esc(check.screenshot)}" alt="${esc(check.pageLabel || check.pageUrl)} at ${esc(check.viewport)}"></a>`
    : '<span class="loc">No screenshot</span>';
  return `<tr data-verdict="${esc(check.verdict)}">
    <td><strong>${esc(check.viewport)}</strong><br><span class="loc">${esc(check.viewportSize || '')}</span></td>
    <td><span class="badge ${TONE[check.verdict]}">${LABEL[check.verdict]}</span><br><span class="loc">${esc(numbers)}</span></td>
    <td>${facts.h1Text ? `<strong>${esc(facts.h1Text)}</strong><br>` : ''}<span class="loc">${esc(facts.title || '')}</span>${reasons}</td>
    <td>${shot}</td>
  </tr>`;
}

function renderHtml(results, meta) {
  const s = results.summary;
  const tone = s.down || s.untested ? 'issues' : s['needs-review'] ? 'review' : 'clean';
  const verdict = s.down
    ? `${s.down} page${s.down === 1 ? '' : 's'} down`
    : s.untested
      ? `${s.untested} page${s.untested === 1 ? '' : 's'} not tested (access refused)`
      : s['needs-review']
        ? `${s['needs-review']} page${s['needs-review'] === 1 ? '' : 's'} need review`
        : `All ${s.pages} page${s.pages === 1 ? '' : 's'} healthy`;

  const pagesHtml = results.pages.map((page) => {
    const link = safeUrl(page.pageUrl);
    return `<details class="page" data-verdict="${esc(page.verdict)}"${page.verdict !== 'healthy' ? ' open' : ''}>
      <summary><span class="badge ${TONE[page.verdict]}">${LABEL[page.verdict]}</span>
        ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(page.pageUrl)}</a>` : esc(page.pageUrl)}
        <span class="spacer"></span><span class="meta">${page.checks.length} screen size${page.checks.length === 1 ? '' : 's'}</span></summary>
      <table><thead><tr><th>Screen</th><th>Result</th><th>Page</th><th>Screenshot</th></tr></thead>
      <tbody>${page.checks.map(renderCheck).join('')}</tbody></table>
    </details>`;
  }).join('');

  const body = `
<div class="verdict ${tone}">${esc(verdict)}</div>
<div class="tiles" role="group" aria-label="Filter by result">
  <button class="tile" data-filter="all" aria-pressed="true"><div class="n">${s.pages}</div><div class="l">Pages</div></button>
  <button class="tile bad" data-filter="down" aria-pressed="false"><div class="n">${s.down}</div><div class="l">Down</div></button>
  <button class="tile bad" data-filter="untested" aria-pressed="false"><div class="n">${s.untested}</div><div class="l">Not tested</div></button>
  <button class="tile warn" data-filter="needs-review" aria-pressed="false"><div class="n">${s['needs-review']}</div><div class="l">Needs review</div></button>
  <button class="tile good" data-filter="healthy" aria-pressed="false"><div class="n">${s.healthy}</div><div class="l">Healthy</div></button>
</div>
${s.slowest ? `<p class="loc">Slowest: ${esc(s.slowest.pageUrl)} (${esc(s.slowest.viewport)}) — ${(s.slowest.loadMs / 1000).toFixed(1)} s. Median ${(s.medianLoadMs / 1000).toFixed(1)} s.</p>` : ''}
<div id="pages">${pagesHtml || '<div class="empty">No pages were checked.</div>'}</div>`;

  const script = `
document.querySelectorAll('.tile').forEach(function (tile) {
  tile.addEventListener('click', function () {
    var f = tile.getAttribute('data-filter');
    document.querySelectorAll('.tile').forEach(function (t) { t.setAttribute('aria-pressed', String(t === tile)); });
    document.querySelectorAll('details.page').forEach(function (d) {
      d.style.display = (f === 'all' || d.getAttribute('data-verdict') === f) ? '' : 'none';
    });
  });
});`;

  return renderPage({ title: 'Health check', siteName: meta.siteName, generatedAt: meta.generatedAt, subtitle: `${s.checks} page × screen checks`, body, script });
}

/**
 * @param {string} dataDir  health-data directory written by the scan runner
 * @param {{htmlPath:string, jsonPath:string, siteName?:string}} meta
 */
function writeHealthReport(dataDir, meta) {
  const results = buildHealthResults(readHealthData(dataDir));
  const generatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(meta.htmlPath), { recursive: true });
  if (meta.jsonPath) fs.writeFileSync(meta.jsonPath, JSON.stringify({ generatedAt, ...results }, null, 2), 'utf8');
  fs.writeFileSync(meta.htmlPath, renderHtml(results, { ...meta, generatedAt }), 'utf8');
  return { htmlPath: meta.htmlPath, jsonPath: meta.jsonPath, summary: results.summary };
}

module.exports = { writeHealthReport, buildHealthResults, readHealthData };
