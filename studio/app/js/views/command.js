// Overview: every website, worst first, and the most recent runs.

import { api, esc, icon, tone, gradeLabel, when, duration, ENGINES, ENGINE_ORDER, live, subscribe } from '../lib.js';

export function runsTable(runs) {
  if (!runs.length) return '<div class="empty">No runs yet.</div>';
  const outcome = {
    completed: ['good', 'Passed'], 'issues-found': ['warn', 'Issues found'], failed: ['bad', 'Failed'], stopped: ['muted', 'Stopped'],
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

/** A small inline trend line for a table cell. */
function miniTrend(points) {
  const ys = points.filter((v) => typeof v === 'number').slice(-12);
  if (ys.length < 2) return '<span class="muted">—</span>';
  const w = 80, h = 22, max = 100;
  const d = ys.map((v, i) => `${i ? 'L' : 'M'}${((i / (ys.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(' ');
  return `<svg class="mini-trend" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Score trend: ${ys.join(', ')}"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;
}

const OUTCOME = { completed: ['good', 'Passed'], 'issues-found': ['warn', 'Issues found'], failed: ['bad', 'Failed'], stopped: ['muted', 'Stopped'] };

export async function render(root, _params, { setCrumbs }) {
  setCrumbs(['Overview']);
  root.innerHTML = '<div class="panel skeleton" style="height:320px"></div>';
  const [sites, runs] = await Promise.all([api('/api/sites'), api('/api/runs')]);

  if (!runs.length) {
    root.innerHTML = `
      <div class="page-head"><div><h1>Overview</h1><p>No websites checked yet.</p></div></div>
      <section class="panel pad empty">
        <h2>Check your first website</h2>
        <p style="max-width:60ch;margin:0 auto 20px">QualityLens opens each page in a real browser and checks links, images, browser errors, layout, accessibility, performance and visual changes. Everything runs on this computer.</p>
        <a class="btn primary" href="#/launch">${icon('rocket')}New scan</a>
      </section>`;
    return null;
  }

  const paint = () => {
    const rows = sites.map((site) => {
      const siteRuns = runs.filter((r) => r.slug === site.slug);
      const latest = siteRuns[0];
      const scored = siteRuns.filter((r) => typeof r.score === 'number');
      const delta = scored.length > 1 ? scored[0].score - scored[1].score : null;
      const open = Object.values((latest && latest.findings) || {}).reduce((a, b) => a + (b || 0), 0);
      return { site, latest, delta, open, trend: [...scored].reverse().map((r) => r.score) };
    }).filter((r) => r.latest);
    // What needs attention first: failed, then most issues, then lowest score.
    const rank = { failed: 0, 'issues-found': 1, stopped: 2, completed: 3 };
    rows.sort((a, b) => (rank[a.latest.outcome] ?? 4) - (rank[b.latest.outcome] ?? 4) || b.open - a.open || (a.latest.score ?? 101) - (b.latest.score ?? 101));
    const attention = rows.filter((r) => r.latest.outcome === 'failed' || r.open).length;
    root.innerHTML = `
      <div class="page-head">
        <div><h1>Overview</h1><p>${rows.length} website${rows.length === 1 ? '' : 's'} · ${attention ? `${attention} need${attention === 1 ? 's' : ''} attention` : 'all passing'} · last run ${esc(when(runs[0].finishedAt))}</p></div>
      </div>
      <div id="live-mini"></div>
      <section class="panel">
        <table class="runs-table sites-table">
          <thead><tr><th>Website</th><th>Last result</th><th>Score</th><th>Issues</th><th>Trend</th><th>Last run</th></tr></thead>
          <tbody>${rows.map(({ site, latest, delta, open, trend }) => {
            const [t, label] = OUTCOME[latest.outcome] || ['muted', latest.outcome || '—'];
            return `<tr data-href="#/findings/${esc(latest.slug)}/${esc(latest.runId)}" tabindex="0" aria-label="${esc(site.siteName)}: ${esc(label)}, open its latest issues">
              <td><strong>${esc(site.siteName)}</strong><div class="muted" style="font-size:12px">${latest.pages || '—'} page${latest.pages === 1 ? '' : 's'} · ${(latest.viewports || []).join(', ')}</div></td>
              <td><span class="badge ${t}"><span class="pip"></span>${esc(label)}</span></td>
              <td><span class="score-pill ${tone(latest.score)}">${latest.score ?? '—'}</span>${delta ? ` <span class="delta ${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '+' : '−'}${Math.abs(delta)}</span>` : ''}</td>
              <td>${open ? `<strong>${open}</strong>` : '<span class="muted">0</span>'}</td>
              <td class="trend-cell">${miniTrend(trend)}</td>
              <td class="muted">${esc(when(latest.finishedAt))}</td>
            </tr>`;
          }).join('')}</tbody>
        </table>
      </section>

      <section style="margin-top:24px">
        <div class="view-head"><h2>Recent runs</h2><a class="btn sm" href="#/runs">All runs</a></div>
        <div class="panel">${runsTable(runs.slice(0, 8))}</div>
      </section>`;
    bindRows(root);
    paintLive();
  };

  const paintLive = () => {
    const host = root.querySelector('#live-mini');
    if (!host) return;
    if (live.state === 'running' && live.plan) {
      const targets = [...live.targets.values()];
      const done = targets.filter((t) => t.state === 'done').length;
      host.innerHTML = `<a class="panel pad live-banner" href="#/live"><span class="badge info"><span class="pip"></span>Running</span>
        <strong>${esc(live.plan.siteName)}</strong><span class="muted">${done}/${targets.length} pages · ${esc(live.label || live.stage || '')}</span>
        <div class="meter" style="flex:1;min-width:120px"><i style="width:${Math.round(live.pct)}%;animation:none"></i></div><span>Open</span></a>`;
    } else host.innerHTML = '';
  };

  paint();
  const unsubscribe = subscribe((type) => {
    if (type === 'complete') { setTimeout(() => window.dispatchEvent(new HashChangeEvent('hashchange')), 300); return; }
    if (['plan', 'progress', 'target', 'status'].includes(type)) paintLive();
  });
  return () => unsubscribe();
}
