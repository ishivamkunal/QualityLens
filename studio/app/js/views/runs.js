// Runs: the history list, and a run's detail page.

import { api, esc, icon, safeUrl, tone, gradeLabel, when, duration, pathOnly } from '../lib.js';
import { scoreRing, animateIn } from '../fx.js';
import { runsTable, bindRows, engineCards } from './command.js';

const REPORT_NAMES = { comparison: 'Visual comparison', link: 'Links', image: 'Images', console: 'Browser errors', consoleExcel: 'Errors (Excel)', layout: 'Layout', health: 'Health', audit: 'Lighthouse' };

export async function render(root, params, ctx) {
  return params.slug ? renderDetail(root, params, ctx) : renderList(root, ctx);
}

async function renderList(root, { setCrumbs }) {
  setCrumbs(['Runs']);
  root.innerHTML = '<div class="panel skeleton" style="height:420px"></div>';
  const runs = await api('/api/runs');
  const sites = [...new Map(runs.map((r) => [r.slug, r.siteName])).entries()];
  let site = '';
  let outcome = '';
  root.innerHTML = `
    <div class="row wrap" style="justify-content:space-between;margin-bottom:20px">
      <div><p class="eyebrow">History</p><h1 class="title" style="font-size:34px">Every run, scored</h1>
        <p class="lede">${runs.length} run${runs.length === 1 ? '' : 's'} across ${sites.length} website${sites.length === 1 ? '' : 's'}.</p></div>
      <div class="row wrap">
        <select class="input" id="r-site" aria-label="Website" style="width:220px"><option value="">All websites</option>${sites.map(([s, n]) => `<option value="${esc(s)}">${esc(n)}</option>`).join('')}</select>
        <select class="input" id="r-outcome" aria-label="Result" style="width:180px"><option value="">Any result</option><option value="completed">Clean</option><option value="issues-found">Findings</option><option value="failed">Failed</option><option value="stopped">Stopped</option></select>
      </div>
    </div>
    <section class="panel pad" id="r-table"></section>`;
  const paint = () => {
    const shown = runs.filter((r) => (!site || r.slug === site) && (!outcome || r.outcome === outcome));
    root.querySelector('#r-table').innerHTML = shown.length ? runsTable(shown) : `<div class="empty"><div class="orb"></div><h3>No runs here</h3><p>${runs.length ? 'No run matches these filters.' : 'Launch a scan to start the history.'}</p></div>`;
    bindRows(root);
  };
  root.querySelector('#r-site').addEventListener('change', (e) => { site = e.target.value; paint(); });
  root.querySelector('#r-outcome').addEventListener('change', (e) => { outcome = e.target.value; paint(); });
  paint();
  return null;
}

async function renderDetail(root, params, { setCrumbs }) {
  root.innerHTML = '<div class="panel skeleton" style="height:260px"></div>';
  const run = await api(`/api/runs/${params.slug}/${params.runId}`);
  setCrumbs(['Runs', run.siteName]);
  const outcome = { completed: ['good', 'Clean'], 'issues-found': ['warn', 'Findings to review'], failed: ['bad', 'Failed'], stopped: ['muted', 'Stopped'] }[run.outcome] || ['muted', run.outcome];
  const reports = Object.entries(run.reports || {}).filter(([, url]) => url);
  const vital = (label, value, fmt, good, ok) => {
    if (typeof value !== 'number') return '';
    const t = value <= good ? 'good' : value <= ok ? 'warn' : 'bad';
    return `<div class="vital"><div class="muted" style="font-size:12px">${label}</div><div class="n" style="color:var(--${t})">${fmt(value)}</div></div>`;
  };
  const avg = (key) => {
    const vals = run.vitals.map((v) => v.metrics && v.metrics[key]).filter((v) => typeof v === 'number');
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : undefined;
  };

  root.innerHTML = `
    <section class="panel run-hero">
      ${scoreRing(run.score)}
      <div style="min-width:0">
        <p class="eyebrow">${esc(when(run.finishedAt))} · ${esc(duration(run.durationMs))} · <span class="mono">${esc(run.runId)}</span></p>
        <h1 class="title" style="font-size:36px">${esc(run.siteName)}</h1>
        <div class="row wrap"><span class="badge ${outcome[0]}"><span class="pip"></span>${esc(outcome[1])}</span><span class="badge ${tone(run.score)}">${esc(gradeLabel(run.score))}</span>
          <span class="muted">${(run.plan.pages || []).length} page${(run.plan.pages || []).length === 1 ? '' : 's'} × ${(run.plan.viewports || []).length} screen${(run.plan.viewports || []).length === 1 ? '' : 's'}</span></div>
        ${run.error ? `<p style="color:var(--bad);margin:12px 0 0">${esc(run.error)}</p>` : ''}
      </div>
      <div class="stack" style="gap:10px">
        <a class="btn primary" href="#/findings/${esc(run.slug)}/${esc(run.runId)}">${icon('list')}Explore findings</a>
        <a class="btn" href="#/map/${esc(run.slug)}/${esc(run.runId)}">${icon('graph')}Site map</a>
      </div>
    </section>

    <section style="margin-top:22px">
      <div class="panel-head"><h2>Engines</h2></div>
      <div class="engines">${engineCards(run.engineScores, run.findings, run.slug, run.runId)}</div>
    </section>

    ${run.vitals.length ? `<section class="panel pad" style="margin-top:22px">
      <div class="panel-head"><h2>Core Web Vitals</h2><div class="grow"></div><span class="muted">Lab average across ${run.vitals.length} page${run.vitals.length === 1 ? '' : 's'}</span></div>
      <div class="vitals">
        ${vital('Largest paint', avg('largestContentfulPaintMs'), (v) => (v / 1000).toFixed(2) + ' s', 2500, 4000)}
        ${vital('Layout shift', avg('cumulativeLayoutShift'), (v) => v.toFixed(3), 0.1, 0.25)}
        ${vital('Blocking time', avg('totalBlockingTimeMs'), (v) => Math.round(v) + ' ms', 200, 600)}
        ${vital('First paint', avg('firstContentfulPaintMs'), (v) => (v / 1000).toFixed(2) + ' s', 1800, 3000)}
        ${vital('Speed index', avg('speedIndexMs'), (v) => (v / 1000).toFixed(2) + ' s', 3400, 5800)}
      </div></section>` : ''}

    ${run.thumbs.length ? `<section class="panel pad" style="margin-top:22px">
      <div class="panel-head"><h2>What the browser saw</h2><div class="grow"></div><span class="muted">${run.thumbs.filter((t) => t.thumb).length} screenshots</span></div>
      <div class="thumbs">${run.thumbs.map((t) => {
        const v = { healthy: ['good', 'Healthy'], 'needs-review': ['warn', 'Review'], down: ['bad', 'Down'] }[t.verdict];
        return `<figure class="thumb-card" style="margin:0">
          <div class="img">${t.thumb ? `<a href="${esc(safeUrl(t.thumb))}" target="_blank" rel="noopener"><img loading="lazy" src="${esc(safeUrl(t.thumb))}" alt="${esc(pathOnly(t.url))} on ${esc(t.viewport)}"></a>` : ''}</div>
          <figcaption class="cap"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><strong>${esc(pathOnly(t.url))}</strong> <span class="muted">${esc(t.viewport)}</span></span>${v ? `<span class="badge ${v[0]}">${v[1]}</span>` : ''}</figcaption>
        </figure>`;
      }).join('')}</div></section>` : ''}

    <section class="panel pad" style="margin-top:22px">
      <div class="panel-head"><h2>Full reports</h2><div class="grow"></div><span class="muted">Self-contained files you can share</span></div>
      <div class="report-links">${reports.length ? reports.map(([k, url]) => `<a class="btn" href="${esc(safeUrl(url))}" target="_blank" rel="noopener">${esc(REPORT_NAMES[k] || k)} ${icon('external')}</a>`).join('') : '<span class="muted">This run produced no reports.</span>'}</div>
    </section>`;
  animateIn(root);
  root.querySelectorAll('.engine[data-href]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.href; }));
  return null;
}
