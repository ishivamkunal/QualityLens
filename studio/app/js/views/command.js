// Overview: every website, worst first, and the most recent runs.

import { api, esc, icon, tone, when, duration, ENGINES, ENGINE_ORDER, live, subscribe, outcomeLabel, place, canEdit } from '../lib.js';
import { quickStart, bindQuickStart } from '../quick.js';


/** counts (optional): "slug/runId" -> { critical, major, minor } for runs whose issues are known. */
export function runsTable(runs, counts = {}) {
  if (!runs.length) return '<div class="empty">No runs yet.</div>';
  return `<table class="runs-table"><thead><tr><th>Score</th><th>Website</th><th>Checks</th><th>Result</th><th>Duration</th><th>Finished</th></tr></thead><tbody>
    ${runs.map((r) => {
      const [t, label] = outcomeLabel(r.outcome, counts[`${r.slug}/${r.runId}`]);
      const checks = Object.entries(r.checks || {}).filter(([, on]) => on).map(([k]) => k);
      const names = checks.filter((c) => ENGINES[c]).map((c) => ENGINES[c].name);
      return `<tr data-href="#/run/${esc(r.slug)}/${esc(r.runId)}" tabindex="0">
        <td><span class="score-pill ${tone(r.score)}">${r.score ?? '—'}</span></td>
        <td><strong>${esc(r.siteName)}</strong><span class="sub">${r.pages ? `${r.pages} page${r.pages === 1 ? '' : 's'} · ${esc((r.viewports || []).join(', ') || '—')}` : 'No pages recorded'}</span></td>
        <td>${names.length ? `<span class="check-names" title="${esc(names.join(', '))}">${esc(names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', '))}</span>` : '<span class="muted">Baseline</span>'}</td>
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
export function engineLedger(engineScores, findings, slug, runId, { lost = {}, checks = null, incomplete = {} } = {}) {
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
      ? (checks && checks[key] ? '<span class="ledger-warn">Could not run, so nothing is known about it.</span>' : 'Not part of this scan.')
      : lost[key]
        ? `<b>Where it lost</b>${lost[key]}`
        : count ? `${count} finding${count === 1 ? '' : 's'}.` : `Clean. ${esc(meta.clean)}`;
    const gap = ran && incomplete[key] ? `<span class="ledger-warn" style="display:block">Could not run on ${incomplete[key].failed} of ${incomplete[key].total} page views, so there may be more.</span>` : '';
    const side = !ran ? '' : `${count ? `${count} finding${count === 1 ? '' : 's'}` : 'Open'}${icon('arrow')}`;
    const tag = ran ? 'a' : 'div';
    return `<${tag} class="ledger-row ${ran ? '' : 'off'}" data-engine="${key}" ${ran ? `href="#/findings/${esc(slug)}/${esc(runId)}?engine=${key}"` : ''} aria-label="${esc(meta.name)}: ${ran ? `${score} out of 100, ${count} finding${count === 1 ? '' : 's'}` : checks && checks[key] ? 'could not run' : 'not part of this scan'}">
      <span class="ledger-value ${valueTone}">${ran ? score : '—'}</span>
      <span><span class="ledger-name">${esc(meta.name)}</span><span class="ledger-lost" data-lost="${key}" style="display:block">${line}</span>${gap}</span>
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
      <section class="first-run">
        <h1>Check a website</h1>
        ${canEdit() ? quickStart({ hero: true }) : '<p>Nothing has been checked in this workspace yet.</p>'}
        <ol class="first-steps">
          <li><b>Type an address.</b> QualityLens opens it in a real browser, the way a visitor would.</li>
          <li><b>Watch it work.</b> Most pages take well under a minute.</li>
          <li><b>Get a short list.</b> What is wrong, how serious it is, and what to do about it.</li>
        </ol>
        <p class="first-foot">Everything runs and is saved on ${place()}. <a href="#/launch">More options</a> · <a href="#/help">How it works</a></p>
      </section>`;
    bindQuickStart(root);
    return null;
  }

  const paint = () => {
    const rows = sites.map((site) => {
      const siteRuns = runs.filter((r) => r.slug === site.slug);
      const latest = siteRuns[0];
      const scored = siteRuns.filter((r) => typeof r.score === 'number');
      const delta = scored.length > 1 ? scored[0].score - scored[1].score : null;
      // Open issues as the run page counts them; older servers send findings only.
      const issues = site.issues || null;
      const open = issues ? issues.open : Object.values((latest && latest.findings) || {}).reduce((a, b) => a + (b || 0), 0);
      return { site, latest, delta, open, critical: issues ? issues.critical : 0, major: issues ? issues.major : 0, trend: [...scored].reverse().map((r) => r.score) };
    }).filter((r) => r.latest);
    // What needs you first: failed runs, then critical, then major issues, then
    // the lowest score. Minor issues alone never make a site urgent; an older
    // server that sends no severities counts every open issue.
    rows.sort((a, b) => (a.latest.outcome === 'failed' ? 0 : 1) - (b.latest.outcome === 'failed' ? 0 : 1)
      || b.critical - a.critical || b.major - a.major || (a.latest.score ?? 101) - (b.latest.score ?? 101) || b.open - a.open);
    const serious = (r) => (r.site.issues ? r.critical + r.major : r.open);
    const attention = rows.filter((r) => r.latest.outcome === 'failed' || serious(r));
    const minorOnly = rows.filter((r) => r.latest.outcome !== 'failed' && !serious(r) && r.open);
    const first = attention[0];
    const n = rows.length;
    const minorTotal = minorOnly.reduce((a, r) => a + r.open, 0);
    const headline = first
      ? (first.latest.outcome === 'failed' ? `${first.site.siteName}: the last run failed` : `Start with ${first.site.siteName}`)
      : minorOnly.length ? `${n === 1 ? `${rows[0].site.siteName} looks` : `All ${n} websites look`} good`
        : `${n === 1 ? 'Your website is' : `All ${n} websites are`} clean`;
    const why = first
      ? (first.latest.outcome === 'failed' ? 'It stopped before finishing, so its results are incomplete.'
        : `${[first.critical && `${first.critical} critical`, first.major && `${first.major} major`].filter(Boolean).join(' and ') || first.open} issue${(first.critical + first.major || first.open) === 1 ? '' : 's'} to fix, score ${first.latest.score ?? '—'}.`)
      : minorOnly.length ? `Nothing urgent: ${minorTotal} minor issue${minorTotal === 1 ? '' : 's'} to tidy up when you have time.`
        : 'Every check that ran passed.';
    const others = attention.length - (first ? 1 : 0);
    const reviewTarget = first || minorOnly[0];
    const showTrend = rows.some((r) => r.trend.filter((v) => typeof v === 'number').length > 1);
    root.innerHTML = `
      <div class="page-head">
        <div><h1>${esc(headline)}</h1><p>${esc(why)} ${n > 1 && first ? `${others ? `${others} other website${others === 1 ? ' needs' : 's need'} attention too.` : 'The others have nothing urgent.'} ` : ''}Newest run: ${esc(runs[0].siteName || runs[0].slug)}, ${esc(when(runs[0].finishedAt))}.</p></div>
        ${reviewTarget && reviewTarget.latest.outcome !== 'failed' ? `<a class="btn ${first ? 'primary' : ''}" href="#/findings/${esc(reviewTarget.latest.slug)}/${esc(reviewTarget.latest.runId)}">${icon('list')}${first ? 'Review its issues' : 'See the minor issues'}</a>` : ''}
      </div>
      <div id="live-mini"></div>
      ${canEdit() ? quickStart() : ''}
      <table class="runs-table sites-table">
        <thead><tr><th>Website</th><th>Score</th><th>Open issues</th><th>Last result</th>${showTrend ? '<th>Trend</th>' : ''}<th>Last run</th></tr></thead>
        <tbody>${rows.map(({ site, latest, delta, open, critical, trend }) => {
          const [t, label] = outcomeLabel(latest.outcome, site.issues);
          return `<tr data-href="#/run/${esc(latest.slug)}/${esc(latest.runId)}" tabindex="0" aria-label="${esc(site.siteName)}: ${esc(label)}, open its latest run">
            <td><strong>${esc(site.siteName)}</strong><span class="sub">${latest.pages || '—'} page${latest.pages === 1 ? '' : 's'} · ${esc((latest.viewports || []).join(', '))}</span></td>
            <td><span class="score-pill ${tone(latest.score)}">${latest.score ?? '—'}</span>${delta ? ` <span class="delta ${delta > 0 ? 'up' : 'down'}">${delta > 0 ? '+' : '−'}${Math.abs(delta)}</span>` : ''}</td>
            <td><span class="mono">${open || '<span class="muted">0</span>'}</span>${critical ? ` <span class="crit-note">${critical} critical</span>` : ''}</td>
            <td><span class="badge ${t}"><span class="pip"></span>${esc(label)}</span></td>
            ${showTrend ? `<td class="trend-cell">${miniTrend(trend)}</td>` : ''}
            <td class="muted">${esc(when(latest.finishedAt))}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>

      <section class="run-section">
        <div class="section-head"><h2>Recent runs</h2><a class="btn sm" href="#/runs">All runs</a></div>
        <div class="panel">${runsTable(runs.slice(0, 8), Object.fromEntries(sites.filter((s) => s.issues && s.latest).map((s) => [`${s.slug}/${s.latest.runId}`, s.issues])))}</div>
      </section>`;
    bindRows(root);
    bindQuickStart(root);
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
