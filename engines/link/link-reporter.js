'use strict';

const fs = require('fs');
const path = require('path');
const { TOKENS_CSS } = require('../report/theme');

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

// Status is a square and a word (CSS); no glyph icons.
const CATEGORY_ICON = { ok: '', redirect: '', 'env-leak': '', external: '', broken: '', blocked: '', skipped: '', unchecked: '' };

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
${TOKENS_CSS}
  :root{--panel2:var(--panel-2);--ok:var(--good);--redirect:var(--info);--leak:#8C3B5E;--external:var(--muted);--broken:var(--bad);--blocked:var(--warn);--skipped:var(--muted)}
  @media (prefers-color-scheme:dark){:root{--leak:#D48AAE}}
  *{box-sizing:border-box}
  body{margin:0;font:400 14px/1.55 var(--font);background:var(--bg);color:var(--text);-webkit-font-smoothing:antialiased}
  header{max-width:1280px;margin:0 auto;padding:40px 32px 24px;display:flex;align-items:flex-end;gap:16px;flex-wrap:wrap;border-bottom:1px solid var(--text)}
  h1{margin:0;font-size:34px;font-weight:400;letter-spacing:-.035em;line-height:1.1;display:flex;align-items:center;gap:10px;width:100%}
  .verdict{display:inline-flex;align-items:center;gap:8px;font-size:14px}
  .verdict::before{content:"";width:9px;height:9px;border-radius:2px;background:currentColor}
  .verdict.clean{color:var(--good)}
  .verdict.issues{color:var(--bad)}
  .meta{color:var(--muted);font-size:13px;margin-left:auto;text-align:right}
  .stats{max-width:1280px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));padding:0 32px}
  .stat{border-bottom:1px solid var(--line);padding:14px 16px 14px 0;cursor:pointer}
  .stat:hover .l{color:var(--text)}
  .stat.active{background:var(--accent-bg)}
  .stat .n{font:400 28px/1 var(--mono);letter-spacing:-.03em;font-variant-numeric:tabular-nums}
  .stat .l{font-size:13px;color:var(--muted);margin-top:6px}
  .stat.s-env-leak .n{color:var(--leak)}.stat.s-broken .n{color:var(--broken)}.stat.s-blocked .n{color:var(--blocked)}
  .leak-panel{max-width:1216px;margin:28px auto;border-radius:var(--radius);padding:16px 20px}
  .leak-panel.none{background:var(--good-bg)}
  .leak-panel.found{background:var(--bad-bg)}
  .leak-panel h2{margin:0 0 6px;font-size:16px;font-weight:500;display:flex;align-items:center;gap:8px}
  .leak-panel p{margin:4px 0 0;font-size:13px;color:var(--muted)}
  .leak-panel ul{margin:10px 0 0;padding-left:20px;font-size:13px}
  .leak-panel li{margin:3px 0;word-break:break-all}
  .leak-panel .src{color:var(--muted)}
  details.legend{max-width:1216px;margin:0 auto 20px;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
  details.legend>summary{cursor:pointer;font-size:14px;font-weight:500;padding:12px 0;list-style:none}
  details.legend>summary::-webkit-details-marker{display:none}
  details.legend>summary::before{content:'\\25B8';margin-right:8px;color:var(--muted)}
  details.legend[open]>summary::before{content:'\\25BE'}
  .legend-grid{display:grid;gap:12px;padding:6px 0 16px}
  .legend-item{display:grid;grid-template-columns:160px 1fr;gap:14px;align-items:start}
  .legend-desc{font-size:13px;color:var(--text)}
  .filters-note{max-width:1280px;margin:0 auto;padding:0 32px 8px;font-size:13px;color:var(--muted)}
  main{max-width:1280px;margin:0 auto;padding:8px 32px 64px}
  .page{border-top:1px solid var(--line)}
  .page:last-of-type{border-bottom:1px solid var(--line)}
  .page>summary{cursor:pointer;padding:14px 4px;font-weight:500;list-style:none;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .page>summary:hover{color:var(--accent)}
  .page>summary::-webkit-details-marker{display:none}
  .page>summary .host{color:var(--muted);font-weight:400;font-size:13px}
  .page>summary .pcount{margin-left:auto;display:flex;gap:8px}
  .mini{font:400 12px var(--mono);color:var(--muted)}
  table{width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px}
  th,td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
  th{color:var(--muted);font-weight:400;border-bottom-color:var(--text)}
  tr.row-broken td,tr.row-env-leak td{background:var(--bad-bg)}
  .cat{display:inline-flex;align-items:center;gap:6px;font-size:13px;white-space:nowrap}
  .cat::before{content:"";width:7px;height:7px;border-radius:2px;background:currentColor}
  .cat-ok{color:var(--ok)}.cat-redirect{color:var(--redirect)}.cat-env-leak{color:var(--leak)}.cat-external{color:var(--external)}.cat-broken{color:var(--broken)}.cat-blocked{color:var(--blocked)}.cat-skipped{color:var(--skipped)}
  .tag{display:inline-block;font-size:12px;color:var(--muted);margin-left:6px}
  a{color:var(--accent);text-decoration:none;word-break:break-all}
  a:hover{text-decoration:underline;text-underline-offset:3px}
  .loc{color:var(--muted);font-size:12px}
  .detail{color:var(--muted);font-size:12px}
  .empty{color:var(--muted);padding:30px;text-align:center}
  .hidden{display:none}
  @media (max-width:720px){header,.stats,main,.filters-note{padding-left:16px;padding-right:16px}h1{font-size:28px}}
</style>
</head>
<body>
<header>
  <h1>Link report</h1>
  <span class="verdict ${verdictClass}">${escapeHtml(verdictText)}</span>
  <div class="meta">${escapeHtml(meta.siteName || '')}<br>${pageCount} page(s) &middot; generated ${escapeHtml(meta.generatedAt ? new Date(meta.generatedAt).toUTCString().replace(/:\d\d GMT$/, ' UTC') : '')}</div>
</header>

<div class="stats" id="stats"></div>
<div class="filters-note">Click a tile to filter, or filter by HTTP response code:
  <select id="statusFilter" style="background:var(--panel);color:var(--text);border:1px solid var(--line-strong);border-radius:8px;height:32px;padding:0 8px;font:inherit;margin-left:6px"></select>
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
    if(!n){el.innerHTML='<h2>No environment leaks detected</h2><p>'+DESC['env-leak']+'</p><p>Every link resolved to its expected production host. This is the desired result.</p>';return;}
    const leaks=[];
    (DATA.pages||[]).forEach(p=>(p.links||[]).forEach(l=>{if(l.category==='env-leak')leaks.push({page:p.pageUrl,href:l.href,finalUrl:l.finalUrl,detail:l.detail});}));
    el.innerHTML='<h2>'+n+' environment leak'+(n===1?'':'s')+' detected</h2><p>'+DESC['env-leak']+'</p><ul>'+leaks.map(k=>
      '<li><a href="'+esc(k.href)+'" target="_blank" rel="noopener">'+esc(k.href)+'</a>'+(k.finalUrl&&k.finalUrl!==k.href?' <span class="src">&rarr; '+esc(k.finalUrl)+'</span>':'')+'<br><span class="src">on '+esc(k.page)+(k.detail?' &mdash; '+esc(k.detail):'')+'</span></li>'
    ).join('')+'</ul>';
  }

  function renderLegend(){
    document.getElementById('legend').innerHTML=ORDER.map(c=>'<div class="legend-item"><div>'+catBadge(c)+'</div><div class="legend-desc">'+DESC[c]+'</div></div>').join('');
  }

  function tags(l){
    let t='';
    if(l.verifiedInBrowser)t+='<span class="tag">verified in the browser</span>';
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
      html+='<details class="page"'+(open?' open':'')+'><summary>'+(page.pageUrl?'<a href="'+esc(page.pageUrl)+'" target="_blank" rel="noopener" style="color:var(--accent);text-decoration:none" onclick="event.stopPropagation()">'+esc(page.pageLabel||page.pageUrl)+'</a>':esc(page.pageLabel||''))+' <span class="host">'+esc(page.pageHost||'')+' &middot; '+links.length+' link(s)</span><span class="pcount">'+pageMiniCounts(all)+'</span></summary>';
      html+='<table><thead><tr><th>Link text</th><th>Status</th><th>Target</th><th>Final URL</th><th>Locator</th></tr></thead><tbody>';
      links.forEach(l=>{
        html+='<tr class="row-'+l.category+'"><td>'+esc(l.text||'(no text)')+tags(l)+'</td><td>'+catBadge(l.category)+'<br><span class="loc">'+(l.status!=null?('HTTP '+l.status):'&mdash;')+'</span>'+(l.detail?'<br><span class="detail">'+esc(l.detail)+'</span>':'')+'</td><td><a href="'+esc(l.href)+'" target="_blank" rel="noopener">'+esc(l.href)+'</a>'+(l.browserTitle?'<br><span class="loc" title="Page title fetched in-browser &mdash; confirms the page opened">&#128196; &ldquo;'+esc(l.browserTitle)+'&rdquo;</span>':'')+'</td><td><span class="loc">'+(l.finalUrl&&l.finalUrl!==l.href?esc(l.finalUrl):'&mdash;')+'</span></td><td><span class="loc">'+esc(l.section||'')+'<br>'+esc(l.selector||'')+'</span></td></tr>';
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
