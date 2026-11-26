'use strict';

const fs = require('fs');
const path = require('path');

/**
 * engines/link/link-reporter.js
 *
 * Writes a self-contained, interactive link-report.html with clickable
 * stat-tile filters, an always-visible environment-leak panel, a category
 * glossary, and HTTP-status filtering.
 */

const CATEGORY_ORDER = ['broken', 'env-leak', 'blocked', 'unchecked', 'redirect', 'external', 'ok', 'skipped'];

const CATEGORY_LABEL = {
  ok: 'OK', redirect: 'Redirect', 'env-leak': 'Environment leak',
  external: 'External', broken: 'Broken', blocked: 'Blocked / restricted', skipped: 'Skipped', unchecked: 'Not checked',
};

const CATEGORY_DESC = {
  ok: 'The link resolved successfully (HTTP 2xx) and stayed on the expected host. No action required.',
  redirect: 'The link resolved but passed through one or more HTTP redirects. Confirm the final URL is the intended target.',
  'env-leak': 'The link points to a non-production or mismatched internal environment (staging, test, preview, or internal platform origin) instead of the public production host. This is a content-governance risk — unreleased or wrong-environment URLs must never reach end users. Highest priority.',
  external: 'The link points to a different registrable domain (a third-party website). Expected for outbound references, but confirm the destination is approved.',
  broken: 'The link could not be reached or returned a client/server error (HTTP 4xx/5xx), or failed at the network/DNS/TLS layer. Dead links that should be fixed.',
  blocked: 'The destination returned an access-control response — 401, 403, or 429. On CDN/WAF-protected sites this usually means bot-protection intercepted the automated request; the link may work for a real signed-in user. Review rather than assume broken.',
  skipped: 'The link could not be evaluated — e.g. a non-HTTP scheme (mailto:, tel:), an in-page anchor, or an unparseable URL.',
  unchecked: 'The run stopped (cancelled or reached its time limit) before this link was checked. It is not counted as OK.',
};

const CATEGORY_ICON = { ok: '\u2714', redirect: '\u21BB', 'env-leak': '\u26A0', external: '\u2197', broken: '\u2718', blocked: '\u26D4', skipped: '\u2014', unchecked: '\u23F8' };

const CRITICAL_CATEGORIES = ['broken', 'env-leak'];

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildSummary(pages) {
  const s = { ok: 0, redirect: 0, 'env-leak': 0, external: 0, broken: 0, blocked: 0, skipped: 0, unchecked: 0, total: 0 };
  for (const page of pages || []) {
    for (const link of page.links || []) {
      s.total += 1;
      if (s[link.category] != null) s[link.category] += 1;
    }
  }
  return s;
}

function renderHtml(results, meta) {
  const dataJson = JSON.stringify(results).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  const s = results.summary || {};
  const leakCount = s['env-leak'] || 0;
  const brokenCount = s.broken || 0;
  const issueCount = leakCount + brokenCount;
  const pageCount = (results.pages || []).length;
  const verdictClass = issueCount ? 'issues' : 'clean';
  const verdictText = issueCount
    ? `${issueCount} issue${issueCount === 1 ? '' : 's'} need attention`
    : 'No broken links or environment leaks';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Link Report — QualityLens</title>
<style>
  :root { --bg:#0f1419; --panel:#1a2230; --panel2:#232d3d; --text:#e6edf3; --muted:#8b98a9; --line:#2c3a4d;
          --ok:#3fb950; --redirect:#58a6ff; --leak:#f78166; --external:#a371f7; --broken:#f85149; --blocked:#d29922; --skipped:#6e7681; }
  *{box-sizing:border-box}
  body{margin:0;font-family:'Segoe UI',system-ui,sans-serif;background:var(--bg);color:var(--text);line-height:1.5}
  header{padding:22px 28px;background:linear-gradient(135deg,#161b22,#1f2937);border-bottom:1px solid var(--line);display:flex;align-items:center;gap:16px;flex-wrap:wrap}
  h1{margin:0;font-size:21px;display:flex;align-items:center;gap:10px}
  .verdict{padding:5px 14px;border-radius:14px;font-size:13px;font-weight:700}
  .verdict.clean{background:var(--ok);color:#04210c}
  .verdict.issues{background:var(--broken);color:#2d0606}
  .meta{color:var(--muted);font-size:13px;margin-left:auto;text-align:right}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:10px;padding:20px 28px 6px}
  .stat{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:12px 14px;border-left:4px solid var(--skipped);cursor:pointer;transition:transform .07s ease}
  .stat:hover{transform:translateY(-2px)}
  .stat.active{outline:2px solid currentColor}
  .stat .n{font-size:24px;font-weight:800;line-height:1}
  .stat .l{font-size:12px;color:var(--muted);margin-top:6px}
  .stat.s-ok{border-left-color:var(--ok)}.stat.s-redirect{border-left-color:var(--redirect)}.stat.s-env-leak{border-left-color:var(--leak)}.stat.s-external{border-left-color:var(--external)}.stat.s-broken{border-left-color:var(--broken)}.stat.s-blocked{border-left-color:var(--blocked)}.stat.s-skipped{border-left-color:var(--skipped)}.stat.s-all{border-left-color:var(--text)}.stat.s-env-leak .n{color:var(--leak)}.stat.s-broken .n{color:var(--broken)}
  .leak-panel{margin:18px 28px;border-radius:10px;padding:16px 20px;border:1px solid var(--line)}
  .leak-panel.none{background:rgba(63,185,80,.08);border-color:rgba(63,185,80,.4)}
  .leak-panel.found{background:rgba(247,129,102,.1);border-color:rgba(247,129,102,.55)}
  .leak-panel h2{margin:0 0 6px;font-size:15px;display:flex;align-items:center;gap:8px}
  .leak-panel p{margin:4px 0 0;font-size:13px;color:var(--muted)}
  .leak-panel ul{margin:10px 0 0;padding-left:20px;font-size:13px}
  .leak-panel li{margin:3px 0;word-break:break-all}
  .leak-panel .src{color:var(--muted)}
  details.legend{margin:0 28px 18px;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:4px 18px}
  details.legend>summary{cursor:pointer;font-size:14px;font-weight:600;padding:12px 0;list-style:none}
  details.legend>summary::-webkit-details-marker{display:none}
  details.legend>summary::before{content:'\\25B8';margin-right:8px;color:var(--muted)}
  details.legend[open]>summary::before{content:'\\25BE'}
  .legend-grid{display:grid;gap:12px;padding:6px 0 16px}
  .legend-item{display:grid;grid-template-columns:160px 1fr;gap:14px;align-items:start}
  .legend-desc{font-size:13px;color:var(--text)}
  .filters-note{padding:0 28px 8px;font-size:12px;color:var(--muted)}
  main{padding:8px 28px 40px}
  .page{background:var(--panel);border:1px solid var(--line);border-radius:10px;margin-bottom:16px;overflow:hidden}
  .page>summary{cursor:pointer;padding:14px 16px;font-weight:600;list-style:none;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .page>summary::-webkit-details-marker{display:none}
  .page>summary .host{color:var(--muted);font-weight:400;font-size:13px}
  .page>summary .pcount{margin-left:auto;display:flex;gap:5px}
  .mini{font-size:10px;font-weight:700;padding:1px 7px;border-radius:8px;color:#0b0f14}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{text-align:left;padding:9px 12px;border-top:1px solid var(--line);vertical-align:top}
  th{color:var(--muted);font-weight:600;background:var(--panel2)}
  tr.row-broken td,tr.row-env-leak td{background:rgba(248,81,73,.05)}
  .cat{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border-radius:10px;font-size:11px;font-weight:700;color:#0b0f14;white-space:nowrap}
  .cat-ok{background:var(--ok)}.cat-redirect{background:var(--redirect)}.cat-env-leak{background:var(--leak)}.cat-external{background:var(--external)}.cat-broken{background:var(--broken)}.cat-blocked{background:var(--blocked)}.cat-skipped{background:var(--skipped)}
  .tag{display:inline-block;padding:1px 6px;border-radius:8px;font-size:10px;background:var(--panel2);color:var(--muted);margin-left:6px}
  a{color:var(--redirect);text-decoration:none;word-break:break-all}
  a:hover{text-decoration:underline}
  .loc{color:var(--muted);font-size:11px}
  .detail{color:var(--muted);font-size:11px;font-style:italic}
  .empty{color:var(--muted);padding:30px;text-align:center}
  .hidden{display:none}
</style>
</head>
<body>
<header>
  <h1>&#128279; Link Report</h1>
  <span class="verdict ${verdictClass}">${escapeHtml(verdictText)}</span>
  <div class="meta">${escapeHtml(meta.siteName || '')}<br>${pageCount} page(s) &middot; generated ${escapeHtml(meta.generatedAt)}</div>
</header>

<div class="stats" id="stats"></div>
<div class="filters-note">Click a tile to filter, or filter by HTTP response code:
  <select id="statusFilter" style="background:#0d131c;color:inherit;border:1px solid #2c3a4d;border-radius:6px;padding:3px 8px;font:inherit;margin-left:6px"></select>
</div>

<div class="leak-panel ${leakCount ? 'found' : 'none'}" id="leakPanel"></div>

<details class="legend">
  <summary>What do these categories mean?</summary>
  <div class="legend-grid" id="legend"></div>
</details>

<main id="pages"></main>
<script type="application/json" id="link-data">${dataJson}</script>
<script>
  const DATA = JSON.parse(document.getElementById('link-data').textContent);
  const ORDER = ${JSON.stringify(CATEGORY_ORDER)};
  const LABEL = ${JSON.stringify(CATEGORY_LABEL)};
  const DESC = ${JSON.stringify(CATEGORY_DESC)};
  const ICON = ${JSON.stringify(CATEGORY_ICON)};
  const CRITICAL = ${JSON.stringify(CRITICAL_CATEGORIES)};
  let activeFilter='all';
  let statusFilter='all';
  let deviceFilter='all';
  const skey = (l) => (l.status != null ? String(l.status) : 'none');

  function catBadge(cat){return '<span class="cat cat-'+cat+'">'+(ICON[cat]||'')+' '+(LABEL[cat]||cat)+'</span>';}
  function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}

  function renderStats(){
    const sum=DATA.summary||{};
    const tiles=[{cat:'all',n:sum.total||0,label:'All links'}].concat(ORDER.map(c=>({cat:c,n:sum[c]||0,label:LABEL[c]||c})));
    document.getElementById('stats').innerHTML=tiles.map(t=>
      '<div class="stat s-'+t.cat+(activeFilter===t.cat?' active':'')+'" data-cat="'+t.cat+'"><div class="n">'+t.n+'</div><div class="l">'+(t.cat==='all'?'':(ICON[t.cat]||'')+' ')+t.label+'</div></div>'
    ).join('');
    document.querySelectorAll('.stat').forEach(el=>el.onclick=()=>{activeFilter=el.dataset.cat;renderStats();renderPages();});
  }

  function renderLeakPanel(){
    const n=(DATA.summary||{})['env-leak']||0;
    const el=document.getElementById('leakPanel');
    if(!n){el.innerHTML='<h2>&#10004; No environment leaks detected</h2><p>'+DESC['env-leak']+'</p><p>Every link resolved to its expected production host. This is the desired result.</p>';return;}
    const leaks=[];
    (DATA.pages||[]).forEach(p=>(p.links||[]).forEach(l=>{if(l.category==='env-leak')leaks.push({page:p.pageUrl,href:l.href,finalUrl:l.finalUrl,detail:l.detail});}));
    el.innerHTML='<h2>&#9888; '+n+' environment leak'+(n===1?'':'s')+' detected</h2><p>'+DESC['env-leak']+'</p><ul>'+leaks.map(k=>
      '<li><a href="'+esc(k.href)+'" target="_blank" rel="noopener">'+esc(k.href)+'</a>'+(k.finalUrl&&k.finalUrl!==k.href?' <span class="src">&rarr; '+k.finalUrl+'</span>':'')+'<br><span class="src">on '+k.page+(k.detail?' &mdash; '+k.detail:'')+'</span></li>'
    ).join('')+'</ul>';
  }

  function renderLegend(){
    document.getElementById('legend').innerHTML=ORDER.map(c=>'<div class="legend-item"><div>'+catBadge(c)+'</div><div class="legend-desc">'+DESC[c]+'</div></div>').join('');
  }

  function tags(l){
    let t='';
    if(l.verifiedInBrowser)t+='<span class="tag">&#10004; verified in-browser</span>';
    if(l.tlsRelaxed)t+='<span class="tag">cert not verifiable</span>';
    if(l.deviceScope&&l.deviceScope!=='all')t+='<span class="tag">'+esc(l.deviceScope)+'</span>';
    if(l.visible===false)t+='<span class="tag">hidden on this screen</span>';
    return t;
  }

  function pageMiniCounts(links){
    const c={};links.forEach(l=>{c[l.category]=(c[l.category]||0)+1;});
    return ORDER.filter(x=>c[x]&&CRITICAL.includes(x)).map(x=>'<span class="mini cat-'+x+'">'+c[x]+' '+LABEL[x]+'</span>').join('');
  }

  function renderPages(){
    const el=document.getElementById('pages');
    let html='';
    (DATA.pages||[]).forEach(page=>{
      const all=page.links||[];
      const links=all.filter(l=>(activeFilter==='all'||l.category===activeFilter)&&(statusFilter==='all'||skey(l)===statusFilter)&&(deviceFilter==='all'||(l.devices||[]).includes(deviceFilter)));
      if(!links.length)return;
      const open=(activeFilter!=='all')||links.some(l=>CRITICAL.includes(l.category));
      html+='<details class="page"'+(open?' open':'')+'><summary>'+(page.pageUrl?'<a href="'+esc(page.pageUrl)+'" target="_blank" rel="noopener" style="color:#7cc0ff;text-decoration:none" onclick="event.stopPropagation()">'+(page.pageLabel||page.pageUrl)+'</a>':(page.pageLabel||''))+' <span class="host">'+(page.pageHost||'')+' &middot; '+links.length+' link(s)</span><span class="pcount">'+pageMiniCounts(all)+'</span></summary>';
      html+='<table><thead><tr><th>Link text</th><th>Status</th><th>Target</th><th>Final URL</th><th>Locator</th></tr></thead><tbody>';
      links.forEach(l=>{
        html+='<tr class="row-'+l.category+'"><td>'+esc(l.text||'(no text)')+tags(l)+'</td><td>'+catBadge(l.category)+'<br><span class="loc">'+(l.status!=null?('HTTP '+l.status):'&mdash;')+'</span>'+(l.detail?'<br><span class="detail">'+esc(l.detail)+'</span>':'')+'</td><td><a href="'+esc(l.href)+'" target="_blank" rel="noopener">'+esc(l.href)+'</a>'+(l.browserTitle?'<br><span class="loc" title="Page title fetched in-browser &mdash; confirms the page opened">&#128196; &ldquo;'+esc(l.browserTitle)+'&rdquo;</span>':'')+'</td><td><span class="loc">'+(l.finalUrl&&l.finalUrl!==l.href?esc(l.finalUrl):'&mdash;')+'</span></td><td><span class="loc">'+(l.section||'')+'<br>'+(l.selector||'')+'</span></td></tr>';
      });
      html+='</tbody></table></details>';
    });
    el.innerHTML=html||'<div class="empty">No links in the <strong>'+(LABEL[activeFilter]||activeFilter)+'</strong> category.</div>';
  }

  function renderStatusFilter(){
    const set=new Set();
    (DATA.pages||[]).forEach(p=>(p.links||[]).forEach(l=>set.add(skey(l))));
    const codes=[...set].sort((a,b)=>(a==='none'?9999:+a)-(b==='none'?9999:+b));
    const sel=document.getElementById('statusFilter');
    sel.innerHTML='<option value="all">All statuses</option>'+codes.map(c=>'<option value="'+c+'">'+(c==='none'?'(no status)':('HTTP '+c))+'</option>').join('');
    sel.value=statusFilter;
    sel.onchange=()=>{statusFilter=sel.value;renderPages();};
    // Device filter: only offered when links were collected on several screens.
    const devices=new Set();
    (DATA.pages||[]).forEach(p=>(p.devices||[]).forEach(d=>devices.add(d)));
    if(devices.size>1&&!document.getElementById('deviceFilter')){
      const dsel=document.createElement('select');
      dsel.id='deviceFilter';dsel.className=sel.className;dsel.setAttribute('aria-label','Filter by screen');
      dsel.style.cssText=sel.style.cssText;dsel.style.marginLeft='8px';
      dsel.innerHTML='<option value="all">All screens</option>'+[...devices].map(d=>'<option value="'+esc(d)+'">'+esc(d)+'</option>').join('');
      dsel.onchange=()=>{deviceFilter=dsel.value;renderPages();};
      sel.after(dsel);
    }
  }

  renderStats();renderStatusFilter();renderLeakPanel();renderLegend();renderPages();
</script>
</body>
</html>`;
}

/**
 * @param {Array} results - page records [{ pageUrl, pageLabel, pageHost, links:[] }]
 * @param {Object} meta - { siteName, backstopData, ... }
 * @returns {{ htmlPath:string, jsonPath:string, summary:Object }}
 */
function writeLinkReport(results, meta = {}) {
  const htmlPath = meta.outputPath || path.join(meta.backstopData || path.join(process.cwd(), 'backstop_data'), 'link-report.html');
  const jsonPath = htmlPath.replace(/link-report\.html$/i, 'link-results.json');
  const summary = buildSummary(results.pages || []);
  const generatedAt = new Date().toISOString();

  const jsonOut = { generatedAt, summary, pages: results.pages || [] };

  const dir = path.dirname(htmlPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(jsonPath, JSON.stringify(jsonOut, null, 2), 'utf8');
  fs.writeFileSync(htmlPath, renderHtml(jsonOut, { ...meta, generatedAt }), 'utf8');

  return { htmlPath, jsonPath, summary };
}

module.exports = { writeLinkReport, buildSummary };
