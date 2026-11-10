'use strict';

/**
 * engines/layout/layout-reporter.js  —  Layout Defect Report Generator v2
 *
 * Generates layout-report.html — a self-contained dark-matte interactive deliverable with:
 *   1. Severity donut summary chart (CSS-only, no external deps).
 *   2. Interactive Severity Filter bar (Critical / High / Medium / Low / All).
 *   3. Interactive Category Filter (Occlusion / Broken Image / Text Overflow / Viewport Escape / Zero Size).
 *   4. Interactive Device Filter dropdown.
 *   5. Collapsible issue cards — each shows: explanation, CSS fix recommendation, element selectors,
 *      and an embedded annotated screenshot (base64) with lazy-loading.
 *   6. Zero-state card when no issues are found.
 */

const fs   = require('fs');
const path = require('path');

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function generateLayoutReport(resultsDir, outputFile) {
  let files = [];
  try {
    files = fs.readdirSync(resultsDir).filter(f => f.endsWith('.json'));
  } catch (_) { return false; }

  const pages = [];
  let totals = { issues: 0, critical: 0, high: 0, medium: 0, low: 0 };
  const devices = new Set();

  for (const f of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(resultsDir, f), 'utf8'));
      pages.push(data);
      if (data.device) devices.add(data.device);
      if (data.summary) {
        totals.issues   += data.summary.totalIssues || 0;
        totals.critical += data.summary.critical    || 0;
        totals.high     += data.summary.high        || 0;
        totals.medium   += data.summary.medium      || 0;
        totals.low      += data.summary.low         || 0;
      }
    } catch (_) {}
  }

  const deviceList = Array.from(devices);
  const passAll    = totals.issues === 0;

  // ── CSS Donut Chart values ────────────────────────────────────────────────────
  // Using conic-gradient slices (Critical=red, High=orange, Medium=yellow, Low=green)
  function donutGradient() {
    if (totals.issues === 0) return 'conic-gradient(#22c55e 0% 100%)';
    const t = totals.issues;
    const c = (totals.critical / t) * 360;
    const h = (totals.high     / t) * 360;
    const m = (totals.medium   / t) * 360;
    const l = (totals.low      / t) * 360;
    const stops = [];
    let cur = 0;
    if (c > 0) { stops.push(`#ef4444 ${cur}deg ${cur + c}deg`); cur += c; }
    if (h > 0) { stops.push(`#f97316 ${cur}deg ${cur + h}deg`); cur += h; }
    if (m > 0) { stops.push(`#eab308 ${cur}deg ${cur + m}deg`); cur += m; }
    if (l > 0) { stops.push(`#22c55e ${cur}deg ${cur + l}deg`); cur += l; }
    return `conic-gradient(${stops.join(', ')})`;
  }

  // ── Issue card renderer ───────────────────────────────────────────────────────
  const TYPE_META = {
    'occlusion':       { icon: '🫣', label: 'Element Occluded',      color: '#ef4444', cat: 'occlusion' },
    'broken-image':    { icon: '🖼️', label: 'Broken / Missing Image', color: '#f97316', cat: 'image'     },
    'text-overflow':   { icon: '📏', label: 'Text Overflow',          color: '#eab308', cat: 'text'      },
    'text-clipping':   { icon: '✂️', label: 'Text Clipping',          color: '#ec4899', cat: 'text'      },
    'viewport-escape': { icon: '🚀', label: 'Viewport Escape',        color: '#f97316', cat: 'viewport'  },
    'zero-size':       { icon: '👻', label: 'Zero-Size Element',      color: '#a78bfa', cat: 'zero'      },
  };

  const SEV_COLORS = { critical: '#ef4444', high: '#f97316', medium: '#eab308', low: '#22c55e' };
  const SEV_ICONS  = { critical: '🔴', high: '🟠', medium: '🟡', low: '🟢' };

  function renderIssueCard(issue, issueIdx, pageIdx) {
    const meta   = TYPE_META[issue.type] || { icon: '⚠️', label: issue.type, color: '#3b82f6', cat: 'other' };
    const sColor = SEV_COLORS[issue.severity] || '#3b82f6';
    const sIcon  = SEV_ICONS[issue.severity]  || '⚪';

    const selectorHtml = issue.selector
      ? `<div class="sel-row"><span class="sel-label">Selector:</span> <code>${escapeHtml(issue.selector)}</code></div>`
      : '';
    const interceptorHtml = issue.interceptor
      ? `<div class="sel-row"><span class="sel-label">Occluded by:</span> <code>${escapeHtml(issue.interceptor)}</code></div>`
      : '';
    const snippetHtml = issue.snippet
      ? `<div class="sel-row"><span class="sel-label">Content:</span> <span class="snippet">"${escapeHtml(issue.snippet)}"</span></div>`
      : '';
    const rectHtml = issue.rect
      ? `<div class="sel-row"><span class="sel-label">Position:</span> <span class="dim-pill">${issue.rect.left},${issue.rect.top} &nbsp;${issue.rect.width}×${issue.rect.height}px</span></div>`
      : '';

    const id = `card-${pageIdx}-${issueIdx}`;

    return `
<div class="issue-card sev-${escapeHtml(issue.severity)} cat-${meta.cat}" data-severity="${escapeHtml(issue.severity)}" data-category="${meta.cat}">
  <div class="card-header" onclick="toggleCard('${id}')">
    <div class="card-title-row">
      <span class="type-icon">${meta.icon}</span>
      <span class="type-label" style="color:${meta.color}">${meta.label}</span>
      <span class="sev-pill" style="background:${sColor}22;color:${sColor};border:1px solid ${sColor}44;">${sIcon} ${issue.severity.toUpperCase()}</span>
    </div>
    <div class="card-summary">${escapeHtml(issue.explanation)}</div>
    <span class="collapse-arrow" id="${id}-arrow">▼</span>
  </div>
  <div class="card-body" id="${id}">
    <div class="detail-grid">
      ${selectorHtml}${interceptorHtml}${snippetHtml}${rectHtml}
    </div>
    <div class="fix-box">
      <span class="fix-label">💡 CSS Fix Recommendation</span>
      <div class="fix-text">${escapeHtml(issue.recommendation)}</div>
    </div>
  </div>
</div>`;
  }

  // ── Page group renderer ───────────────────────────────────────────────────────
  function renderPageGroup(p, pageIdx) {
    const isOk      = !p.issues || p.issues.length === 0;
    const issues    = p.issues || [];
    const passLabel = isOk ? '✅ No Issues' : `${issues.length} Issue(s)`;
    const badgeCls  = isOk ? 'badge-pass' : 'badge-fail';
    const screenshotHtml = p.screenshotBase64
      ? `<div class="page-screenshot"><img loading="lazy" src="${p.screenshotBase64}" alt="Annotated layout screenshot for ${escapeHtml(p.scenarioLabel)}" /></div>`
      : '';

    return `
<div class="page-group" data-device="${escapeHtml(p.device || 'Default')}">
  <div class="page-header" onclick="togglePage('page-${pageIdx}')">
    <div class="page-title-row">
      <span class="page-icon">📄</span>
      <span class="page-name">${escapeHtml(p.scenarioLabel || 'Page')}</span>
      <span class="device-tag">📱 ${escapeHtml(p.device || 'Default')} ${p.viewport ? `(${p.viewport.width}×${p.viewport.height})` : ''}</span>
    </div>
    <div style="display:flex;align-items:center;gap:10px;">
      <span class="badge ${badgeCls}">${passLabel}</span>
      <span class="page-url">${escapeHtml(p.url || '')}</span>
      <span class="collapse-arrow" id="page-${pageIdx}-arrow">▼</span>
    </div>
  </div>
  <div class="page-body" id="page-${pageIdx}">
    ${screenshotHtml}
    ${isOk ? '<div class="pass-msg">✅ No layout or visual defects detected on this device viewport.</div>' : ''}
    ${issues.map((iss, ii) => renderIssueCard(iss, ii, pageIdx)).join('')}
  </div>
</div>`;
  }

  // ── HTML document ─────────────────────────────────────────────────────────────
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>QualityLens — Mobile Layout Defect Report</title>
<style>
:root {
  --bg: #08080a;
  --panel: #111114;
  --panel2: #18181c;
  --border: #26262e;
  --text: #f4f4f5;
  --muted: #71717a;
  --red: #ef4444;
  --orange: #f97316;
  --yellow: #eab308;
  --green: #22c55e;
  --blue: #3b82f6;
  --purple: #a78bfa;
  --pink: #ec4899;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { background: var(--bg); color: var(--text); font: 13px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 24px; }
h1 { font-size: 20px; font-weight: 800; }
h2 { font-size: 14px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 12px; }

/* ── Header card ── */
.header-card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 20px 24px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; }
.badge { padding: 4px 12px; border-radius: 6px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; white-space: nowrap; }
.badge-pass { background: rgba(34,197,94,0.12); color: var(--green); border: 1px solid rgba(34,197,94,0.3); }
.badge-fail { background: rgba(239,68,68,0.12); color: var(--red); border: 1px solid rgba(239,68,68,0.3); }

/* ── Summary row ── */
.summary-row { display: grid; grid-template-columns: auto 1fr; gap: 20px; margin-bottom: 20px; align-items: center; }
.donut-wrap { position: relative; width: 120px; height: 120px; flex-shrink: 0; }
.donut { width: 120px; height: 120px; border-radius: 50%; background: ${donutGradient()}; }
.donut-hole { position: absolute; top: 50%; left: 50%; transform: translate(-50%,-50%); width: 72px; height: 72px; background: var(--bg); border-radius: 50%; display: flex; flex-direction: column; align-items: center; justify-content: center; }
.donut-count { font-size: 22px; font-weight: 800; line-height: 1; }
.donut-label { font-size: 9px; color: var(--muted); font-weight: 600; text-transform: uppercase; }
.metric-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
.metric-card { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 14px; text-align: center; }
.metric-val { font-size: 24px; font-weight: 800; }
.metric-lbl { font-size: 11px; color: var(--muted); margin-top: 3px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }

/* ── Filter toolbar ── */
.filter-bar { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px 16px; margin-bottom: 20px; display: flex; flex-wrap: wrap; gap: 14px; align-items: center; justify-content: space-between; }
.filter-section { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-label { color: var(--muted); font-size: 11px; font-weight: 700; text-transform: uppercase; align-self: center; margin-right: 4px; }
.tab-btn { background: var(--panel2); border: 1px solid var(--border); color: var(--muted); padding: 5px 12px; border-radius: 6px; font-size: 11px; font-weight: 700; cursor: pointer; transition: all 0.15s; text-transform: uppercase; letter-spacing: 0.04em; }
.tab-btn:hover { color: var(--text); background: #222228; }
.tab-btn.active { color: #fff; border-color: transparent; }
.tab-btn.sev-critical.active { background: rgba(239,68,68,0.25); border-color: var(--red); color: var(--red); }
.tab-btn.sev-high.active    { background: rgba(249,115,22,0.25); border-color: var(--orange); color: var(--orange); }
.tab-btn.sev-medium.active  { background: rgba(234,179,8,0.25);  border-color: var(--yellow); color: var(--yellow); }
.tab-btn.sev-low.active     { background: rgba(34,197,94,0.25);  border-color: var(--green);  color: var(--green); }
.tab-btn.cat-all.active     { background: rgba(59,130,246,0.25); border-color: var(--blue);   color: var(--blue); }
select { background: var(--panel2); border: 1px solid var(--border); color: var(--text); padding: 5px 10px; border-radius: 6px; font-size: 12px; outline: none; cursor: pointer; }

/* ── Page groups ── */
.page-group { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; margin-bottom: 16px; overflow: hidden; }
.page-header { padding: 14px 18px; cursor: pointer; display: flex; justify-content: space-between; align-items: center; gap: 10px; border-bottom: 1px solid transparent; transition: background 0.15s; }
.page-header:hover { background: var(--panel2); }
.page-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.page-icon { font-size: 15px; }
.page-name { font-weight: 700; font-size: 14px; }
.device-tag { background: rgba(59,130,246,0.12); border: 1px solid rgba(59,130,246,0.25); color: var(--blue); padding: 2px 8px; border-radius: 4px; font-size: 10px; font-weight: 700; white-space: nowrap; }
.page-url { color: var(--muted); font-size: 11px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.page-body { padding: 16px 18px; border-top: 1px solid var(--border); display: none; }
.page-body.open { display: block; }
.pass-msg { color: var(--green); font-weight: 600; padding: 12px 0; }

/* ── Annotated screenshot ── */
.page-screenshot { margin-bottom: 16px; }
.page-screenshot img { max-width: 100%; border-radius: 8px; border: 2px solid var(--border); box-shadow: 0 4px 20px rgba(0,0,0,0.5); cursor: zoom-in; transition: box-shadow 0.2s; }
.page-screenshot img:hover { box-shadow: 0 4px 30px rgba(0,0,0,0.8); }

/* ── Issue cards ── */
.issue-card { background: var(--panel2); border: 1px solid var(--border); border-radius: 8px; margin-bottom: 10px; overflow: hidden; border-left: 4px solid var(--border); }
.issue-card.sev-critical { border-left-color: var(--red); }
.issue-card.sev-high     { border-left-color: var(--orange); }
.issue-card.sev-medium   { border-left-color: var(--yellow); }
.issue-card.sev-low      { border-left-color: var(--green); }
.card-header { padding: 12px 14px; cursor: pointer; position: relative; transition: background 0.15s; }
.card-header:hover { background: #1e1e24; }
.card-title-row { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; flex-wrap: wrap; }
.type-icon { font-size: 14px; }
.type-label { font-weight: 700; font-size: 13px; }
.sev-pill { padding: 2px 8px; border-radius: 20px; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.05em; white-space: nowrap; }
.card-summary { color: #d4d4d8; font-size: 12px; line-height: 1.5; padding-right: 28px; }
.collapse-arrow { position: absolute; right: 14px; top: 14px; color: var(--muted); font-size: 11px; transition: transform 0.2s; }
.collapse-arrow.open { transform: rotate(180deg); }
.card-body { padding: 12px 14px; border-top: 1px solid var(--border); display: none; }
.card-body.open { display: block; }
.detail-grid { margin-bottom: 12px; display: flex; flex-direction: column; gap: 4px; }
.sel-row { font-size: 12px; display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.sel-label { color: var(--muted); font-size: 11px; font-weight: 700; text-transform: uppercase; min-width: 80px; }
code { background: #1c1c24; padding: 2px 6px; border-radius: 4px; color: #60a5fa; font-family: monospace; font-size: 11px; word-break: break-all; }
.snippet { color: #a1a1aa; font-style: italic; font-size: 11px; }
.dim-pill { background: #1c1c24; border: 1px solid var(--border); padding: 1px 6px; border-radius: 4px; font-size: 11px; font-family: monospace; }
.fix-box { background: rgba(34,197,94,0.06); border: 1px solid rgba(34,197,94,0.18); border-radius: 6px; padding: 10px 12px; }
.fix-label { color: var(--green); font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; display: block; margin-bottom: 5px; }
.fix-text { color: #d4d4d8; font-size: 12px; line-height: 1.55; }
</style>
</head>
<body>

<!-- ── Header ── -->
<div class="header-card">
  <div>
    <h1>📐 Mobile Layout Defect Report</h1>
    <div style="color:var(--muted);font-size:12px;margin-top:4px;">DOM-structural inspection across real-device viewports — QualityLens Layout Engine v2</div>
  </div>
  <span class="badge ${passAll ? 'badge-pass' : 'badge-fail'}">${passAll ? 'PASSED — 0 DEFECTS' : `${totals.issues} DEFECT(S) DETECTED`}</span>
</div>

<!-- ── Summary ── -->
<div class="summary-row">
  <div class="donut-wrap">
    <div class="donut"></div>
    <div class="donut-hole">
      <span class="donut-count" style="color:${passAll ? 'var(--green)' : 'var(--red)'};">${totals.issues}</span>
      <span class="donut-label">Total</span>
    </div>
  </div>
  <div class="metric-grid">
    <div class="metric-card">
      <div class="metric-val" style="color:${totals.critical ? 'var(--red)' : 'var(--green)'}">${totals.critical}</div>
      <div class="metric-lbl">🔴 Critical</div>
    </div>
    <div class="metric-card">
      <div class="metric-val" style="color:${totals.high ? 'var(--orange)' : 'var(--green)'}">${totals.high}</div>
      <div class="metric-lbl">🟠 High</div>
    </div>
    <div class="metric-card">
      <div class="metric-val" style="color:${totals.medium ? 'var(--yellow)' : 'var(--green)'}">${totals.medium}</div>
      <div class="metric-lbl">🟡 Medium</div>
    </div>
    <div class="metric-card">
      <div class="metric-val" style="color:${totals.low ? 'var(--green)' : 'var(--muted)'}">${totals.low}</div>
      <div class="metric-lbl">🟢 Low</div>
    </div>
  </div>
</div>

<!-- ── Filter Toolbar ── -->
<div class="filter-bar">
  <div style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;">
    <div class="filter-section">
      <span class="filter-label">Severity</span>
      <button class="tab-btn sev-all active" data-sev="all" onclick="setFilter('sev','all',this)">All (${totals.issues})</button>
      <button class="tab-btn sev-critical" data-sev="critical" onclick="setFilter('sev','critical',this)">🔴 Critical (${totals.critical})</button>
      <button class="tab-btn sev-high"     data-sev="high"     onclick="setFilter('sev','high',this)">🟠 High (${totals.high})</button>
      <button class="tab-btn sev-medium"   data-sev="medium"   onclick="setFilter('sev','medium',this)">🟡 Medium (${totals.medium})</button>
      <button class="tab-btn sev-low"      data-sev="low"      onclick="setFilter('sev','low',this)">🟢 Low (${totals.low})</button>
    </div>
    <div class="filter-section">
      <span class="filter-label">Type</span>
      <button class="tab-btn cat-all active" data-cat="all"      onclick="setFilter('cat','all',this)">All Types</button>
      <button class="tab-btn"               data-cat="occlusion" onclick="setFilter('cat','occlusion',this)">🫣 Occluded</button>
      <button class="tab-btn"               data-cat="image"     onclick="setFilter('cat','image',this)">🖼️ Broken Img</button>
      <button class="tab-btn"               data-cat="text"      onclick="setFilter('cat','text',this)">📏 Text Overflow</button>
      <button class="tab-btn"               data-cat="viewport"  onclick="setFilter('cat','viewport',this)">🚀 Viewport Leak</button>
      <button class="tab-btn"               data-cat="zero"      onclick="setFilter('cat','zero',this)">👻 Zero Size</button>
    </div>
  </div>
  <div>
    <label style="color:var(--muted);font-size:11px;font-weight:700;text-transform:uppercase;margin-right:6px;">Device</label>
    <select id="deviceFilter" onchange="applyFilters()">
      <option value="all">All Devices (${deviceList.length})</option>
      ${deviceList.map(d => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('')}
    </select>
  </div>
</div>

<!-- ── Page Groups ── -->
<div id="issueContainer">
${pages.map((p, i) => renderPageGroup(p, i)).join('')}
</div>

${passAll ? '<div style="text-align:center;padding:40px;color:var(--green);font-size:16px;font-weight:700;">✅ All pages passed layout inspection — no visual defects detected!</div>' : ''}

<script>
let activeSev = 'all';
let activeCat = 'all';
let activeDev = 'all';

function setFilter(type, value, btn) {
  if (type === 'sev') {
    activeSev = value;
    document.querySelectorAll('[data-sev]').forEach(b => b.classList.remove('active'));
  } else {
    activeCat = value;
    document.querySelectorAll('[data-cat]').forEach(b => b.classList.remove('active'));
  }
  btn.classList.add('active');
  applyFilters();
}

function applyFilters() {
  activeDev = document.getElementById('deviceFilter').value;

  document.querySelectorAll('.page-group').forEach(pg => {
    const pgDev = pg.dataset.device;
    const devOk = activeDev === 'all' || pgDev === activeDev;
    if (!devOk) { pg.style.display = 'none'; return; }

    let visCount = 0;
    pg.querySelectorAll('.issue-card').forEach(card => {
      const sevOk = activeSev === 'all' || card.dataset.severity === activeSev;
      const catOk = activeCat === 'all' || card.dataset.category === activeCat;
      const show  = sevOk && catOk;
      card.style.display = show ? '' : 'none';
      if (show) visCount++;
    });

    pg.style.display = '';
  });
}

function togglePage(id) {
  const body  = document.getElementById(id);
  const arrow = document.getElementById(id + '-arrow');
  if (!body) return;
  body.classList.toggle('open');
  if (arrow) arrow.classList.toggle('open');
}

function toggleCard(id) {
  const body  = document.getElementById(id);
  const arrow = document.getElementById(id + '-arrow');
  if (!body) return;
  body.classList.toggle('open');
  if (arrow) arrow.classList.toggle('open');
}

// Auto-expand pages that have critical issues
document.querySelectorAll('.page-group').forEach((pg, i) => {
  const hasCritical = pg.querySelector('.issue-card.sev-critical');
  if (hasCritical) {
    const body  = document.getElementById('page-' + i);
    const arrow = document.getElementById('page-' + i + '-arrow');
    if (body)  body.classList.add('open');
    if (arrow) arrow.classList.add('open');
  }
});
</script>

</body>
</html>`;

  try {
    fs.mkdirSync(path.dirname(outputFile), { recursive: true });
    fs.writeFileSync(outputFile, html, 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = { generateLayoutReport };
