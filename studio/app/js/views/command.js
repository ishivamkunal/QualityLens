// Command: the headline score, radar of the latest run, engines, trend, runs.

import { api, esc, icon, tone, gradeLabel, when, duration, ENGINES, ENGINE_ORDER, live, subscribe } from '../lib.js';
import { scoreRing, animateIn, sparkline, startRadar } from '../fx.js';

const SITE_KEY = 'qualitylens.command.site';

export function runsTable(runs) {
  if (!runs.length) return '<div class="empty">No runs yet.</div>';
  const outcome = {
    completed: ['good', 'Clean'], 'issues-found': ['warn', 'Findings'], failed: ['bad', 'Failed'], stopped: ['muted', 'Stopped'],
  };
  return `<table class="runs-table"><thead><tr><th>Score</th><th>Website</th><th>Checks</th><th>Result</th><th>Duration</th><th>Finished</th></tr></thead><tbody>
    ${runs.map((r) => {
      const [t, label] = outcome[r.outcome] || ['muted', r.outcome || '—'];
      const checks = Object.entries(r.checks || {}).filter(([, on]) => on).map(([k]) => k);
      return `<tr data-href="#/run/${esc(r.slug)}/${esc(r.runId)}" tabindex="0">
        <td><span class="score-pill ${tone(r.score)}">${r.score ?? '—'}</span></td>
        <td><strong>${esc(r.siteName)}</strong><div class="muted mono">${esc(r.runId)}</div></td>
        <td><div class="row" style="gap:6px">${checks.map((c) => ENGINES[c] ? `<span title="${esc(ENGINES[c].name)}" style="color:${ENGINES[c].color};display:inline-flex;width:18px;height:18px">${icon(ENGINES[c].icon)}</span>` : '').join('') || '<span class="muted">baseline</span>'}</div></td>
        <td><span class="badge ${t}"><span class="pip"></span>${esc(label)}</span></td>
        <td class="mono muted">${duration(r.durationMs)}</td>
        <td class="muted">${esc(when(r.finishedAt))}</td>
      </tr>`;
    }).join('')}
  </tbody></table>`;
}

export function bindRows(root) {
  root.querySelectorAll('tr[data-href]').forEach((row) => {
    const go = () => { location.hash = row.dataset.href; };
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  });
}

export function engineCards(engineScores, findings, slug, runId) {
  return ENGINE_ORDER.map((key) => {
    const meta = ENGINES[key];
    const score = engineScores ? engineScores[key] : undefined;
    const ran = typeof score === 'number';
    const count = findings ? findings[key] : 0;
    return `<button class="engine ${ran ? '' : 'off'}" ${ran ? `data-href="#/findings/${esc(slug)}/${esc(runId)}?engine=${key}"` : 'disabled'} aria-label="${esc(meta.name)}: ${ran ? score + ' out of 100' : 'not run'}">
      <div class="row"><div class="ico" style="color:${meta.color}">${icon(meta.icon)}</div><div class="name">${esc(meta.name)}</div></div>
      <div class="val">${ran ? score : '—'}<small>${ran ? (count ? `${count} finding${count === 1 ? '' : 's'}` : 'clean') : 'not run'}</small></div>
      <div class="meter ${tone(ran ? score : null)}"><i style="width:${ran ? score : 0}%"></i></div>
    </button>`;
  }).join('');
}

export async function render(root, _params, { setCrumbs }) {
  setCrumbs(['Overview']);
  root.innerHTML = `<div class="hero"><div class="panel skeleton" style="height:360px"></div><div class="panel skeleton" style="height:360px"></div></div>`;
  const [sites, runs] = await Promise.all([api('/api/sites'), api('/api/runs')]);

  if (!runs.length) {
    root.innerHTML = `
      <section class="panel pad" style="padding:56px 40px;overflow:hidden">
        <div class="empty" style="padding:0">
          <div class="orb"></div>
          <p class="eyebrow" style="margin-top:22px">Mission control</p>
          <h1 class="title">Point it at a website.<br><span class="grad-text">Watch every page get inspected.</span></h1>
          <p class="lede" style="margin:0 auto 26px">Links, images, browser errors, layout, page health, Lighthouse and visual changes — checked in a real browser, scored in one number.</p>
          <a class="btn primary xl" href="#/launch">${icon('rocket')}Launch your first scan</a>
        </div>
      </section>`;
    return null;
  }

  let siteSlug = '';
  try { siteSlug = localStorage.getItem(SITE_KEY) || ''; } catch (_) { /* private mode */ }
  if (!sites.some((s) => s.slug === siteSlug)) siteSlug = sites[0].slug;
  let stopRadar = () => {};

  const paint = async () => {
    const site = sites.find((s) => s.slug === siteSlug) || sites[0];
    const siteRuns = runs.filter((r) => r.slug === site.slug);
    const latest = siteRuns.find((r) => typeof r.score === 'number') || siteRuns[0];
    const previous = siteRuns.filter((r) => typeof r.score === 'number')[1];
    const delta = latest && previous && typeof latest.score === 'number' ? latest.score - previous.score : null;
    let detail = null;
    try { detail = await api(`/api/runs/${latest.slug}/${latest.runId}`); } catch (_) { /* radar stays empty */ }

    const blips = detail ? detail.thumbs.map((t) => ({ id: `${t.label}/${t.viewport}`, label: `${new URL(t.url).pathname} · ${t.viewport}`, verdict: t.verdict || 'unknown' })) : [];
    const totalFindings = Object.values(latest.findings || {}).reduce((a, b) => a + (b || 0), 0);

    root.innerHTML = `
      <section class="hero">
        <div class="panel hero-main">
          <div class="row wrap" style="justify-content:space-between">
            <div>
              <p class="eyebrow">Overview</p>
              <h1 class="title"><span class="grad-text">${esc(site.siteName)}</span></h1>
              <p class="lede">Last checked ${esc(when(latest.finishedAt))} · ${latest.pages || '—'} page${latest.pages === 1 ? '' : 's'} × ${(latest.viewports || []).length || '—'} screen${(latest.viewports || []).length === 1 ? '' : 's'} · ${duration(latest.durationMs)}</p>
            </div>
            ${sites.length > 1 ? `<div class="site-switch" role="group" aria-label="Choose website">${sites.slice(0, 6).map((s) => `<button class="chip" data-site="${esc(s.slug)}" aria-pressed="${s.slug === site.slug}">${esc(s.siteName)}</button>`).join('')}</div>` : ''}
          </div>
          <div class="score-wrap">
            ${scoreRing(latest.score)}
            <div class="score-meta stack" style="gap:10px">
              <div><h2>${esc(gradeLabel(latest.score))}</h2>
                <div class="row">${delta === 0 ? '<span class="muted">No change since last run</span>' : delta != null ? `<span class="delta ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta)} since last run</span>` : '<span class="muted">First scored run</span>'}</div></div>
              <div class="row wrap">
                <span class="badge ${totalFindings ? 'warn' : 'good'}"><span class="pip"></span>${totalFindings ? `${totalFindings} finding${totalFindings === 1 ? '' : 's'}` : 'No findings'}</span>
                ${latest.outcome === 'failed' ? '<span class="badge bad"><span class="pip"></span>Run failed</span>' : ''}
              </div>
              <div class="row wrap" style="margin-top:6px">
                <a class="btn primary" href="#/findings/${esc(latest.slug)}/${esc(latest.runId)}">${icon('list')}Explore findings</a>
                <a class="btn" href="#/map/${esc(latest.slug)}/${esc(latest.runId)}">${icon('graph')}Site map</a>
                <a class="btn ghost" href="#/run/${esc(latest.slug)}/${esc(latest.runId)}">Run details ${icon('arrow')}</a>
              </div>
            </div>
          </div>
        </div>
        <div class="panel radar-panel">
          <div class="panel-head"><h2>Page radar</h2><div class="grow"></div><span class="muted mono">${blips.length} page × screen</span></div>
          <canvas id="radar" aria-label="Radar of checked pages: problems sit on the outer ring" role="img"></canvas>
          <div class="radar-legend"><span><i style="background:#34f0a3"></i>Healthy</span><span><i style="background:#ffc547"></i>Needs review</span><span><i style="background:#ff5572"></i>Down</span><span><i style="background:#8d7dff"></i>Not graded</span></div>
        </div>
      </section>

      <section style="margin-top:22px">
        <div class="panel-head"><h2>Engines</h2><div class="grow"></div><span class="muted">Click an engine to see its findings</span></div>
        <div class="engines">${engineCards(latest.engineScores, latest.findings, latest.slug, latest.runId)}</div>
      </section>

      <section class="grid cols-2" style="margin-top:22px">
        <div class="panel pad">
          <div class="panel-head"><h2>Quality trend</h2><div class="grow"></div><span class="muted mono">${site.trend.length} scored run${site.trend.length === 1 ? '' : 's'}</span></div>
          ${sparkline(site.trend.map((t) => t.score))}
        </div>
        <div class="panel pad">
          <div class="panel-head"><h2>Live</h2><div class="grow"></div><a class="btn sm" href="#/live">${icon('pulse')}Open</a></div>
          <div id="live-mini"></div>
        </div>
      </section>

      <section class="panel pad" style="margin-top:22px">
        <div class="panel-head"><h2>Recent runs</h2><div class="grow"></div><a class="btn sm ghost" href="#/runs">All runs ${icon('arrow')}</a></div>
        ${runsTable(runs.slice(0, 8))}
      </section>`;

    animateIn(root);
    stopRadar();
    stopRadar = startRadar(root.querySelector('#radar'), blips);
    root.querySelectorAll('[data-site]').forEach((b) => b.addEventListener('click', () => {
      siteSlug = b.dataset.site;
      try { localStorage.setItem(SITE_KEY, siteSlug); } catch (_) { /* ignore */ }
      paint();
    }));
    root.querySelectorAll('.engine[data-href]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.href; }));
    bindRows(root);
    paintLive();
  };

  const paintLive = () => {
    const host = root.querySelector('#live-mini');
    if (!host) return;
    if (live.state === 'running' && live.plan) {
      const targets = [...live.targets.values()];
      const done = targets.filter((t) => t.state === 'done').length;
      host.innerHTML = `<p style="margin:0 0 10px"><strong>${esc(live.plan.siteName)}</strong> <span class="muted">is being checked now.</span></p>
        <div class="meter"><i style="width:${Math.round(live.pct)}%;animation:none"></i></div>
        <p class="muted mono" style="margin:10px 0 0">${done}/${targets.length} pages scanned · ${esc(live.label || live.stage)}</p>`;
    } else {
      host.innerHTML = `<p class="muted" style="margin:0 0 14px">No scan running. Launch one and watch every page get inspected live.</p><a class="btn primary" href="#/launch">${icon('rocket')}Launch scan</a>`;
    }
  };

  await paint();
  const unsubscribe = subscribe((type) => {
    if (type === 'complete') { setTimeout(() => window.dispatchEvent(new HashChangeEvent('hashchange')), 300); return; }
    if (['plan', 'progress', 'target', 'status'].includes(type)) paintLive();
  });
  return () => { stopRadar(); unsubscribe(); };
}
