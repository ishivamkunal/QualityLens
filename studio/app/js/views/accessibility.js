// Accessibility: WCAG 2.2 failures from the latest scan that ran the check,
// grouped by rule, plus the manual checks automation cannot do.

import { api, esc, icon, safeUrl, when, pathOnly } from '../lib.js';

const IMPACT = { critical: 'bad', serious: 'bad', moderate: 'warn', minor: 'info' };
const MANUAL = [
  'Reach every link, button and form field with Tab and Shift + Tab.',
  'A visible focus outline follows the keyboard, in a logical order.',
  'Menus, dialogs and carousels work with the keyboard alone.',
  'A screen reader announces headings, landmarks and control names sensibly.',
  'Content still works at 200% zoom and on a narrow screen.',
  'Colour and motion are never the only way information is shown.',
];

export async function render(root, params, { setCrumbs }) {
  setCrumbs(['Accessibility']);
  root.innerHTML = '<div class="panel skeleton" style="height:360px"></div>';
  const runs = (await api('/api/runs')).filter((r) => r.checks && r.checks.a11y);
  const run = params.slug ? runs.find((r) => r.slug === params.slug && r.runId === params.runId) || null : runs[0];
  if (!run) {
    root.innerHTML = `${header('')}
      <section class="panel pad empty"><div class="orb"></div><h3>No accessibility scan yet</h3>
      <p style="max-width:56ch;margin:0 auto 20px">Turn on <strong>Accessibility</strong> in New scan. Every page and screen is checked against WCAG 2.2 A and AA with axe-core, and each failure is linked to its success criterion.</p>
      <a class="btn primary" href="#/launch?check=a11y">${icon('rocket')}Start an accessibility scan</a></section>`;
    return null;
  }
  setCrumbs(['Accessibility', run.siteName]);
  const data = await fetch(`/backstop_data/projects/${encodeURIComponent(run.slug)}/runs/${encodeURIComponent(run.runId)}/a11y-results.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!data) {
    root.innerHTML = `${header('')}<section class="panel pad empty"><h3>This run has no accessibility results</h3><p>The check may have been stopped before it finished.</p></section>`;
    return null;
  }
  const s = data.summary;
  const filter = { impact: '', text: '' };
  const manualKey = `qualitylens.a11y.manual.${run.slug}`;
  let manual = {};
  try { manual = JSON.parse(localStorage.getItem(manualKey) || '{}'); } catch (_) { /* private mode */ }

  const overlays = await api(`/api/runs/${run.slug}/${run.runId}/overlays`).catch(() => []);
  root.innerHTML = `${header(`${esc(run.siteName)} · ${esc(when(run.finishedAt))}`, runs, run)}
    <section class="engines" style="margin-bottom:22px">
      ${[['critical', 'Critical'], ['serious', 'Serious'], ['moderate', 'Moderate'], ['minor', 'Minor']].map(([k, l]) => `
        <button class="engine" data-impact="${k}" aria-pressed="false"><div class="name">${l}</div><div class="val" style="color:var(--${IMPACT[k] === 'info' ? 'info' : IMPACT[k]})">${s[k] || 0}<small>rule${s[k] === 1 ? '' : 's'}</small></div></button>`).join('')}
      <div class="engine" style="cursor:default"><div class="name">WCAG criteria affected</div><div class="val">${s.criteria.length}</div><div class="muted mono" style="font-size:11.5px">${esc(s.criteria.slice(0, 8).join('  '))}</div></div>
    </section>
    <div class="grid" style="grid-template-columns:minmax(0,1fr) 340px;align-items:start" id="a11y-grid">
      <section class="stack" style="gap:12px;min-width:0">
        <div class="searchbox">${icon('search')}<input class="input" id="a-text" type="search" placeholder="Search rules, criteria (e.g. 1.4.3) or selectors" aria-label="Search accessibility issues"></div>
        <div id="a-list" class="stack" style="gap:10px"></div>
      </section>
      <aside class="stack">
        <section class="panel pad">
          <div class="panel-head"><h2>Checks a person must do</h2></div>
          <p class="muted" style="margin:0 0 12px;font-size:12.5px">Automated tools catch about a third of WCAG problems. Tick these off as you test; they are remembered in this browser for this website.</p>
          <div class="stack" style="gap:10px">${MANUAL.map((t, i) => `<label class="row" style="align-items:flex-start;gap:10px"><span class="switch"><input type="checkbox" data-manual="${i}" ${manual[i] ? 'checked' : ''}><i></i></span><span style="font-size:13px">${esc(t)}</span></label>`).join('')}</div>
        </section>
        <section class="panel pad">
          <div class="panel-head"><h2>Share</h2></div>
          <a class="btn" style="width:100%" href="${esc(safeUrl(run.reports && run.reports.a11y) || '#')}" target="_blank" rel="noopener">${icon('external')}Open the WCAG report</a>
          <p class="muted" style="font-size:12px;margin:10px 0 0">${s.needsReview} more rule${s.needsReview === 1 ? '' : 's'} need a person to decide (listed in the report).</p>
        </section>
      </aside>
    </div>`;

  const paint = () => {
    const shown = data.violations.filter((r) => (!filter.impact || r.impact === filter.impact)
      && (!filter.text || `${r.help} ${r.id} ${r.wcag.criteria.join(' ')} ${r.pages.map((p) => p.nodes.map((n) => n.target).join(' ')).join(' ')}`.toLowerCase().includes(filter.text)));
    root.querySelector('#a-list').innerHTML = shown.length ? shown.map((r) => `
      <details class="panel" style="padding:0">
        <summary style="list-style:none;cursor:pointer;padding:16px 18px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
          <span class="badge ${IMPACT[r.impact] || 'muted'}"><span class="pip"></span>${esc(r.impact)}</span>
          <strong style="flex:1;min-width:200px">${esc(r.help)}</strong>
          ${r.wcag.criteria.map((c) => `<span class="badge info">WCAG ${esc(c)}</span>`).join('')}${r.wcag.level ? `<span class="badge muted">Level ${esc(r.wcag.level)}</span>` : r.bestPractice ? '<span class="badge muted">Best practice</span>' : ''}
          <span class="muted mono" style="font-size:12px">${r.nodeCount} el · ${r.pages.length} pg</span>
        </summary>
        <div style="padding:0 18px 16px">
          <p class="muted" style="margin:0 0 10px">${esc(r.description)} ${safeUrl(r.helpUrl) ? `<a href="${esc(r.helpUrl)}" target="_blank" rel="noopener">How to fix ${icon('external', 'style="width:12px;height:12px"')}</a>` : ''}</p>
          ${r.pages.map((p) => `<div style="border-top:1px solid var(--line);padding:10px 0">
            <div class="row wrap"><strong>${esc(pathOnly(p.pageUrl))}</strong><span class="muted" style="font-size:12px">${esc(p.devices.join(', '))} · ${p.nodeCount} element${p.nodeCount === 1 ? '' : 's'}</span></div>
            ${p.nodes.slice(0, 6).map((n) => `<div style="margin-top:8px"><code class="mono" style="color:var(--cyan)">${esc(n.target)}</code><div class="muted" style="font-size:12px;white-space:pre-line">${esc(n.summary)}</div></div>`).join('')}
          </div>`).join('')}
        </div>
      </details>`).join('') : `<div class="panel empty"><div class="orb" style="width:48px;height:48px"></div><h3>${data.violations.length ? 'Nothing matches' : 'No automated WCAG failures'}</h3><p>${data.violations.length ? 'Clear the filter to see every rule.' : 'Now do the manual checks on the right.'}</p></div>`;
  };
  root.querySelectorAll('[data-impact]').forEach((b) => b.addEventListener('click', () => {
    filter.impact = filter.impact === b.dataset.impact ? '' : b.dataset.impact;
    root.querySelectorAll('[data-impact]').forEach((x) => { x.setAttribute('aria-pressed', String(x.dataset.impact === filter.impact)); x.style.borderColor = x.dataset.impact === filter.impact ? 'rgba(69,240,255,.6)' : ''; });
    paint();
  }));
  root.querySelector('#a-text').addEventListener('input', (e) => { filter.text = e.target.value.trim().toLowerCase(); paint(); });
  root.querySelectorAll('[data-manual]').forEach((b) => b.addEventListener('change', () => {
    manual[b.dataset.manual] = b.checked;
    try { localStorage.setItem(manualKey, JSON.stringify(manual)); } catch (_) { /* ignore */ }
  }));
  root.querySelector('#a-run')?.addEventListener('change', (e) => { const [slug, runId] = e.target.value.split('/'); location.hash = `#/accessibility/${slug}/${runId}`; });
  paint();
  // Overlay: failing elements and the keyboard focus order on the page itself.
  if (overlays.length) {
    const panel = document.createElement('section');
    panel.className = 'panel pad';
    panel.style.marginTop = '18px';
    panel.innerHTML = `<div class="panel-head"><h2>${icon('eye')}See it on the page</h2><div class="grow"></div>
        <select class="input" id="ov-page" style="width:auto;min-width:240px">${overlays.map((o, i) => `<option value="${i}">${esc(pathOnly(o.pageUrl) || '/')} · ${esc(o.viewport)} · ${o.violations} rule${o.violations === 1 ? '' : 's'}</option>`).join('')}</select>
        <label class="row" style="gap:6px;font-size:13px"><span class="switch"><input type="checkbox" id="ov-fail" checked><i></i></span>Failures</label>
        <label class="row" style="gap:6px;font-size:13px"><span class="switch"><input type="checkbox" id="ov-focus"><i></i></span>Focus order</label></div>
      <div class="ov-stage" id="ov-stage"></div>
      <p class="muted" style="font-size:12.5px;margin:10px 0 0">Outlines show where each failing element is (red critical or serious, amber moderate, blue minor). Focus order numbers every element the Tab key reaches, in order: jumps across the page usually mean a confusing keyboard path.</p>`;
    root.append(panel);
    const paint = () => {
      const o = overlays[Number(panel.querySelector('#ov-page').value)];
      const ov = o.overlay;
      const showFail = panel.querySelector('#ov-fail').checked;
      const showFocus = panel.querySelector('#ov-focus').checked;
      const W = ov.width || 1280;
      const H = ov.height || 2000;
      const pct = (v, total) => `${(v / total) * 100}%`;
      const colors = { critical: '#ff5572', serious: '#ff5572', moderate: '#ffc547', minor: '#5aa9ff' };
      const focus = ov.focus || [];
      const path = focus.map((f) => `${((f.x + f.w / 2) / W) * 1000},${((f.y + f.h / 2) / H) * (1000 * H / W)}`).join(' ');
      panel.querySelector('#ov-stage').innerHTML = `<div class="ov-page" style="aspect-ratio:${W} / ${H}">
          ${ov.shot ? `<img src="${esc(safeUrl(ov.shot))}" alt="Full page of ${esc(o.pageUrl)}">` : '<div class="ov-noshot">No full-page picture for this run</div>'}
          ${showFail ? (ov.nodes || []).map((n) => `<div class="ov-box" style="left:${pct(n.x, W)};top:${pct(n.y, H)};width:${pct(Math.max(n.w, 6), W)};height:${pct(Math.max(n.h, 6), H)};--c:${colors[n.impact] || '#ffc547'}" title="${esc(n.help)} — ${esc(n.target)}"><span>${esc(n.rule)}</span></div>`).join('') : ''}
          ${showFocus && focus.length ? `<svg class="ov-focus" viewBox="0 0 1000 ${(1000 * H / W).toFixed(0)}" preserveAspectRatio="none"><polyline points="${path}"/></svg>${focus.map((f) => `<div class="ov-dot" style="left:${pct(f.x + f.w / 2, W)};top:${pct(f.y + f.h / 2, H)}" title="${f.n}. ${esc(f.label)}">${f.n}</div>`).join('')}` : ''}
        </div>`;
    };
    panel.querySelectorAll('select, input').forEach((el) => el.addEventListener('change', paint));
    paint();
  }
  return null;
}

function header(sub, runs = [], run = null) {
  return `<div class="row wrap" style="justify-content:space-between;margin-bottom:20px">
    <div><p class="eyebrow">Accessibility · WCAG 2.2 A/AA</p><h1 class="title" style="font-size:34px">Can everyone use it?</h1>${sub ? `<p class="lede">${sub}</p>` : ''}</div>
    <div class="row wrap">
      ${runs.length > 1 ? `<select class="input" id="a-run" aria-label="Choose a scan" style="width:260px">${runs.slice(0, 20).map((r) => `<option value="${esc(r.slug)}/${esc(r.runId)}" ${run && r.runId === run.runId && r.slug === run.slug ? 'selected' : ''}>${esc(r.siteName)} · ${esc(when(r.finishedAt))}</option>`).join('')}</select>` : ''}
      <a class="btn primary" href="#/launch?check=a11y">${icon('rocket')}New accessibility scan</a>
    </div></div>`;
}
