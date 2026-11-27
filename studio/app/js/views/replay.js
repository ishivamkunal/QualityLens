// Page replay: one page of one run on a single timeline — what the browser
// saw on each screen, how it loaded, what was wrong, and (with Lighthouse)
// the paint filmstrip and request waterfall.

import { api, esc, icon, safeUrl, ENGINES, pathOnly, shortSelector } from '../lib.js';

export async function render(root, params, { setCrumbs }) {
  const url = params.query.get('url') || '';
  root.innerHTML = '<div class="panel skeleton" style="height:420px"></div>';
  const [d, run] = await Promise.all([
    api(`/api/runs/${params.slug}/${params.runId}/page?url=${encodeURIComponent(url)}`),
    api(`/api/runs/${params.slug}/${params.runId}`),
  ]);
  setCrumbs(['Runs', run.siteName, pathOnly(url) || '/']);
  const maxT = Math.max(1, ...d.screens.flatMap((s) => s.timeline.map(([, v]) => v)), ...(d.lighthouse ? d.lighthouse.filmstrip.map((f) => f.timing) : [0]));
  const sev = { critical: 'bad', major: 'warn', minor: 'info' };

  root.innerHTML = `
    <div class="row wrap" style="justify-content:space-between;margin-bottom:16px">
      <div><p class="eyebrow">Page replay · run ${esc(params.runId)}</p>
        <h1 class="title" style="font-size:32px;word-break:break-all">${esc(pathOnly(url) || url)}</h1>
        <p class="lede"><a href="${esc(safeUrl(url))}" target="_blank" rel="noopener">${esc(url)} ${icon('external')}</a> · ${d.issues.length} issue${d.issues.length === 1 ? '' : 's'} on this page</p></div>
      <div class="row wrap"><a class="btn ghost" href="#/findings/${esc(params.slug)}/${esc(params.runId)}?page=${encodeURIComponent(url)}">All issues</a><a class="btn ghost" href="#/run/${esc(params.slug)}/${esc(params.runId)}">Run details</a></div>
    </div>

    <section class="replay-screens">${d.screens.map((s) => `
      <article class="panel replay-screen">
        <header class="row" style="justify-content:space-between"><strong>${esc(s.viewport)}${s.size ? ` <span class="muted">${esc(typeof s.size === 'string' ? s.size : `${s.size.width}×${s.size.height}`)}</span>` : ''}</strong>
          <span class="badge ${s.verdict === 'healthy' ? 'good' : s.verdict === 'down' ? 'bad' : 'warn'}">HTTP ${esc(String(s.status ?? '—'))} · ${esc(s.verdict || '')}</span></header>
        ${s.screenshot ? `<div class="replay-shot"><img src="${esc(safeUrl(s.screenshot))}" alt="${esc(s.viewport)} screenshot" loading="lazy"></div>` : ''}
        <div class="lane">${s.timeline.map(([label, v]) => `<div class="lane-mark" style="left:${(v / maxT) * 100}%"><i></i><span>${esc(label)}<b>${v} ms</b></span></div>`).join('')}</div>
        <dl class="facts">
          <dt>Title</dt><dd>${esc(s.facts.title || '—')}</dd>
          <dt>Main heading</dt><dd>${esc(s.facts.h1Text || '—')}${s.facts.h1Count > 1 ? ` <span class="muted">(${s.facts.h1Count} h1)</span>` : ''}</dd>
          <dt>Prepared</dt><dd>${s.settled ? 'Settled' : 'Did not fully settle'}${s.gate ? ` · gate ${esc(s.gate.name || '')} ${s.gate.skipped ? 'skipped (already cleared)' : s.gate.ok ? 'cleared' : 'failed'}` : ''}</dd>
          <dt>Page</dt><dd>${s.facts.pageHeight ? `${s.facts.pageHeight}px tall` : ''}${s.facts.horizontalOverflow ? ` · <span style="color:var(--warn)">${s.facts.horizontalOverflow}px horizontal overflow</span>` : ''}${s.facts.lang ? ` · lang=${esc(s.facts.lang)}` : ' · <span style="color:var(--warn)">no lang</span>'}</dd>
          ${s.reasons.length ? `<dt>Why</dt><dd>${esc(s.reasons.join(' '))}</dd>` : ''}
        </dl>
      </article>`).join('') || '<section class="panel pad empty"><h3>No scan evidence for this page</h3><p>Turn on Health (or any browser check) to record how each screen loaded.</p></section>'}
    </section>

    ${d.lighthouse && d.lighthouse.filmstrip.length ? `<section class="panel pad" style="margin-top:18px"><div class="panel-head"><h2>${icon('gauge')}How it painted <span class="muted" style="font-weight:500;font-size:13px">Lighthouse filmstrip</span></h2></div>
      <div class="filmstrip">${d.lighthouse.filmstrip.map((f) => `<figure><img src="${esc(f.data)}" alt="Frame at ${f.timing} ms"><figcaption>${f.timing} ms</figcaption></figure>`).join('')}</div></section>` : ''}

    ${d.lighthouse && d.lighthouse.waterfall.length ? `<section class="panel pad" style="margin-top:18px"><div class="panel-head"><h2>${icon('pulse')}Requests <span class="muted" style="font-weight:500;font-size:13px">the 25 that finished last</span></h2></div>
      <div class="waterfall">${(() => { const end = Math.max(1, ...d.lighthouse.waterfall.map((r) => r.end)); return d.lighthouse.waterfall.map((r) => `<div class="wf-row" title="${esc(r.url)}"><span class="wf-url">${esc(pathOnly(r.url) || r.url)}</span><span class="wf-track"><i class="wf-bar ${esc(r.type)}" style="left:${(r.start / end) * 100}%;width:${Math.max(0.6, ((r.end - r.start) / end) * 100)}%"></i></span><span class="wf-meta">${r.end - r.start} ms · ${r.kb} KB${r.status >= 400 ? ` · <b style="color:var(--bad)">${r.status}</b>` : ''}</span></div>`).join(''); })()}</div></section>` : ''}

    <div class="grid cols-2" style="margin-top:18px;gap:18px">
      <section class="panel pad"><div class="panel-head"><h2>${icon('list')}Issues on this page</h2></div>
        ${d.issues.length ? `<ul class="replay-issues">${d.issues.map((i) => `<li><a href="#/findings/${esc(params.slug)}/${esc(params.runId)}?issue=${esc(i.fingerprint)}"><span class="badge ${sev[i.severity]}">${esc(i.severity)}</span> <span style="color:${ENGINES[i.engine].color}">${esc(ENGINES[i.engine].name)}</span> · ${esc(i.title)}${i.pages > 1 ? ` <span class="muted">· also on ${i.pages - 1} other page${i.pages === 2 ? '' : 's'}</span>` : ''}</a></li>`).join('')}</ul>` : '<p class="muted">No issues on this page.</p>'}
        ${d.visual.length ? `<h4 style="margin:14px 0 6px">Visual changes</h4><ul class="replay-issues">${d.visual.flatMap((v) => v.causes.filter((c) => c.kind !== 'shifted').map((c) => `<li><span class="sel">${esc(shortSelector(c.selector))}</span> ${esc(c.summary)} <span class="muted">(${esc(v.viewport || '')})</span></li>`)).join('') || '<li class="muted">Changed, no element-level detail recorded.</li>'}</ul>` : ''}
      </section>
      <section class="panel pad"><div class="panel-head"><h2>${icon('terminal')}Browser console</h2><div class="grow"></div><span class="muted">${d.links.total} links · ${Object.entries(d.links.byCategory).map(([k, v]) => `${v} ${k}`).join(' · ')}</span></div>
        ${d.console.length ? `<ul class="console-list">${d.console.slice(0, 60).map((e) => `<li><span class="badge ${e.type === 'console.error' ? 'warn' : 'bad'} xs">${esc(e.type)}</span> <span class="muted">${esc(e.viewport || '')}</span><div class="mono">${esc(String(e.message).slice(0, 400))}</div></li>`).join('')}</ul>` : '<p class="muted">No browser errors were recorded on this page.</p>'}
      </section>
    </div>`;
  return null;
}
