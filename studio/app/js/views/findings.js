// Findings explorer: every problem from every engine, filterable, with evidence.

import { api, esc, icon, safeUrl, ENGINES, ENGINE_ORDER, pathOnly, when, toast } from '../lib.js';

const SEVERITIES = [['critical', 'Critical'], ['major', 'Major'], ['minor', 'Minor']];

export async function render(root, params, { setCrumbs }) {
  if (!params.slug) {
    root.innerHTML = `<section class="panel pad empty"><div class="orb"></div><h3>No findings yet</h3><p>Run a scan to see every problem in one place.</p><a class="btn primary" href="#/launch">${icon('rocket')}Launch a scan</a></section>`;
    setCrumbs(['Findings']);
    return null;
  }
  root.innerHTML = '<div class="panel skeleton" style="height:420px"></div>';
  const [data, detail, runs] = await Promise.all([
    api(`/api/runs/${params.slug}/${params.runId}/findings`),
    api(`/api/runs/${params.slug}/${params.runId}`),
    api('/api/runs').catch(() => []),
  ]);
  setCrumbs(['Findings', detail.siteName]);
  const all = data.findings;
  const filter = {
    severity: new Set(),
    engine: new Set(params.query && params.query.get('engine') ? [params.query.get('engine')] : []),
    device: '',
    page: '',
    text: '',
  };
  let selected = null;
  // Screenshots approved as the new baseline during this visit.
  const approved = [];
  const approvableCount = all.filter((x) => x.approveFile).length;
  // n / p step through the changed regions of the open visual finding.
  let detailKeys = null;
  const pages = [...new Set(all.map((f) => f.page).filter(Boolean))];
  const devices = [...new Set(all.flatMap((f) => f.devices || []))];
  const siteRuns = runs.filter((r) => r.slug === params.slug).slice(0, 12);

  root.innerHTML = `
    <div class="row wrap" style="justify-content:space-between;margin-bottom:20px">
      <div><p class="eyebrow">Findings · ${esc(when(detail.finishedAt))}</p>
        <h1 class="title" style="font-size:34px">${data.counts.total ? `<span class="grad-text">${data.counts.total}</span> thing${data.counts.total === 1 ? '' : 's'} to look at` : 'Nothing to fix'}</h1>
        <p class="lede">${esc(detail.siteName)} · ${data.counts.critical} critical · ${data.counts.major} major · ${data.counts.minor} minor</p></div>
      <div class="row wrap">
        ${siteRuns.length > 1 ? `<select class="input" id="run-select" aria-label="Choose a run" style="width:220px">${siteRuns.map((r) => `<option value="${esc(r.runId)}" ${r.runId === params.runId ? 'selected' : ''}>${esc(when(r.finishedAt))} · ${r.score ?? '—'}</option>`).join('')}</select>` : ''}
        <a class="btn" href="#/map/${esc(params.slug)}/${esc(params.runId)}">${icon('graph')}Site map</a>
        <a class="btn ghost" href="#/run/${esc(params.slug)}/${esc(params.runId)}">Run details</a>
      </div>
    </div>
    <div class="findings-layout">
      <aside class="panel filters" aria-label="Filters">
        <div class="filter-group"><h4>Severity</h4>${SEVERITIES.map(([k, l]) => `<button class="filter-option" data-sev="${k}" aria-pressed="false"><span class="sev-dot ${k}"></span>${l}<span class="c">${data.counts[k]}</span></button>`).join('')}</div>
        <div class="filter-group"><h4>Engine</h4>${ENGINE_ORDER.filter((k) => data.counts.byEngine[k]).map((k) => `<button class="filter-option" data-engine="${k}" aria-pressed="${filter.engine.has(k)}"><span style="color:${ENGINES[k].color};display:inline-flex">${icon(ENGINES[k].icon)}</span>${esc(ENGINES[k].name)}<span class="c">${data.counts.byEngine[k]}</span></button>`).join('') || '<p class="muted" style="margin:0;font-size:12.5px">No engine reported a problem.</p>'}</div>
        ${devices.length > 1 ? `<div class="filter-group"><h4>Screen</h4><select class="input" id="f-device"><option value="">All screens</option>${devices.map((d) => `<option>${esc(d)}</option>`).join('')}</select></div>` : ''}
        ${pages.length > 1 ? `<div class="filter-group"><h4>Page</h4><select class="input" id="f-page"><option value="">All pages</option>${pages.map((p) => `<option value="${esc(p)}">${esc(pathOnly(p))}</option>`).join('')}</select></div>` : ''}
        <button class="btn sm ghost" id="f-clear">Clear filters</button>
      </aside>
      <section class="stack" style="gap:12px;min-width:0">
        <div class="searchbox">${icon('search')}<input class="input" id="f-text" type="search" placeholder="Search findings — try “404”, a selector or an address" aria-label="Search findings"></div>
        <p class="muted" id="f-count" style="margin:0;font-size:12.5px" aria-live="polite"></p>
        <div class="finding-list" id="list" role="listbox" aria-label="Findings"></div>
      </section>
      <aside class="panel detail" id="detail" aria-live="polite"></aside>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const matches = (f) => (!filter.severity.size || filter.severity.has(f.severity))
    && (!filter.engine.size || filter.engine.has(f.engine))
    && (!filter.device || (f.devices || []).includes(filter.device))
    && (!filter.page || f.page === filter.page)
    && (!filter.text || `${f.title} ${f.detail} ${f.where || ''} ${f.page} ${f.target || ''}`.toLowerCase().includes(filter.text));

  const paintList = () => {
    const shown = all.filter(matches);
    $('#f-count').textContent = shown.length === all.length ? `${all.length} finding${all.length === 1 ? '' : 's'}` : `${shown.length} of ${all.length} findings`;
    if (!shown.length) {
      $('#list').innerHTML = `<div class="panel empty"><div class="orb" style="width:48px;height:48px"></div><h3>${all.length ? 'No findings match' : 'All clear'}</h3><p>${all.length ? 'Loosen the filters to see more.' : 'None of the checks in this run found a problem.'}</p></div>`;
      paintDetail(null);
      return;
    }
    $('#list').innerHTML = shown.slice(0, 600).map((f) => `
      <button class="finding" role="option" data-id="${esc(f.id)}" aria-current="${selected && selected.id === f.id}">
        <span class="bar ${f.severity}"></span>
        ${f.screenshot ? `<img class="shot" loading="lazy" src="${esc(safeUrl(f.screenshot))}" alt="">` : `<span class="shot" style="display:grid;place-items:center;color:${ENGINES[f.engine].color}">${icon(ENGINES[f.engine].icon, 'style="width:20px;height:20px"')}</span>`}
        <span style="min-width:0">
          <span class="t">${esc(f.title)}</span>
          <span class="d" style="display:block">${esc(f.detail)}</span>
          <span class="meta"><span style="color:${ENGINES[f.engine].color}">${esc(ENGINES[f.engine].name)}</span>·<span>${esc(pathOnly(f.page))}</span>${(f.devices || []).length ? `·<span>${esc(f.devices.join(', '))}</span>` : ''}</span>
        </span>
      </button>`).join('') + (shown.length > 600 ? `<p class="muted">Showing the first 600 — narrow the filters to see the rest.</p>` : '');
    if (!selected || !shown.includes(selected)) select(shown[0], false);
  };

  const paintDetail = (f) => {
    const host = $('#detail');
    if (!f) { host.innerHTML = '<div class="body empty">Select a finding to see its evidence.</div>'; return; }
    const visual = f.engine === 'visual' && f.referenceImage && f.screenshot;
    const regions = visual ? (f.regions || []) : [];
    const media = visual
      ? `<div class="compare-scroll" id="compare-scroll"><div class="compare full" id="compare">
          <img class="before" src="${esc(safeUrl(f.referenceImage))}" alt="Baseline">
          <img class="after" src="${esc(safeUrl(f.screenshot))}" alt="Current">
          <div class="handle"></div>
          <input type="range" min="0" max="100" value="50" aria-label="Slide between baseline and current screenshot">
          <div class="region-layer" aria-hidden="true">${regions.map((r, i) => `<div class="region" data-region="${i}"><span>${i + 1}</span></div>`).join('')}</div>
        </div></div>
        ${regions.length ? `<div class="region-bar"><span class="muted" id="region-label" aria-live="polite">${regions.length} changed region${regions.length === 1 ? '' : 's'} · press n for the next one</span>
          <button class="btn sm" id="region-prev" aria-label="Previous change">‹ Prev</button><button class="btn sm primary" id="region-next" aria-label="Next change">Next change ›</button></div>` : ''}`
      : f.screenshot ? `<div class="shot-lg"><img src="${esc(safeUrl(f.screenshot))}" alt="Screenshot of ${esc(pathOnly(f.page))}"></div>` : '';
    const target = safeUrl(f.target);
    const page = safeUrl(f.page);
    host.innerHTML = `${media}
      <div class="body">
        <div class="row wrap"><span class="badge ${f.severity === 'critical' ? 'bad' : f.severity === 'major' ? 'warn' : 'info'}"><span class="pip"></span>${esc(f.severity)}</span><span class="badge muted" style="color:${ENGINES[f.engine].color}">${esc(ENGINES[f.engine].name)}</span></div>
        <h3>${esc(f.title)}</h3>
        <p style="margin:0;color:var(--muted);word-break:break-word">${esc(f.detail)}</p>
        <dl>
          <dt>Page</dt><dd>${page ? `<a href="${esc(page)}" target="_blank" rel="noopener">${esc(f.page)}</a>` : esc(f.page || '—')}</dd>
          ${(f.devices || []).length ? `<dt>Screens</dt><dd>${esc(f.devices.join(', '))}</dd>` : ''}
          ${f.where ? `<dt>Where</dt><dd class="mono">${esc(f.where)}</dd>` : ''}
          ${target ? `<dt>Target</dt><dd><a href="${esc(target)}" target="_blank" rel="noopener">${esc(f.target)}</a></dd>` : ''}
        </dl>
        ${visual && f.diffImage ? `<a class="btn sm" href="${esc(safeUrl(f.diffImage))}" target="_blank" rel="noopener">Open difference image ${icon('external')}</a>` : ''}
        ${f.approveFile ? `<div class="approve-box"><div><strong>Intended change?</strong><br><span class="muted">Make this screenshot the new baseline. The current baseline is kept as a version you can restore.</span></div>
          <div class="row wrap"><button class="btn sm primary" id="approve-one">${icon('check')}Approve as new baseline</button>${approvableCount > 1 ? `<button class="btn sm" id="approve-all">Approve all ${approvableCount} visual changes</button>` : ''}</div></div>` : ''}
        <div class="row wrap">
          ${f.report ? `<a class="btn sm" href="${esc(safeUrl(f.report))}" target="_blank" rel="noopener">Full ${esc(ENGINES[f.engine].name)} report ${icon('external')}</a>` : ''}
          ${f.where ? `<button class="btn sm ghost" id="copy-where">Copy location</button>` : ''}
        </div>
      </div>`;
    detailKeys = null;
    const compare = host.querySelector('#compare');
    if (compare) {
      compare.querySelector('input').addEventListener('input', (e) => compare.style.setProperty('--pos', `${e.target.value}%`));
      const list = f.regions || [];
      // Place region boxes once the screenshot's real size is known.
      const img = compare.querySelector('img.after');
      const place = () => {
        const w = img.naturalWidth || 1;
        const h = img.naturalHeight || 1;
        list.forEach((r, i) => {
          const box = compare.querySelector(`[data-region="${i}"]`);
          if (!box) return;
          Object.assign(box.style, {
            left: `${(r.x / w) * 100}%`, top: `${(r.y / h) * 100}%`,
            width: `${Math.max(0.6, (r.width / w) * 100)}%`, height: `${Math.max(0.4, (r.height / h) * 100)}%`,
          });
          box.title = `${r.changedPixels} changed pixels${r.antialiasedPixels ? `, ${r.antialiasedPixels} anti-aliased` : ''}${typeof r.worstSsim === 'number' ? ` · lowest local SSIM ${r.worstSsim.toFixed(3)}` : ''}`;
        });
      };
      if (img.complete && img.naturalWidth) place(); else img.addEventListener('load', place, { once: true });
      let current = -1;
      const go = (step) => {
        if (!list.length) return;
        current = (current + step + list.length) % list.length;
        compare.querySelectorAll('.region').forEach((b, i) => b.classList.toggle('active', i === current));
        const box = compare.querySelector(`[data-region="${current}"]`);
        const scroller = host.querySelector('#compare-scroll');
        if (box && scroller) scroller.scrollTo({ top: Math.max(0, box.offsetTop - scroller.clientHeight / 3), behavior: 'smooth' });
        const r = list[current];
        host.querySelector('#region-label').textContent = `Change ${current + 1} of ${list.length} · ${Number(r.changedPixels || 0).toLocaleString()} px${r.antialiasedPixels ? ` (${r.antialiasedPixels} anti-aliased)` : ''}`;
      };
      host.querySelector('#region-next')?.addEventListener('click', () => go(1));
      host.querySelector('#region-prev')?.addEventListener('click', () => go(-1));
      if (list.length) detailKeys = (e) => go(e.key === 'p' ? -1 : 1);
    }
    host.querySelector('#copy-where')?.addEventListener('click', () => navigator.clipboard?.writeText(f.where));
    const doneHtml = `<div><strong style="color:var(--good)">${icon('check')} Approved as the new baseline</strong><br><span class="muted">The next run compares against it.</span></div>`;
    const approve = async (files) => {
      const buttons = host.querySelectorAll('.approve-box button');
      buttons.forEach((b) => { b.disabled = true; });
      try {
        const r = await api(`/api/runs/${params.slug}/${params.runId}/approve`, { method: 'POST', body: { files } });
        approved.push(...r.files);
        toast(`Baseline updated: ${r.approved} screenshot${r.approved === 1 ? '' : 's'}${r.version ? ` · the previous baseline is kept as version ${r.version}` : ''}.`, 'good');
        host.querySelector('.approve-box').innerHTML = doneHtml;
      } catch (e) {
        toast(e.message, 'bad');
        buttons.forEach((b) => { b.disabled = false; });
      }
    };
    if (f.approveFile && approved.includes(f.approveFile)) host.querySelector('.approve-box').innerHTML = doneHtml;
    host.querySelector('#approve-one')?.addEventListener('click', () => approve([f.approveFile]));
    host.querySelector('#approve-all')?.addEventListener('click', () => approve(all.filter((x) => x.approveFile).map((x) => x.approveFile)));
  };

  const select = (f, focus = true) => {
    selected = f || null;
    root.querySelectorAll('.finding').forEach((el) => el.setAttribute('aria-current', String(!!f && el.dataset.id === f.id)));
    paintDetail(selected);
    if (f && focus) root.querySelector(`.finding[data-id="${CSS.escape(f.id)}"]`)?.focus();
  };

  $('#list').addEventListener('click', (e) => {
    const btn = e.target.closest('.finding');
    if (btn) select(all.find((f) => f.id === btn.dataset.id), false);
  });
  root.querySelectorAll('[data-sev]').forEach((b) => b.addEventListener('click', () => {
    filter.severity.has(b.dataset.sev) ? filter.severity.delete(b.dataset.sev) : filter.severity.add(b.dataset.sev);
    b.setAttribute('aria-pressed', String(filter.severity.has(b.dataset.sev)));
    paintList();
  }));
  root.querySelectorAll('[data-engine]').forEach((b) => b.addEventListener('click', () => {
    filter.engine.has(b.dataset.engine) ? filter.engine.delete(b.dataset.engine) : filter.engine.add(b.dataset.engine);
    b.setAttribute('aria-pressed', String(filter.engine.has(b.dataset.engine)));
    paintList();
  }));
  $('#f-text').addEventListener('input', (e) => { filter.text = e.target.value.trim().toLowerCase(); paintList(); });
  $('#f-device')?.addEventListener('change', (e) => { filter.device = e.target.value; paintList(); });
  $('#f-page')?.addEventListener('change', (e) => { filter.page = e.target.value; paintList(); });
  $('#run-select')?.addEventListener('change', (e) => { location.hash = `#/findings/${params.slug}/${e.target.value}`; });
  $('#f-clear').addEventListener('click', () => {
    filter.severity.clear(); filter.engine.clear(); filter.device = ''; filter.page = ''; filter.text = '';
    root.querySelectorAll('[aria-pressed]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    $('#f-text').value = '';
    if ($('#f-device')) $('#f-device').value = '';
    if ($('#f-page')) $('#f-page').value = '';
    paintList();
  });

  // j / k (or arrows inside the list) move through findings; n / p through changes.
  const onKey = (e) => {
    const el = document.activeElement;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(el?.tagName) && el.type !== 'range') return;
    if ((e.key === 'n' || e.key === 'p') && detailKeys) { e.preventDefault(); detailKeys(e); return; }
    if (el?.type === 'range') return;
    const keys = { j: 1, k: -1, ArrowDown: 1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    const shown = all.filter(matches);
    if (!shown.length) return;
    e.preventDefault();
    const i = Math.max(0, shown.indexOf(selected));
    select(shown[Math.min(shown.length - 1, Math.max(0, i + keys[e.key]))]);
  };
  document.addEventListener('keydown', onKey);

  paintList();
  return () => document.removeEventListener('keydown', onKey);
}
