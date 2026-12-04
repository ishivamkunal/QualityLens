// Overview: every website, worst first, and the most recent runs.

import { api, esc, icon, tone, when, duration, ENGINES, ENGINE_ORDER, live, subscribe } from '../lib.js';

const OUTCOME = { completed: ['good', 'Passed'], 'issues-found': ['warn', 'Issues found'], failed: ['bad', 'Failed'], stopped: ['muted', 'Stopped'] };

export function runsTable(runs) {
  if (!runs.length) return '<div class="empty">No runs yet.</div>';
  return `<table class="runs-table"><thead><tr><th>Score</th><th>Website</th><th>Checks</th><th>Result</th><th>Duration</th><th>Finished</th></tr></thead><tbody>
    ${runs.map((r) => {
      const [t, label] = OUTCOME[r.outcome] || ['muted', r.outcome || '—'];
      const checks = Object.entries(r.checks || {}).filter(([, on]) => on).map(([k]) => k);
      const names = checks.filter((c) => ENGINES[c]).map((c) => ENGINES[c].name);
      return `<tr data-href="#/run/${esc(r.slug)}/${esc(r.runId)}" tabindex="0">
        <td><span class="score-pill ${tone(r.score)}">${r.score ?? '—'}</span></td>
        <td><strong>${esc(r.siteName)}</strong><span class="sub mono">${esc(r.runId)}</span></td>
        <td>${names.length ? `<span class="check-icons" role="img" title="${esc(names.join(', '))}" aria-label="Checks: ${esc(names.join(', '))}">${checks.map((c) => (ENGINES[c] ? icon(ENGINES[c].icon) : '')).join('')}</span>` : '<span class="muted">Baseline</span>'}</td>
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

/**
 * The check ledger: one ruled row per check, its score as the measured value,
 * and a line saying where it lost points. `lost` maps an engine to that line;
 * rows without one say what the check measured.
 */
export function engineLedger(engineScores, findings, slug, runId, lost = {}) {
  const rows = ENGINE_ORDER.map((key) => {
    const meta = ENGINES[key];
    const score = engineScores ? engineScores[key] : undefined;
    const ran = typeof score === 'number';
    const count = findings ? findings[key] || 0 : 0;
    return { key, meta, score, ran, count };
  });
  // Worst first: the rows that lost the most lead; checks that did not run last.
  rows.sort((a, b) => (a.ran === b.ran ? (a.ran ? a.score - b.score : 0) : a.ran ? -1 : 1));
  return `<div class="ledger" id="ledger">${rows.map(({ key, meta, score, ran, count }) => {
    const valueTone = !ran ? 'none' : score < 70 ? 'bad' : score < 90 ? 'warn' : '';
    const line = !ran
      ? 'Not run in this setup.'
      : lost[key]
        ? `<b>Where it lost</b>${lost[key]}`
        : count ? `${count} finding${count === 1 ? '' : 's'}.` : `Clean. ${esc(meta.desc)}`;
    const side = !ran ? '' : `${count ? `${count} finding${count === 1 ? '' : 's'}` : 'Open'}${icon('arrow')}`;
    const tag = ran ? 'a' : 'div';
    return `<${tag} class="ledger-row ${ran ? '' : 'off'}" data-engine="${key}" ${ran ? `href="#/findings/${esc(slug)}/${esc(runId)}?engine=${key}"` : ''} aria-label="${esc(meta.name)}: ${ran ? `${score} out of 100, ${count} finding${count === 1 ? '' : 's'}` : 'not run'}">
      <span class="ledger-value ${valueTone}">${ran ? score : '—'}</span>
      <span><span class="ledger-name">${esc(meta.name)}</span><span class="ledger-lost" data-lost="${key}" style="display:block">${line}</span></span>
      <span class="ledger-side">${side}</span>
    </${tag}>`;
  }).join('')}</div>`;
}

/** Kept for any caller that still asks for the old cards. */
export const engineCards = engineLedger;

/** A small inline trend line for a table cell. */
function miniTrend(points) {
  const ys = points.filter((v) => typeof v === 'number').slice(-12);
  if (ys.length < 2) return '<span class="muted">—</span>';
  const w = 80, h = 22, max = 100;
  const d = ys.map((v, i) => `${i ? 'L' : 'M'}${((i / (ys.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(' ');
  return `<svg class="mini-trend" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Score trend: ${ys.join(', ')}"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;
}

export async function render(root, _params, { setCrumbs }) {
  setCrumbs(['Overview']);
  root.innerHTML = '<div class="panel skeleton" style="height:320px"></div>';
  const [sites, runs] = await Promise.all([api('/api/sites'), api('/api/runs')]);

  if (!runs.length) {
    root.innerHTML = `
      <div class="page-head"><div><h1>Nothing checked yet</h1><p>Your websites and their results will be listed here.</p></div></div>
      <section class="empty" style="text-align:left;padding:0">
        <p style="margin:0 0 20px">QualityLens opens each page in a real browser and checks links, images, browser errors, layout, accessibility, performance and visual changes. Everything runs on this computer.</p>
        <a class="btn primary" href="#/launch">${icon('rocket')}Check a website</a>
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
    const headline = attention
      ? `${rows.length} website${rows.length === 1 ? '' : 's'}, ${attention === rows.length ? (rows.length === 1 ? 'it needs' : 'all need') : `${attention} need${attention === 1 ? 's' : ''}`} attention`
      : `${rows.length} website${rows.length === 1 ? '' : 's'}, all passing`;
    root.innerHTML = `
      <div class="page-head">
        <div><h1>${esc(headline)}</h1><p>Last run ${esc(when(runs[0].finishedAt))}. Worst first. Everything stays on this computer.</p></div>
      </div>
      <div id="live-mini"></div>
      <table class="runs-table sites-table">
        <thead><tr><th>Website</th><th>Score</th><th>Open findings</th><th>Last result</th><th>Trend</th><th>Last run</th></tr></thead>
        <tbody>${rows.map(({ site, latest, delta, open, trend }) => {
          const [t, label] = OUTCOME[latest.outcome] || ['muted', latest.outcome || '—'];
          return `<tr data-href="#/run/${esc(latest.slug)}/${esc(latest.runId)}" tabindex="0" aria-label="${esc(site.siteName)}: ${esc(label)}, open its latest run">
            <td><strong>${esc(site.siteName)}</strong><span class="sub">${latest.pages || '—'} page${latest.pages === 1 ? '' : 's'} · ${esc((latest.viewports || []).join(', '))}</span></td>
            <td><span class="score-pill ${tone(latest.score)}">${latest.score ?? '—'}</span>${delta ? ` <span class="delta ${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '+' : '−'}${Math.abs(delta)}</span>` : ''}</td>
            <td class="mono">${open || '<span class="muted">0</span>'}</td>
            <td><span class="badge ${t}"><span class="pip"></span>${esc(label)}</span></td>
            <td class="trend-cell">${miniTrend(trend)}</td>
            <td class="muted">${esc(when(latest.finishedAt))}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>

      <section class="run-section">
        <div class="section-head"><h2>Recent runs</h2><a class="btn sm" href="#/runs">All runs</a></div>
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
        <div class="meter" style="flex:1;min-width:120px"><i style="width:${Math.round(live.pct)}%"></i></div><span>Open</span></a>`;
    } else host.innerHTML = '';
  };

  paint();
  const unsubscribe = subscribe((type) => {
    if (type === 'complete') { setTimeout(() => window.dispatchEvent(new HashChangeEvent('hashchange')), 300); return; }
    if (['plan', 'progress', 'target', 'status'].includes(type)) paintLive();
  });
  return () => unsubscribe();
}
