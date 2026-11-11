'use strict';

/**
 * engines/image/image-reporter.js
 *
 * analyzeImages(): merges the per page × viewport files written by the scan
 * runner, verifies every image that was not already checked in-browser
 * (cross-origin CDNs, srcset candidates), and classifies each one.
 *
 * writeImageReport(): image-report.html (thumbnails, filters, CSV export)
 * plus image-results.json.
 */

const fs = require('fs');
const path = require('path');
const { classifyImage } = require('./collector');
const { resolveUrl } = require('../link/validator');
const { esc, safeUrl, jsonForScript, renderPage } = require('../report/theme');

const LABEL = { broken: 'Broken', blocked: 'Restricted', ok: 'OK', unchecked: 'Not checked', data: 'Inline data' };
const TONE = { broken: 'bad', blocked: 'warn', ok: 'good', unchecked: 'muted', data: 'muted' };
const ORDER = { broken: 0, blocked: 1, unchecked: 2, ok: 3, data: 4 };

function readImageFiles(dir) {
  const files = [];
  if (!dir || !fs.existsSync(dir)) return files;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (data && Array.isArray(data.images)) files.push(data);
    } catch (_) { /* skip corrupt */ }
  }
  return files;
}

/**
 * @param {string} imageDataDir
 * @param {{authorization?:string, authHosts?:string[], maxServerChecks?:number, isCancelled?:Function, resolve?:Function}} opts
 */
async function analyzeImages(imageDataDir, opts = {}) {
  const files = readImageFiles(imageDataDir);
  const resolve = opts.resolve || resolveUrl;

  // 1. In-browser evidence for a URL is trusted wherever that URL appears.
  const evidence = new Map();
  for (const file of files) {
    for (const [href, result] of Object.entries(file.evidence || {})) {
      if (!evidence.has(href)) evidence.set(href, { ...result, inBrowser: true });
    }
  }

  // 2. Everything else is verified from here: CDN-hosted and candidate images.
  const pending = new Set();
  for (const file of files) {
    for (const img of file.images) {
      if (!img.isDataURI && !evidence.has(img.href) && /^https?:\/\//i.test(img.href)) pending.add(img.href);
    }
  }
  const queue = Array.from(pending).slice(0, opts.maxServerChecks || 3000);
  const authHosts = new Set((opts.authHosts || []).map((h) => String(h).toLowerCase()));
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      if (opts.isCancelled && opts.isCancelled()) return;
      const href = queue[cursor];
      cursor += 1;
      let host = '';
      try { host = new URL(href).hostname.toLowerCase(); } catch (_) { /* ignore */ }
      try {
        const r = await resolve(href, { authorization: authHosts.has(host) ? opts.authorization : '', timeoutMs: 12000 });
        evidence.set(href, r.error
          ? { status: 0, error: /timeout/i.test(r.error) ? 'timeout' : r.error, finalUrl: r.finalUrl }
          : { status: r.status, finalUrl: r.finalUrl, contentType: r.contentType || '' });
      } catch (e) {
        evidence.set(href, { status: 0, error: e.message });
      }
    }
  };
  await Promise.all(new Array(Math.min(8, queue.length || 1)).fill(0).map(worker));

  // 3. One record per page; an image seen on several viewports is one row.
  const pages = new Map();
  for (const file of files) {
    const key = file.pageLabel || file.requestedUrl || file.pageUrl;
    if (!pages.has(key)) pages.set(key, { pageUrl: file.requestedUrl || file.pageUrl, pageLabel: file.pageLabel || '', devices: [], images: new Map() });
    const page = pages.get(key);
    const device = file.viewport || 'desktop';
    if (!page.devices.includes(device)) page.devices.push(device);
    for (const img of file.images) {
      const existing = page.images.get(img.href);
      if (existing) {
        if (!existing.devices.includes(device)) existing.devices.push(device);
        if (img.source === 'img' && existing.source !== 'img') Object.assign(existing, img, { devices: existing.devices });
        existing.missingAlt = existing.missingAlt || img.missingAlt;
      } else {
        page.images.set(img.href, { ...img, devices: [device] });
      }
    }
  }

  const summary = { pages: pages.size, total: 0, broken: 0, blocked: 0, ok: 0, unchecked: 0, data: 0, softNotFound: 0, missingAlt: 0 };
  const pageList = Array.from(pages.values()).map((page) => {
    const images = Array.from(page.images.values())
      .map((img) => classifyImage(img, evidence.get(img.href)))
      .sort((a, b) => ORDER[a.category] - ORDER[b.category] || a.href.localeCompare(b.href));
    for (const img of images) {
      summary.total += 1;
      summary[img.category] = (summary[img.category] || 0) + 1;
      if (img.softNotFound) summary.softNotFound += 1;
      if (img.missingAlt && img.source === 'img') summary.missingAlt += 1;
    }
    return {
      pageUrl: page.pageUrl,
      pageLabel: page.pageLabel,
      devices: page.devices,
      broken: images.filter((i) => i.broken).length,
      images,
    };
  }).sort((a, b) => b.broken - a.broken || a.pageUrl.localeCompare(b.pageUrl));

  // Kept for older readers of image-results.json.
  summary.totalImages = summary.total;
  return { summary, pages: pageList };
}

function renderRow(img) {
  const link = safeUrl(img.href);
  const dims = img.isDataURI
    ? '<span class="loc">inline</span>'
    : img.source === 'img'
      ? `${img.clientWidth || 0} × ${img.clientHeight || 0} px<br><span class="loc">natural ${img.naturalWidth || 0} × ${img.naturalHeight || 0}</span>`
      : '<span class="loc">srcset / lazy candidate</span>';
  const status = [
    `<span class="badge ${TONE[img.category]}">${LABEL[img.category]}</span>`,
    img.httpStatus ? `<span class="loc">HTTP ${img.httpStatus}</span>` : '',
    img.reason ? `<span class="loc">${esc(img.reason)}</span>` : '',
    img.missingAlt && img.source === 'img' ? '<span class="badge warn">No alt text</span>' : '',
  ].filter(Boolean).join('<br>');
  const preview = link && !img.broken
    ? `<img class="thumb" loading="lazy" src="${esc(link)}" alt="">`
    : '<div class="thumb"></div>';
  return `<tr data-cat="${esc(img.category)}" data-alt="${img.missingAlt && img.source === 'img' ? '1' : '0'}">
    <td>${preview}</td>
    <td>${status}</td>
    <td>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener" class="mono">${esc(img.href)}</a>` : `<span class="mono">${esc(String(img.href).slice(0, 80))}…</span>`}
      <br><span class="loc">${img.alt ? 'alt: “' + esc(img.alt.slice(0, 120)) + '”' : (img.missingAlt ? 'no alt attribute' : 'alt=""  (decorative)')}${img.verifiedInBrowser ? ' · checked in-browser' : ''}</span></td>
    <td>${dims}<br><span class="loc">${esc((img.devices || []).join(', '))}</span></td>
    <td><span class="loc">${esc(img.section || '—')}</span><br><span class="mono">${esc(img.selector || '')}</span></td>
  </tr>`;
}

function renderHtml(results, meta) {
  const s = results.summary;
  const tone = s.broken ? 'issues' : (s.missingAlt || s.blocked) ? 'review' : 'clean';
  const verdict = s.broken
    ? `${s.broken} broken image${s.broken === 1 ? '' : 's'}`
    : s.missingAlt
      ? `No broken images · ${s.missingAlt} without alt text`
      : `All ${s.total} image${s.total === 1 ? '' : 's'} load`;

  const pagesHtml = results.pages.map((page, i) => {
    const link = safeUrl(page.pageUrl);
    return `<details class="page"${page.broken || i === 0 ? ' open' : ''}>
      <summary>${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(page.pageUrl)}</a>` : esc(page.pageUrl)}
        <span class="spacer"></span>
        ${page.broken ? `<span class="badge bad">${page.broken} broken</span>` : ''}
        <span class="meta">${page.images.length} image${page.images.length === 1 ? '' : 's'}</span></summary>
      <table><thead><tr><th>Preview</th><th>Status</th><th>Image</th><th>Size</th><th>Where</th></tr></thead>
      <tbody>${page.images.map(renderRow).join('')}</tbody></table>
    </details>`;
  }).join('');

  const tile = (filter, n, label, cls) =>
    `<button class="tile ${cls}" data-filter="${filter}" aria-pressed="${filter === 'all'}"><div class="n">${n}</div><div class="l">${label}</div></button>`;

  const body = `
<div class="verdict ${tone}">${esc(verdict)}</div>
<div class="tiles" role="group" aria-label="Filter images">
  ${tile('all', s.total, 'All images', '')}
  ${tile('broken', s.broken, 'Broken', 'bad')}
  ${tile('blocked', s.blocked, 'Restricted', 'warn')}
  ${tile('alt', s.missingAlt, 'No alt text', 'warn')}
  ${tile('ok', s.ok, 'OK', 'good')}
</div>
<div class="toolbar">
  <input id="search" type="search" placeholder="Filter by URL or alt text" aria-label="Filter by URL or alt text">
  <button class="btn" id="csv" type="button">Download CSV</button>
  ${s.softNotFound ? `<span class="loc">${s.softNotFound} soft-404 (HTML returned instead of an image)</span>` : ''}
</div>
<div id="pages">${pagesHtml || '<div class="empty">No images were found on the checked pages.</div>'}</div>`;

  const script = `
var DATA = ${jsonForScript(results)};
var active = 'all', query = '';
function apply() {
  document.querySelectorAll('details.page').forEach(function (page) {
    var any = false;
    page.querySelectorAll('tbody tr').forEach(function (row) {
      var matchCat = active === 'all' || (active === 'alt' ? row.getAttribute('data-alt') === '1' : row.getAttribute('data-cat') === active);
      var matchText = !query || row.textContent.toLowerCase().indexOf(query) !== -1;
      row.style.display = matchCat && matchText ? '' : 'none';
      if (matchCat && matchText) any = true;
    });
    page.style.display = any ? '' : 'none';
    if (any && (active !== 'all' || query)) page.open = true;
  });
}
document.querySelectorAll('.tile').forEach(function (tile) {
  tile.addEventListener('click', function () {
    active = tile.getAttribute('data-filter');
    document.querySelectorAll('.tile').forEach(function (t) { t.setAttribute('aria-pressed', String(t === tile)); });
    apply();
  });
});
document.getElementById('search').addEventListener('input', function (e) { query = e.target.value.trim().toLowerCase(); apply(); });
document.getElementById('csv').addEventListener('click', function () {
  var cell = function (v) { v = String(v == null ? '' : v); if (/^[=+\\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  var rows = [['Page', 'Image URL', 'Result', 'HTTP status', 'Reason', 'Alt text', 'Missing alt', 'Screens', 'Section', 'Selector']];
  DATA.pages.forEach(function (p) { p.images.forEach(function (i) {
    rows.push([p.pageUrl, i.isDataURI ? '(inline data)' : i.href, i.category, i.httpStatus || '', i.reason || '', i.alt || '', i.missingAlt ? 'yes' : 'no', (i.devices || []).join(' + '), i.section || '', i.selector || '']);
  }); });
  var blob = new Blob(['\\ufeff' + rows.map(function (r) { return r.map(cell).join(','); }).join('\\r\\n')], { type: 'text/csv' });
  var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'image-report.csv'; a.click(); URL.revokeObjectURL(a.href);
});`;

  return renderPage({ title: 'Image check', siteName: meta.siteName, generatedAt: meta.generatedAt, subtitle: `${s.pages} page${s.pages === 1 ? '' : 's'}`, body, script });
}

function writeImageReport(results, meta = {}) {
  const outputPath = meta.outputPath || path.join(process.cwd(), 'backstop_data', 'image-report.html');
  const generatedAt = new Date().toISOString();
  // Inline data URIs can be megabytes; keep the report light.
  const trimmed = {
    summary: results.summary,
    pages: (results.pages || []).map((page) => ({
      ...page,
      images: page.images.map((img) => (img.isDataURI ? { ...img, href: img.href.slice(0, 64), rawSrc: '' } : img)),
    })),
  };
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, renderHtml(trimmed, { ...meta, generatedAt }), 'utf8');
  if (meta.jsonPath) {
    fs.mkdirSync(path.dirname(meta.jsonPath), { recursive: true });
    fs.writeFileSync(meta.jsonPath, JSON.stringify({ generatedAt, ...trimmed }, null, 2), 'utf8');
  }
  return outputPath;
}

module.exports = { analyzeImages, writeImageReport, readImageFiles };
