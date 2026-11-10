'use strict';

/**
 * engines/image/image-reporter.js
 *
 * Produces a self-contained HTML report for broken/missing images.
 * Embedding all data as JSON so the report works offline.
 */

const fs = require('fs');
const path = require('path');

function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function imageIcon(img) {
  const isBroken = img.broken || img.httpBroken || img.dimBroken;
  if (isBroken) return '<span class="badge badge-broken">BROKEN</span>';
  return '<span class="badge badge-ok">OK</span>';
}

function renderHtml(results, meta) {
  const pages = (results && results.pages) ? results.pages : { pages: [] };
  const pageList = Array.isArray(pages) ? pages : (pages.pages || []);

  let totalOk = 0, totalBroken = 0, totalExternal = 0, totalSvg = 0, totalData = 0;
  pageList.forEach(p => {
    (p.images || []).forEach(img => {
      if (img.isSVG) totalSvg++;
      else if (img.isDataURI) totalData++;
      else if (img.broken || img.httpBroken || img.dimBroken) totalBroken++;
      else if (img.category === 'external') totalExternal++;
      else totalOk++;
    });
  });
  const totalAll = totalOk + totalBroken + totalExternal + totalSvg + totalData;

  const DATA = JSON.stringify(results);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Image Report — ${meta.siteName || 'QualityLens'}</title>
<style>
  :root { --bg:#0f1419; --panel:#1a2230; --text:#e9eff7; --muted:#8b98ac; --line:#26303f;
    --good:#3fb950; --warn:#d9a520; --bad:#f85149; --accent:#5aa6ff; --radius:10px; }
  * { box-sizing:border-box; margin:0; padding:0; }
  body { font:14px/1.5 'Inter','Segoe UI',system-ui,sans-serif; color:var(--text); background:var(--bg); padding:24px 28px 60px; }
  h1 { font-size:20px; margin-bottom:4px; }
  .sub { color:var(--muted); font-size:12px; margin-bottom:20px; }
  .tiles { display:flex; gap:12px; flex-wrap:wrap; margin-bottom:24px; }
  .tile { background:var(--panel); border-radius:var(--radius); padding:16px 22px; min-width:100px; text-align:center; cursor:pointer; transition:box-shadow .15s; border:1px solid var(--line); }
  .tile:hover { box-shadow:0 4px 14px rgba(0,0,0,.35); }
  .tile .n { font-size:28px; font-weight:700; }
  .tile .l { font-size:11px; color:var(--muted); margin-top:2px; text-transform:uppercase; letter-spacing:.05em; }
  .tile.ok .n { color:var(--good); }
  .tile.broken .n { color:var(--bad); }
  .tile.external .n { color:var(--accent); }
  .tile.svg .n { color:var(--warn); }
  .tile.data .n { color:var(--muted); }
  .tile.active { border-color:var(--accent); box-shadow:0 0 0 2px rgba(90,166,255,.25); }
  .tile.dim { opacity:.35; }
  .page { margin-bottom:28px; }
  .page summary { font-size:15px; font-weight:600; padding:10px 14px; background:var(--panel); border-radius:var(--radius); cursor:pointer; display:flex; align-items:center; gap:10px; border:1px solid var(--line); }
  .page summary .cnt { margin-left:auto; font-size:12px; color:var(--muted); }
  .page summary .cnt .b { color:var(--bad); }
  .page details[open] summary { border-radius:var(--radius) var(--radius) 0 0; }
  .page table { width:100%; border-collapse:collapse; background:var(--panel); border-radius:0 0 var(--radius) var(--radius); overflow:hidden; border:1px solid var(--line); border-top:none; }
  .page th { text-align:left; padding:8px 14px; font-size:11px; text-transform:uppercase; letter-spacing:.04em; color:var(--muted); background:rgba(0,0,0,.15); }
  .page td { padding:8px 14px; font-size:12px; border-top:1px solid var(--line); vertical-align:top; }
  .page tr:hover td { background:rgba(90,166,255,.04); }
  .row-broken td { background:rgba(248,81,73,.06); }
  .row-broken:hover td { background:rgba(248,81,73,.10); }
  a { color:var(--accent); word-break:break-all; }
  .badge { font-size:10px; font-weight:700; padding:2px 8px; border-radius:6px; text-transform:uppercase; letter-spacing:.04em; white-space:nowrap; }
  .badge-ok { background:rgba(63,185,80,.16); color:var(--good); }
  .badge-broken { background:rgba(248,81,73,.16); color:var(--bad); }
  .loc { color:var(--muted); font-size:11px; }
  .dim-link { color:var(--muted); font-size:11px; word-break:break-all; }
  .legend { display:flex; gap:16px; flex-wrap:wrap; margin-bottom:18px; font-size:12px; color:var(--muted); }
  .legend span { display:flex; align-items:center; gap:4px; }
  .legend .dot { width:8px; height:8px; border-radius:50%; display:inline-block; }
  .dot-broken { background:var(--bad); }
  .dot-ok { background:var(--good); }
  .dot-ext { background:var(--accent); }
  .dot-svg { background:var(--warn); }
  .dot-data { background:var(--muted); }
  details summary::-webkit-details-marker { display:none; }
</style>
</head>
<body>
<h1>🖼 Image Report</h1>
<div class="sub">${meta.siteName || 'QualityLens'} — ${pageList.length} page(s) — generated ${new Date().toISOString()}</div>
<div class="legend">
  <span><span class="dot dot-broken"></span> Broken (HTTP 4xx/5xx, fetch fail, or 0×0 dimensions)</span>
  <span><span class="dot dot-ok"></span> OK</span>
  <span><span class="dot dot-ext"></span> External</span>
  <span><span class="dot dot-svg"></span> SVG (skipped)</span>
  <span><span class="dot dot-data"></span> Data URI</span>
</div>
<div class="tiles">
  <div class="tile broken" data-filter="broken" onclick="filterCat('broken')">
    <div class="n">${totalBroken}</div><div class="l">Broken</div>
  </div>
  <div class="tile ok" data-filter="ok" onclick="filterCat('ok')">
    <div class="n">${totalOk}</div><div class="l">OK</div>
  </div>
  <div class="tile external" data-filter="external" onclick="filterCat('external')">
    <div class="n">${totalExternal}</div><div class="l">External</div>
  </div>
  <div class="tile svg" data-filter="svg" onclick="filterCat('svg')">
    <div class="n">${totalSvg}</div><div class="l">SVG</div>
  </div>
  <div class="tile data" data-filter="data" onclick="filterCat('data')">
    <div class="n">${totalData}</div><div class="l">Data URI</div>
  </div>
  <div class="tile" data-filter="all" onclick="filterCat('all')">
    <div class="n">${totalAll}</div><div class="l">Total</div>
  </div>
</div>
<div id="pages">${renderPages(pageList)}</div>
<script type="application/json" id="img-data">${DATA}</script>
<script>
const DATA = JSON.parse(document.getElementById('img-data').textContent);
function filterCat(cat) {
  document.querySelectorAll('.tile').forEach(t => t.classList.remove('active'));
  document.querySelector('.tile[data-filter="' + cat + '"]').classList.add('active');
  document.querySelectorAll('.page').forEach(p => {
    if (cat === 'all') { p.style.display=''; return; }
    const trs = p.querySelectorAll('tr[data-cat]');
    let visible = false;
    trs.forEach(tr => { if (tr.dataset.cat === cat) { tr.style.display=''; visible=true; } else tr.style.display='none'; });
    p.style.display = visible ? '' : 'none';
  });
}
</script>
</body>
</html>`;
}

function renderPages(pageList) {
  return pageList.map((page, i) => {
    const imgs = page.images || [];
    const brokenCount = imgs.filter(img => img.broken || img.httpBroken || img.dimBroken).length;
    return `<div class="page"><details${i === 0 ? ' open' : ''}>
      <summary>${esc(page.pageUrl)} <span class="cnt">${imgs.length} image${imgs.length !== 1 ? 's' : ''}${brokenCount ? ' <span class="b">(' + brokenCount + ' broken)</span>' : ''}</span></summary>
      <table><thead><tr><th>Preview</th><th>Status</th><th>URL</th><th>Dimensions</th><th>Location</th></tr></thead><tbody>
      ${imgs.map(img => renderImageRow(img)).join('')}
      </tbody></table></details></div>`;
  }).join('');
}

function renderImageRow(img) {
  const isBroken = img.broken || img.httpBroken || img.dimBroken;
  const cat = img.isSVG ? 'svg' : img.isDataURI ? 'data' : (img.category === 'external' ? 'external' : (isBroken ? 'broken' : 'ok'));

  let status = '';
  if (img.isSVG) status = '<span class="badge badge-ok">SVG</span>';
  else if (img.isDataURI) status = '<span class="badge badge-ok">DATA</span>';
  else if (img.category === 'external') status = '<span class="badge badge-ok">EXTERNAL</span>';
  else if (isBroken) {
    status = '<span class="badge badge-broken">BROKEN</span>';
    if (img.httpStatus) status += '<br><span class="loc">HTTP ' + img.httpStatus + '</span>';
    else if (img.httpError) status += '<br><span class="loc">' + esc(img.httpError) + '</span>';
    if (img.dimBroken) status += '<br><span class="loc">' + img.naturalWidth + '×' + img.naturalHeight + ' (0×0)</span>';
  } else {
    status = '<span class="badge badge-ok">OK</span>';
    if (img.httpStatus) status += '<br><span class="loc">HTTP ' + img.httpStatus + '</span>';
  }

  const renderedW = img.clientWidth || img.rectWidth || 0;
  const renderedH = img.clientHeight || img.rectHeight || 0;

  let dims = '';
  if (img.isDataURI) {
    dims = '<span class="loc">Data URI</span>';
  } else {
    const isScaled = (img.naturalWidth > 0 && Math.abs(img.naturalWidth - renderedW) > 30) || (img.naturalHeight > 0 && Math.abs(img.naturalHeight - renderedH) > 30);
    const scaledBadge = isScaled ? ' <span class="badge" style="background:rgba(217,165,32,0.2);color:#d9a520;font-size:9px;">scaled</span>' : '';
    dims = `<strong>${renderedW} × ${renderedH} px</strong>${scaledBadge}<br><span class="loc">Natural: ${img.naturalWidth} × ${img.naturalHeight} px</span>`;
  }

  const thumbnailHtml = `
    <div style="display:flex;align-items:center;gap:12px;">
      <div style="width:72px;height:52px;background:#06080c;border:1px solid #26303f;border-radius:6px;overflow:hidden;display:flex;align-items:center;justify-content:center;flex-shrink:0;padding:2px;">
        <img src="${esc(img.href)}" alt="${esc(img.alt)}" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:3px;" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" />
        <span style="display:none;font-size:10px;color:#8b98ac;text-align:center;">No Preview</span>
      </div>
      <div>
        <a href="${esc(img.href)}" target="_blank" rel="noopener" style="font-weight:600;color:var(--text);">${esc(img.alt || '(no alt text)').slice(0, 45)}</a>
        <div class="dim-link" style="margin-top:2px;">${esc(img.rawSrc).slice(0, 45)}</div>
      </div>
    </div>
  `;

  return `<tr class="row-${cat}" data-cat="${cat}">
    <td>${thumbnailHtml}</td>
    <td>${status}</td>
    <td><div class="dim-link">${esc(img.href)}</div>${img.verifiedInBrowser ? '<span class="loc">✓ browser-checked</span>' : (img.category === 'external' ? '<span class="loc">not checked</span>' : '')}</td>
    <td>${dims}</td>
    <td><span class="loc">${esc(img.section || '—')}<br><code>${esc(img.selector || '')}</code></span></td>
  </tr>`;
}

function writeImageReport(results, meta) {
  const outputPath = meta.outputPath || path.join(process.cwd(), 'backstop_data', 'projects', meta.slug || 'adhoc', 'runs', meta.runId || '', 'image-report.html');
  const dir = path.dirname(outputPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(outputPath, renderHtml(results, meta), 'utf8');

  if (meta.jsonPath) {
    const jd = path.dirname(meta.jsonPath);
    if (!fs.existsSync(jd)) fs.mkdirSync(jd, { recursive: true });
    fs.writeFileSync(meta.jsonPath, JSON.stringify(results, null, 2), 'utf8');
  }
  return outputPath;
}

module.exports = { writeImageReport };
