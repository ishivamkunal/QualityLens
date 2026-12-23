// Runs: the history list, and a run's detail page.

import { api, esc, icon, safeUrl, tone, gradeLabel, when, duration, pathOnly, folderRow, bindFolder, place, edition, askConfirm, toast, canEdit } from '../lib.js';
import { runsTable, bindRows, engineLedger } from './command.js';
import { splitShared } from '../pure.js';

const REPORT_NAMES = { comparison: 'Visual comparison', link: 'Links', image: 'Images', console: 'Browser errors', consoleExcel: 'Errors (Excel)', layout: 'Layout', health: 'Health', audit: 'Lighthouse', a11y: 'Accessibility' };

export async function render(root, params, ctx) {
  return params.slug ? renderDetail(root, params, ctx) : renderList(root, ctx);
}

async function renderList(root, { setCrumbs }) {
  setCrumbs(['Runs']);
  root.innerHTML = '<div class="panel skeleton" style="height:420px"></div>';
  const [runs, siteList] = await Promise.all([api('/api/runs'), api('/api/sites').catch(() => [])]);
  const sites = [...new Map(runs.map((r) => [r.slug, r.siteName])).entries()];
  // Each site's latest run has its issues counted, so its result reads the same as on Overview.
  const counts = Object.fromEntries(siteList.filter((s) => s.issues && s.latest).map((s) => [`${s.slug}/${s.latest.runId}`, s.issues]));
  let site = '';
  let outcome = '';
  root.innerHTML = `
    <div class="row wrap" style="justify-content:space-between;margin-bottom:20px">
      <div><h1 class="title">Runs</h1>
        <p class="lede">${runs.length} run${runs.length === 1 ? '' : 's'} across ${sites.length} website${sites.length === 1 ? '' : 's'}.</p></div>
      <div class="row wrap">
        <select class="input" id="r-site" aria-label="Website" style="width:220px"><option value="">All websites</option>${sites.map(([s, n]) => `<option value="${esc(s)}">${esc(n)}</option>`).join('')}</select>
        <select class="input" id="r-outcome" aria-label="Result" style="width:180px"><option value="">Any result</option><option value="completed">Passed</option><option value="issues-found">Issues found</option><option value="failed">Failed</option><option value="stopped">Stopped</option></select>
      </div>
    </div>
    <section class="panel pad" id="r-table"></section>`;
  const paint = () => {
    const shown = runs.filter((r) => (!site || r.slug === site) && (!outcome || r.outcome === outcome));
    root.querySelector('#r-table').innerHTML = shown.length ? runsTable(shown, counts) : `<div class="empty"><h3>No runs here</h3><p>${runs.length ? 'No run matches these filters.' : 'Launch a scan to start the history.'}</p></div>`;
    bindRows(root);
  };
  root.querySelector('#r-site').addEventListener('change', (e) => { site = e.target.value; paint(); });
  root.querySelector('#r-outcome').addEventListener('change', (e) => { outcome = e.target.value; paint(); });
  paint();
  return null;
}

const THUMBS_FIRST = 8;
async function renderDetail(root, params, { setCrumbs }) {
  root.innerHTML = '<div class="panel skeleton" style="height:260px"></div>';
  const run = await api(`/api/runs/${params.slug}/${params.runId}`);
  setCrumbs(['Runs', run.siteName]);
  const _outcome = { completed: ['good', 'Clean'], 'issues-found': ['warn', 'Findings to review'], failed: ['bad', 'Failed'], stopped: ['muted', 'Stopped'] }[run.outcome] || ['muted', run.outcome];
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
    ${run.error ? `<section class="panel pad" style="border-color:var(--bad);margin-bottom:24px"><strong style="color:var(--bad)">This run failed.</strong> ${esc(run.error)}</section>` : ''}

    <section aria-labelledby="checks-h">
      <h2 class="sr-only" id="checks-h">Checks, worst first</h2>
      ${engineLedger(run.engineScores, run.findings, run.slug, run.runId, { checks: run.checks, incomplete: run.incompleteChecks || {} })}
    </section>

    ${run.budget ? `<section class="run-section budget-banner ${run.budget.passed ? 'ok' : 'broken'}"><div class="section-head"><h2>Quality budgets ${run.budget.passed ? 'met' : 'broken'}</h2><a class="btn sm ghost" href="#/site/${esc(run.slug)}">Edit budgets</a></div>
      <div class="budget-grid">${run.budget.checks.map((c) => `<div class="budget ${c.passed ? 'ok' : 'bad'}"><span>${esc(c.label)}</span><b>${c.actual == null ? '—' : esc(c.actual)}${esc(c.unit || '')}</b><small>limit ${esc(c.limit)}${esc(c.unit || '')}${c.note ? ` · ${esc(c.note)}` : ''}</small></div>`).join('')}</div></section>` : ''}

    <section class="run-section" id="heat-panel" hidden><div class="section-head"><h2>Page by page</h2><span class="muted" id="heat-note"></span></div><div id="heat-shared"></div><div id="heat"></div></section>

    ${run.vitals.length ? `<section class="run-section">
      <div class="section-head"><h2>Core Web Vitals</h2><span class="muted">Lab average across ${run.vitals.length} page${run.vitals.length === 1 ? '' : 's'}</span></div>
      <div class="vitals">
        ${vital('Largest paint', avg('largestContentfulPaintMs'), (v) => (v / 1000).toFixed(2) + ' s', 2500, 4000)}
        ${vital('Layout shift', avg('cumulativeLayoutShift'), (v) => v.toFixed(3), 0.1, 0.25)}
        ${vital('Blocking time', avg('totalBlockingTimeMs'), (v) => Math.round(v) + ' ms', 200, 600)}
        ${vital('First paint', avg('firstContentfulPaintMs'), (v) => (v / 1000).toFixed(2) + ' s', 1800, 3000)}
        ${vital('Speed index', avg('speedIndexMs'), (v) => (v / 1000).toFixed(2) + ' s', 3400, 5800)}
      </div></section>` : ''}

    ${run.thumbs.length ? `<section class="run-section">
      <div class="section-head"><h2>What the browser saw</h2><span class="muted">${run.thumbs.filter((t) => t.thumb).length} screenshots</span></div>
      <div class="thumbs" id="thumbs">${run.thumbs.map((t, i) => {
        const v = { healthy: ['good', 'Healthy'], 'needs-review': ['warn', 'Review'], down: ['bad', 'Down'] }[t.verdict];
        return `<figure class="thumb-card" style="margin:0" ${i >= THUMBS_FIRST && run.thumbs.length > THUMBS_FIRST + 4 ? 'hidden' : ''}>
          <div class="img">${t.thumb ? `<a href="${esc(safeUrl(t.thumb))}" target="_blank" rel="noopener"><img loading="lazy" src="${esc(safeUrl(t.thumb))}" alt="${esc(pathOnly(t.url))} on ${esc(t.viewport)}"></a>` : ''}</div>
          <figcaption class="cap"><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><strong>${esc(pathOnly(t.url))}</strong> <span class="muted">${esc(t.viewport)}</span></span>${v ? `<span class="badge ${v[0]}">${v[1]}</span>` : ''}</figcaption>
        </figure>`;
      }).join('')}</div>${run.thumbs.length > THUMBS_FIRST + 4 ? `<button class="btn sm" type="button" id="thumbs-all" style="margin-top:16px">Show all ${run.thumbs.length}</button>` : ''}</section>` : ''}

    <section class="run-section" id="files">
      <div class="section-head"><h2>Files and sharing</h2></div>
      <p class="section-lede">Everything this run produced is saved on ${place()}.${edition.server ? '' : ' Nothing is uploaded.'}</p>
      ${folderRow(run.slug, run.runId)}
      <div class="share-grid">
        <div class="share-item">
          <strong>Evidence pack</strong>
          <p>One HTML file with the score, every issue and the screenshots. It opens in any browser, so you can send it to a client or attach it to a ticket.</p>
          <a class="btn sm primary" href="/api/runs/${esc(run.slug)}/${esc(run.runId)}/pack" download>${icon('save')}Download evidence pack</a>
        </div>
        <div class="share-item">
          <strong>Report for each check</strong>
          <p>The full detail from each check, as separate pages. Use these when a developer needs every link or error, not only the issues.</p>
          <div class="report-links">${reports.length ? reports.map(([k, url]) => `<a class="btn sm" href="${esc(safeUrl(url))}" target="_blank" rel="noopener">${esc(REPORT_NAMES[k] || k)} ${icon('external')}</a>`).join('') : '<span class="muted">This run produced no reports.</span>'}</div>
        </div>
        <div class="share-item">
          <strong>For other tools</strong>
          <p>The issue list as a file: JUnit for a CI test view, SARIF for code scanning, CSV for a spreadsheet.</p>
          <div class="report-links">${[['junit', 'JUnit'], ['sarif', 'SARIF'], ['csv', 'CSV']].map(([f, l]) => `<a class="btn sm" href="/api/runs/${esc(run.slug)}/${esc(run.runId)}/export/${f}" download>${l}</a>`).join('')}</div>
        </div>
      </div>
    </section>

    <section class="run-section evidence" id="evidence" aria-live="polite">
      <div class="section-head"><h2>Proof nothing was changed</h2><button class="btn sm" id="ev-verify">${icon('shield')}Check again</button></div>
      <div id="ev-body"><span class="muted">Checking every file against the run's seal…</span></div>
    </section>
    ${canEdit() ? `<p class="danger-row"><button class="btn sm ghost danger-text" id="delete-run">${icon('trash')}Delete this run</button></p>` : ''}`;
  const paintEvidence = async () => {
    const body = root.querySelector('#ev-body');
    if (!body) return;
    body.innerHTML = '<span class="muted">Checking every file against the run seal…</span>';
    let v;
    try { v = await api(`/api/runs/${params.slug}/${params.runId}/evidence`); } catch (e) { body.innerHTML = `<span class="muted">Could not check the evidence: ${esc(e.message)}</span>`; return; }
    const badge = { intact: ['good', 'Intact'], tampered: ['bad', 'Changed since sealing'], unsealed: ['muted', 'Not sealed'] }[v.status] || ['muted', v.status];
    const list = (title, items) => (items.length ? `<div><strong>${title}</strong> <span class="muted">(${items.length})</span><ul class="ev-list">${items.slice(0, 20).map((p) => `<li class="mono">${esc(p)}</li>`).join('')}${items.length > 20 ? `<li class="muted">and ${items.length - 20} more</li>` : ''}</ul></div>` : '');
    const check = (ok, label) => (ok == null ? '' : `<span class="badge ${ok ? 'good' : 'bad'}">${ok ? icon('check') : icon('alert')}${label}</span>`);
    body.innerHTML = v.status === 'unsealed'
      ? '<p class="muted" style="margin:0">This run finished before runs were sealed, or was stopped before sealing. New runs are sealed automatically.</p>'
      : `<div class="row wrap" style="gap:8px"><span class="badge ${badge[0]}"><span class="pip"></span>${badge[1]}</span>
          ${(() => { const off = v.changed.length + v.missing.length + v.added.length; return check(v.rootMatches && !off, off ? `${off} file${off === 1 ? '' : 's'} differ from the seal` : `All ${v.fileCount} files match`); })()}
          ${check(v.chainMatches, 'Seal consistent')}
          ${check(v.previousMatches, 'Linked to previous run')}
          ${check(v.signatureValid, 'Signature valid')}
          ${v.signed && v.signatureValid == null ? '<span class="badge muted">Signed · set QL_EVIDENCE_KEY to check</span>' : ''}</div>
        <p class="muted" style="margin:10px 0 0;font-size:12.5px">Sealed ${esc(when(v.sealedAt))}. When the run finished, QualityLens recorded a fingerprint (SHA-256) of every file and linked it to this site's previous run. If a screenshot or report is edited later, this check shows which file changed. To check from a terminal or CI: <span class="mono">qlens verify &lt;run folder&gt;</span>.</p>
        <div class="ev-lists">${list('Changed', v.changed)}${list('Missing', v.missing)}${list('Added', v.added)}</div>`;
  };
  root.querySelector('#ev-verify')?.addEventListener('click', paintEvidence);
  bindFolder(root);
  root.querySelector('#thumbs-all')?.addEventListener('click', (e) => {
    const rest = root.querySelectorAll('#thumbs [hidden]');
    rest.forEach((el) => { el.hidden = false; });
    e.currentTarget.remove();
    rest[0]?.querySelector('a')?.focus({ preventScroll: true });
  });
  root.querySelector('#delete-run')?.addEventListener('click', async () => {
    if (!await askConfirm('Delete this run?', `The results, screenshots and reports of ${run.siteName} from ${when(run.finishedAt)} are removed for good. Other runs, the baseline and your triage stay.`, 'Delete run', { danger: true })) return;
    try {
      await api(`/api/runs/${params.slug}/${params.runId}`, { method: 'DELETE' });
      toast('Run deleted.', 'good');
      location.hash = '#/runs';
    } catch (e) { toast(e.message, 'bad'); }
  });
  // Page × screen heatmap.
  api(`/api/runs/${params.slug}/${params.runId}/issues`).then((d) => {
    // Where each check lost: its most frequent problems, most severe first.
    const sevRank = { critical: 3, major: 2, minor: 1 };
    const byEngine = new Map();
    for (const f of d.findings) {
      const groups = byEngine.get(f.engine) || new Map();
      const g = groups.get(f.title) || { title: f.title, n: 0, pages: new Set(), sev: f.severity };
      g.n += 1; g.pages.add(f.page);
      if ((sevRank[f.severity] || 0) > (sevRank[g.sev] || 0)) g.sev = f.severity;
      groups.set(f.title, g);
      byEngine.set(f.engine, groups);
    }
    // Count each check in open issues, the unit the header and Issues tab use.
    const openBy = {};
    for (const i of d.issues || []) if (!i.triage || i.triage.state === 'fixing' || i.triage.state === 'ticketed') openBy[i.engine] = (openBy[i.engine] || 0) + 1;
    root.querySelectorAll('.ledger-row[data-engine]').forEach((row) => {
      const side = row.querySelector('.ledger-side');
      if (!side || row.classList.contains('off')) return;
      const n = openBy[row.dataset.engine] || 0;
      side.innerHTML = `${n ? `${n} open issue${n === 1 ? '' : 's'}` : 'Open'}${icon('arrow')}`;
    });
    for (const [engine, groups] of byEngine) {
      const el = root.querySelector(`[data-lost="${engine}"]`);
      if (!el) continue;
      const top = [...groups.values()].sort((a, b) => (sevRank[b.sev] || 0) - (sevRank[a.sev] || 0) || b.n - a.n).slice(0, 2);
      const more = groups.size - top.length;
      el.innerHTML = `<b>Where it lost</b>${top.map((g) => `${esc(g.title)} <span class="muted">(${g.sev}, ${g.pages.size} page${g.pages.size === 1 ? '' : 's'})</span>`).join('; ')}${more > 0 ? `; ${more} more` : ''}`;
    }
    const pages = (run.plan.pages || []).map((p) => p.url);
    const screens = (run.plan.viewports || []).map((v) => v.label);
    if (!pages.length || !screens.length) return;
    const norm = (u) => String(u || '').replace(/[?#].*$/, '').replace(/\/$/, '');
    // A problem in the header or footer is on every page. Listed once above
    // the grid, it stops every cell from looking equally bad, and the numbers
    // left over say which pages have problems of their own.
    const { shared, own } = splitShared(d.issues || [], pages.length);
    const ownIds = new Set(own.flatMap((i) => i.occurrences));
    root.querySelector('#heat-note').textContent = shared.length ? 'Numbers count only a page\u2019s own problems.' : 'Findings per page and screen, coloured by the worst one.';
    root.querySelector('#heat-shared').innerHTML = shared.length ? `<div class="shared"><p><strong>${shared.length} problem${shared.length === 1 ? ' is' : 's are'} on nearly every page.</strong> ${shared.length === 1 ? 'It is' : 'They are'} probably in a part the pages share, such as the header or footer: fix ${shared.length === 1 ? 'it' : 'each one'} once.</p>
      <ul>${shared.slice(0, 5).map((i) => `<li><span class="sev-dot ${esc(i.severity)}"></span><a href="#/findings/${esc(params.slug)}/${esc(params.runId)}?issue=${esc(i.fingerprint)}">${esc(i.title)}</a> <span class="muted">${i.pages.length} of ${pages.length} pages</span></li>`).join('')}</ul>
      ${shared.length > 5 ? `<a class="more" href="#/findings/${esc(params.slug)}/${esc(params.runId)}">${shared.length - 5} more in Issues</a>` : ''}</div>` : '';
    const cell = new Map();
    const rank = { critical: 3, major: 2, minor: 1 };
    for (const f of d.findings) {
      if (shared.length && !ownIds.has(f.id)) continue;
      const devs = (f.devices || []).length ? f.devices : screens;
      for (const dv of devs) {
        const k = `${norm(f.page)}|${dv}`;
        const c = cell.get(k) || { n: 0, worst: null };
        c.n += 1;
        if (!c.worst || rank[f.severity] > rank[c.worst]) c.worst = f.severity;
        cell.set(k, c);
      }
    }
    const host = root.querySelector('#heat');
    host.innerHTML = `<div class="heat" style="grid-template-columns:minmax(160px,1.4fr) repeat(${screens.length}, minmax(70px, 1fr))">
      <div></div>${screens.map((sc) => `<div class="heat-h">${esc(sc)}</div>`).join('')}
      ${pages.map((p) => `<div class="heat-p" title="${esc(p)}">${esc(pathOnly(p) || '/')}</div>${screens.map((sc) => { const c = cell.get(`${norm(p)}|${sc}`); return `<a class="heat-c ${c ? c.worst : 'clean'}" href="#/page/${esc(params.slug)}/${esc(params.runId)}?url=${encodeURIComponent(p)}" title="${esc(pathOnly(p))} on ${esc(sc)}: ${c ? `${c.n} finding${c.n === 1 ? '' : 's'}, worst ${c.worst}` : shared.length ? 'only the shared problems above' : 'clean'}">${c ? c.n : ''}</a>`; }).join('')}`).join('')}</div>`;
    root.querySelector('#heat-panel').hidden = false;
  }).catch(() => {});
  paintEvidence();
  return null;
}
