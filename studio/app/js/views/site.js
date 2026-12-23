// Site timeline: quality over every run — score, issues by severity, lab
// Core Web Vitals — with each run clickable.

import { api, esc, icon, when, ENGINES, ENGINE_ORDER, toast, askConfirm, canEdit } from '../lib.js';
import { drawLine, enter, token } from '../motion.js';

const W = 960;
const H = 260;
const PAD = { l: 44, r: 16, t: 16, b: 28 };

function chart(points, series, { yMax, yMin = 0, yFmt = (v) => v, height = H } = {}) {
  const n = points.length;
  const x = (i) => PAD.l + (n === 1 ? (W - PAD.l - PAD.r) / 2 : (i / (n - 1)) * (W - PAD.l - PAD.r));
  const max = yMax || Math.max(1, ...series.flatMap((s) => points.map((p) => s.get(p)).filter((v) => typeof v === 'number')));
  const min = Math.min(yMin, max - 1);
  const y = (v) => height - PAD.b - ((v - min) / (max - min)) * (height - PAD.t - PAD.b);
  const at = (k) => min + (max - min) * k;
  const grid = [0, 0.25, 0.5, 0.75, 1].map((k) => `<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(at(k))}" y2="${y(at(k))}" class="grid-line"/><text x="${PAD.l - 8}" y="${y(at(k)) + 4}" text-anchor="end" class="axis">${esc(yFmt(Math.round(at(k) * 10) / 10))}</text>`).join('');
  const lines = series.map((s) => {
    const pts = points.map((p, i) => [i, s.get(p)]).filter(([, v]) => typeof v === 'number');
    if (!pts.length) return '';
    const d = pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const area = s.fill ? `<path class="area" d="${d} L${x(pts[pts.length - 1][0])},${y(min)} L${x(pts[0][0])},${y(min)} Z" fill="${s.color}" opacity=".08"/>` : '';
    return `${area}<path class="line" d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round" stroke-linecap="round"/><g class="dots">${pts.map(([i, v]) => `<circle cx="${x(i)}" cy="${y(v)}" r="${s.width ? 4 : 3}" fill="${s.color}"><title>${esc(s.label)}: ${esc(yFmt(v))}</title></circle>`).join('')}</g>`;
  }).join('');
  const latest = points[n - 1];
  const label = `${series.map((s) => s.label).join(', ')} over ${n} run${n === 1 ? '' : 's'}${latest ? `; latest ${series.map((s) => `${s.label} ${typeof s.get(latest) === 'number' ? yFmt(s.get(latest)) : 'n/a'}`).join(', ')}` : ''}`;
  const hits = points.map((p, i) => `<rect class="hit" data-i="${i}" x="${x(i) - (W / Math.max(n, 2)) / 2}" y="0" width="${W / Math.max(n, 2)}" height="${height}"/>`).join('');
  return `<svg viewBox="0 0 ${W} ${height}" class="chart" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>${grid}${lines}${hits}</svg>`;
}

export async function render(root, params, { setCrumbs }) {
  root.innerHTML = '<div class="panel skeleton" style="height:420px"></div>';
  const [t, sites] = await Promise.all([api(`/api/sites/${params.slug}/timeline`), api('/api/sites').catch(() => [])]);
  const site = sites.find((s) => s.slug === params.slug);
  const name = site ? site.siteName : params.slug;
  setCrumbs(['Runs', name, 'History']);
  const runs = t.runs;
  const last = runs[runs.length - 1];
  const first = runs[0];
  const delta = last && first && typeof last.score === 'number' && typeof first.score === 'number' ? last.score - first.score : null;
  const engines = ENGINE_ORDER.filter((k) => runs.some((r) => typeof r.engines[k] === 'number'));
  // Fit the score axis to the data: 96 → 99 is a visible change, not a flat line at the top of 0–100.
  const lowest = Math.min(100, ...runs.flatMap((r) => [r.score, ...engines.map((k) => r.engines[k])]).filter((v) => typeof v === 'number'));
  // The range is a multiple of 20 so the five gridlines land on whole numbers.
  const scoreFloor = Math.max(0, 100 - Math.max(20, Math.ceil((100 - lowest + 5) / 20) * 20));

  root.innerHTML = `
    <div class="row wrap" style="justify-content:space-between;margin-bottom:16px">
      <div><h1 class="title">${esc(name)}</h1>
        <p class="lede">${last ? `Score ${last.score ?? '—'}${runs.length > 1 && delta != null ? ` · <span class="delta ${delta >= 0 ? 'up' : 'down'}">${delta > 0 ? '+' : delta < 0 ? '−' : '±'}${Math.abs(delta)}</span> across ${runs.length} runs since ${esc(when(first.finishedAt))}` : ` · one run, ${esc(when(last.finishedAt))}`}` : 'No runs yet.'}</p></div>
      ${last ? `<div class="row wrap"><a class="btn" href="#/findings/${esc(params.slug)}/${esc(last.runId)}">${icon('list')}Latest issues</a><a class="btn primary" href="#/launch?again=${esc(params.slug)}/${esc(last.runId)}">${icon('refresh')}Run again</a></div>` : ''}
    </div>
    ${runs.length === 1 ? `
    <section class="panel pad history-first"><h2>History starts with the next run</h2>
      <p class="muted">One run is a point, not a trend. Run this site again and this page charts its score, its issues by severity and its load speed over time, and the Issues tab marks each problem as new, fixed or still open.</p></section>` : ''}
    ${runs.length ? `${runs.length > 1 ? `
    <section class="panel pad"><div class="panel-head"><h2>${icon('radar')}Quality score</h2><div class="grow"></div><div class="legend-row">${['score', ...engines].map((k) => `<span><i style="background:${k === 'score' ? 'var(--cyan)' : ENGINES[k].color}"></i>${k === 'score' ? 'Score' : esc(ENGINES[k].name)}</span>`).join('')}</div></div>
      <div class="chart-wrap" id="c-score">${chart(runs, [{ label: 'Score', color: '#B8571A', width: 3, fill: true, get: (r) => r.score }, ...engines.map((k) => ({ label: ENGINES[k].name, color: ENGINES[k].color, get: (r) => r.engines[k] }))], { yMax: 100, yMin: scoreFloor })}</div>
      <div class="chart-tip" id="tip" hidden></div></section>
    <div class="grid cols-2" style="gap:18px;margin-top:18px">
      <section class="panel pad"><div class="panel-head"><h2>${icon('list')}Issues</h2><div class="grow"></div><div class="legend-row"><span><i style="background:var(--bad)"></i>Critical</span><span><i style="background:var(--warn)"></i>Major</span><span><i style="background:var(--info)"></i>Minor</span></div></div>
        <div class="chart-wrap">${chart(runs, [['critical', '#B42318'], ['major', '#B07A10'], ['minor', '#3E5C76']].map(([k, c]) => ({ label: k, color: c, get: (r) => r.bySeverity[k] })), { height: 200 })}</div></section>
      <section class="panel pad"><div class="panel-head"><h2>${icon('gauge')}Largest paint (lab)</h2></div>
        ${runs.some((r) => r.vitals.largestContentfulPaintMs) ? `<div class="chart-wrap">${chart(runs, [{ label: 'LCP', color: '#5E5287', width: 3, fill: true, get: (r) => r.vitals.largestContentfulPaintMs }], { height: 200, yFmt: (v) => `${(v / 1000).toFixed(1)}s` })}</div>` : '<p class="muted">Run Lighthouse to chart Core Web Vitals over time.</p>'}</section>
    </div>` : ''}
    <section class="panel pad" style="margin-top:18px" id="budgets"><div class="panel-head"><h2>${icon('shield')}Quality budgets</h2><div class="grow"></div><span class="muted">A run that breaks one is marked, and <span class="mono">node cli.js gate</span> exits 1</span></div>
      <form class="budget-form" id="bform">${[['minScore', 'Minimum score', '85'], ['maxNewIssues', 'Max new or regressed issues', '0'], ['maxCritical', 'Max critical issues', '0'], ['maxSeriousA11y', 'Max serious accessibility issues', '0'], ['maxLcpMs', 'Max largest paint (ms)', '2500'], ['maxCls', 'Max layout shift', '0.1'], ['maxVisualRegions', 'Max changed visual regions', '0']].map(([k, l, ph]) => `<label class="field"><span>${l}</span><input class="input" type="number" step="any" min="0" name="${k}" placeholder="off (e.g. ${ph})"></label>`).join('')}
        <div class="row" style="align-items:end"><button class="btn primary" type="submit">${icon('check')}Save budgets</button></div></form></section>
    <section class="panel pad" style="margin-top:18px"><div class="panel-head"><h2>${icon('clock')}Runs</h2></div>
      <div class="run-strip">${[...runs].reverse().map((r) => `<a class="run-pill ${r.outcome}" href="#/findings/${esc(params.slug)}/${esc(r.runId)}"><b>${r.score ?? '—'}</b><span>${esc(when(r.finishedAt))}</span><span class="muted">${r.issues ?? '—'} issues</span></a>`).join('')}</div></section>
    ${canEdit() ? `<p class="danger-row"><button class="btn sm ghost danger-text" id="delete-site">${icon('trash')}Delete this website and all its runs</button></p>` : ''}` : '<section class="panel pad empty"><h3>No runs</h3></section>'}`;

  // The lines draw themselves once, the first time this history is opened in
  // a session (or after a new run adds a point); afterwards they are simply there.
  if (runs.length > 1) {
    const key = `ql.drawn.${params.slug}`;
    let drawn = '';
    try { drawn = sessionStorage.getItem(key) || ''; sessionStorage.setItem(key, String(runs.length)); } catch (_) { drawn = String(runs.length); }
    if (drawn !== String(runs.length)) {
      root.querySelectorAll('svg.chart').forEach((svg) => {
        svg.querySelectorAll('path.line').forEach((p) => drawLine(p));
        svg.querySelectorAll('path.area, g.dots').forEach((g) => enter(g, { dur: '--dur-base', delay: token('--dur-draw') * 0.6 }));
      });
    }
  }

  root.querySelector('#delete-site')?.addEventListener('click', async () => {
    if (!await askConfirm('Delete this website?', `All ${runs.length} run${runs.length === 1 ? '' : 's'}, its baseline screenshots, budgets and triage are removed for good.`, 'Delete website', { danger: true })) return;
    try {
      await api(`/api/sites/${params.slug}`, { method: 'DELETE' });
      toast('Website deleted.', 'good');
      location.hash = '#/';
    } catch (e) { toast(e.message, 'bad'); }
  });

  const bform = root.querySelector('#bform');
  if (bform) {
    api(`/api/sites/${params.slug}/budgets`).then((b) => { for (const [k, v] of Object.entries(b)) if (bform.elements[k]) bform.elements[k].value = v; }).catch(() => {});
    bform.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries([...bform.elements].filter((x) => x.name).map((x) => [x.name, x.value.trim()]));
      try { await api(`/api/sites/${params.slug}/budgets`, { method: 'POST', body }); toast('Budgets saved: the next run of this site is judged against them.', 'good'); } catch (err) { toast(err.message, 'bad'); }
    });
  }
  const tip = root.querySelector('#tip');
  root.querySelector('#c-score')?.addEventListener('mousemove', (e) => {
    const hit = e.target.closest('.hit');
    if (!hit) { tip.hidden = true; return; }
    const r = runs[Number(hit.dataset.i)];
    tip.hidden = false;
    tip.innerHTML = `<strong>${r.score ?? '—'}</strong> · ${esc(when(r.finishedAt))}<br>${r.issues ?? '—'} issues (${r.bySeverity.critical} critical)<br>${engines.map((k) => `${esc(ENGINES[k].name)} ${r.engines[k] ?? '—'}`).join(' · ')}`;
    const box = root.querySelector('#c-score').getBoundingClientRect();
    tip.style.left = `${Math.min(box.width - 220, Math.max(0, e.clientX - box.left + 12))}px`;
  });
  root.querySelector('#c-score')?.addEventListener('click', (e) => {
    const hit = e.target.closest('.hit');
    if (hit) location.hash = `#/findings/${params.slug}/${runs[Number(hit.dataset.i)].runId}`;
  });
  return null;
}
