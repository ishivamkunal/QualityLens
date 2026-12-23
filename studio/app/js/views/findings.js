// Issues explorer: findings grouped into issues, with history (new, regressed,
// still open, fixed), triage that follows an issue across runs, and the
// evidence of each occurrence.

import { api, esc, icon, safeUrl, ENGINES, ENGINE_ORDER, pathOnly, when, toast, ticketMarkdown, ticketUrl, shortSelector, reducedMotion, askConfirm } from '../lib.js';
import { adviceFor } from '../advice.js';
import { exit, flip, tint } from '../motion.js';

const SEVERITIES = [['critical', 'Critical'], ['major', 'Major'], ['minor', 'Minor']];
const STATUS = { new: ['info', 'New'], regressed: ['bad', 'Regressed'], ongoing: ['muted', 'Still open'] };
const TRIAGE = { ignored: ['Ignored', 'muted'], accepted: ['Accepted risk', 'muted'], ticketed: ['Ticketed', 'info'], fixing: ['Being fixed', 'warn'] };
/** "WCAG 2.0 A · 1.1.1" from axe's { versions, level, criteria }; '' when it maps to no criterion. */
function wcagLabel(w) {
  if (!w || typeof w !== 'object' || !(w.criteria || []).length) return '';
  return `WCAG ${(w.versions || []).slice(-1)[0] || ''} ${w.level || ''} · ${w.criteria.join(', ')}`.replace(/\s+/g, ' ');
}
const MODES = [['slider', 'Slider'], ['onion', 'Onion skin'], ['blink', 'Blink'], ['side', 'Side by side'], ['diff', 'Difference']];

export async function render(root, params, { setCrumbs }) {
  if (!params.slug) {
    root.innerHTML = `<section class="panel pad empty"><h2>No runs yet</h2><p>Run a scan to see every problem in one place.</p><a class="btn primary" href="#/launch">${icon('rocket')}Launch a scan</a></section>`;
    setCrumbs(['Findings']);
    return null;
  }
  root.innerHTML = '<div class="panel skeleton" style="height:420px"></div>';
  const [data, detail, runs] = await Promise.all([
    api(`/api/runs/${params.slug}/${params.runId}/issues`),
    api(`/api/runs/${params.slug}/${params.runId}`),
    api('/api/runs').catch(() => []),
  ]);
  setCrumbs(['Runs', detail.siteName, 'Issues']);
  const byId = new Map(data.findings.map((f) => [f.id, f]));
  const issues = data.issues;
  const q = params.query;
  const filter = {
    severity: new Set(),
    engine: new Set(q && q.get('engine') ? [q.get('engine')] : []),
    status: new Set(q && q.get('status') ? [q.get('status')] : []),
    device: '', page: (q && q.get('page')) || '', text: '',
    triaged: false,
  };
  let selected = null;     // issue
  let occurrence = 0;      // index into selected.occurrences
  let mode = localStorage.getItem('ql.compareMode') || 'slider';
  let detailKeys = null;   // n / p within visual regions
  let blinkTimer = null;
  const approved = [];
  const visualIssues = issues.filter((i) => i.engine === 'visual');
  const approvableCount = data.findings.filter((x) => x.approveFile).length;
  const pages = [...new Set(data.findings.map((f) => f.page).filter(Boolean))];
  const devices = [...new Set(data.findings.flatMap((f) => f.devices || []))];
  const siteRuns = runs.filter((r) => r.slug === params.slug).slice(0, 12);
  const engineCount = (k) => issues.filter((i) => i.engine === k).length;
  const sevCount = (k) => issues.filter((i) => i.severity === k).length;
  const c = data.counts;

  const headline = c.issues
    ? `${c.active} open issue${c.active === 1 ? '' : 's'}`
    : 'Nothing to fix';
  const since = data.previousRunId
    ? `<div class="since">${[['new', c.new, 'new'], ['regressed', c.regressed, 'regressed'], ['fixed', c.fixed, 'fixed'], ['ongoing', c.ongoing, 'still open']].map(([k, n, l]) => `<button class="since-chip ${k}" data-status-jump="${k}" ${n ? '' : 'disabled'}><b>${n}</b> ${l}</button>`).join('')}<span class="muted">since the run of ${esc(runLabel(data.previousRunId))}${c.notChecked ? ` · ${c.notChecked} other${c.notChecked === 1 ? ' is' : 's are'} on pages this run did not check` : ''}</span></div>`
    : '<div class="since"><span class="muted">First run of this site: every issue is new. The next run shows what changed.</span></div>';

  root.innerHTML = `
    <div class="view-head">
      <h2>${headline}</h2>
      <span class="muted">${c.findings} finding${c.findings === 1 ? '' : 's'} grouped into ${c.issues} issue${c.issues === 1 ? '' : 's'}${c.triaged ? ` · ${c.triaged} triaged` : ''}</span>
    </div>
    ${since}
    <div class="findings-layout">
      <aside class="panel filters" aria-label="Filters">
        ${data.previousRunId ? `<div class="filter-group"><h2 class="filter-h">Since last run</h2>${[['regressed', 'Regressed'], ['new', 'New'], ['ongoing', 'Still open']].map(([k, l]) => `<button class="filter-option" data-status="${k}" aria-pressed="${filter.status.has(k)}"><span class="status-dot ${k}"></span>${l}<span class="c">${c[k]}</span></button>`).join('')}</div>` : ''}
        <div class="filter-group"><h2 class="filter-h">Severity</h2>${SEVERITIES.map(([k, l]) => `<button class="filter-option" data-sev="${k}" aria-pressed="false"><span class="sev-dot ${k}"></span>${l}<span class="c">${sevCount(k)}</span></button>`).join('')}</div>
        <div class="filter-group"><h2 class="filter-h">Engine</h2>${ENGINE_ORDER.filter((k) => engineCount(k)).map((k) => `<button class="filter-option" data-engine="${k}" aria-pressed="${filter.engine.has(k)}"><span style="display:inline-flex">${icon(ENGINES[k].icon)}</span>${esc(ENGINES[k].name)}<span class="c">${engineCount(k)}</span></button>`).join('') || '<p class="muted" style="margin:0;font-size:12.5px">No engine reported a problem.</p>'}</div>
        ${devices.length > 1 ? `<div class="filter-group"><h2 class="filter-h">Screen</h2><select class="input" id="f-device" aria-label="Filter by screen"><option value="">All screens</option>${devices.map((d) => `<option>${esc(d)}</option>`).join('')}</select></div>` : ''}
        ${pages.length > 1 ? `<div class="filter-group"><h2 class="filter-h">Page</h2><select class="input" id="f-page" aria-label="Filter by page"><option value="">All pages</option>${pages.map((p) => `<option value="${esc(p)}">${esc(pathOnly(p))}</option>`).join('')}</select></div>` : ''}
        <label class="row" style="gap:8px;font-size:13px"><span class="switch"><input type="checkbox" id="f-triaged"><i></i></span>Show ignored and accepted</label>
        <button class="btn sm ghost" id="f-clear">Clear filters</button>
        <p class="muted keys-hint">j/k move · [ ] page · i ignore · a accept · t ticket · u undo · m compare mode</p>
      </aside>
      <section class="stack" style="gap:12px;min-width:0">
        <div class="searchbox">${icon('search')}<input class="input" id="f-text" type="search" placeholder="Search issues — try “404”, a selector or an address" aria-label="Search issues"></div>
        <p class="muted" id="f-count" style="margin:0;font-size:12.5px" aria-live="polite"></p>
        <p class="sr-only" id="detail-status" aria-live="polite"></p>
        <div class="finding-list" id="list" role="listbox" aria-label="Issues"></div>
        ${data.fixed.length ? `<details class="panel pad fixed-list"><summary><strong style="color:var(--good)">${icon('check')} ${data.fixed.length} fixed since the last run</strong></summary>
          <ul>${data.fixed.map((i) => `<li><span class="badge good">Fixed</span> <span>${esc(ENGINES[i.engine] ? ENGINES[i.engine].name : i.engine)}</span> · ${esc(i.title)} <span class="muted">· was on ${i.pages} page${i.pages === 1 ? '' : 's'}</span></li>`).join('')}</ul></details>` : ''}
        ${data.pagesDiff && (data.pagesDiff.added.length || data.pagesDiff.removed.length) ? `<details class="panel pad fixed-list"><summary><strong>${icon('sitemap')} Site structure changed: ${data.pagesDiff.added.length} new page${data.pagesDiff.added.length === 1 ? '' : 's'}, ${data.pagesDiff.removed.length} gone</strong></summary>
          <ul>${data.pagesDiff.added.slice(0, 40).map((u) => `<li><span class="badge info">New</span> ${esc(pathOnly(u))}</li>`).join('')}${data.pagesDiff.removed.slice(0, 40).map((u) => `<li><span class="badge warn">Gone</span> ${esc(pathOnly(u))}</li>`).join('')}</ul></details>` : ''}
      </section>
      <aside class="panel detail" id="detail"></aside>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const occurrencesOf = (issue) => issue.occurrences.map((id) => byId.get(id)).filter(Boolean);
  const isHidden = (i) => i.triage && (i.triage.state === 'ignored' || i.triage.state === 'accepted');
  const matches = (i) => {
    if (!filter.triaged && isHidden(i)) return false;
    if (filter.severity.size && !filter.severity.has(i.severity)) return false;
    if (filter.engine.size && !filter.engine.has(i.engine)) return false;
    if (filter.status.size && !filter.status.has(i.status)) return false;
    const occ = occurrencesOf(i);
    if (filter.device && !occ.some((f) => (f.devices || []).includes(filter.device))) return false;
    if (filter.page && !occ.some((f) => f.page === filter.page)) return false;
    if (filter.text && !occ.some((f) => `${f.title} ${f.detail} ${f.where || ''} ${f.page} ${f.target || ''}`.toLowerCase().includes(filter.text))) return false;
    return true;
  };

  const issueCard = (i, idx) => {
    const first = byId.get(i.occurrences[0]) || {};
    const st = STATUS[i.status];
    const tr = i.triage && TRIAGE[i.triage.state];
    return `<button class="finding ${isHidden(i) ? 'is-muted' : ''}" role="option" id="issue-opt-${idx}" data-fp="${esc(i.fingerprint)}" aria-selected="${!!selected && selected.fingerprint === i.fingerprint}" tabindex="${!!selected && selected.fingerprint === i.fingerprint ? 0 : -1}">
        ${first.screenshot ? `<img class="shot" loading="lazy" src="${esc(safeUrl(first.screenshot))}" alt="">` : `<span class="shot" style="display:grid;place-items:center">${icon(ENGINES[i.engine].icon, 'style="width:18px;height:18px"')}</span>`}
        <span style="min-width:0">
          <span class="t">${esc(i.title)}</span>
          <span class="d" style="display:block">${(() => { const c = (first.causes || []).find((x) => !['shifted', 'masked', 'flaky'].includes(x.kind)); return c ? `<span class="sel">${esc(shortSelector(c.selector))}</span> ${esc(c.summary)}` : esc(first.detail || i.detail || ''); })()}</span>
          <span class="meta"><span class="sev ${i.severity}">${esc(i.severity.charAt(0).toUpperCase() + i.severity.slice(1))}</span>·<span>${esc(ENGINES[i.engine].name)}</span>·<span>${i.pages.length > 1 ? `<b>${i.pages.length} pages</b>` : esc(pathOnly(i.pages[0] || first.page))}</span>${i.devices.length ? `·<span>${esc(i.devices.join(', '))}</span>` : ''}
            ${data.previousRunId && st ? `<span class="badge ${st[0]} xs">${st[1]}</span>` : ''}${tr ? `<span class="badge ${tr[1]} xs">${tr[0]}</span>` : ''}</span>
        </span>
      </button>`;
  };

  const shownIssues = () => issues.filter(matches);
  const paintList = () => {
    const shown = shownIssues();
    const hidden = issues.filter(isHidden).length;
    $('#f-count').textContent = `${shown.length} of ${issues.length} issue${issues.length === 1 ? '' : 's'}${!filter.triaged && hidden ? ` · ${hidden} ignored or accepted hidden` : ''}`;
    if (!shown.length) {
      $('#list').innerHTML = `<div class="panel empty"><h3>${issues.length ? 'No issues match' : 'All clear'}</h3><p>${issues.length ? 'Loosen the filters to see more.' : 'None of the checks in this run found a problem.'}</p></div>`;
      paintDetail(null);
      return;
    }
    $('#list').innerHTML = shown.slice(0, 400).map((issue, idx) => issueCard(issue, idx)).join('') + (shown.length > 400 ? '<p class="muted">Showing the first 400 — narrow the filters to see the rest.</p>' : '');
    if (!selected || !shown.includes(selected)) select(shown[0], false);
    else markSelected();
  };

  const markSelected = () => {
    let active = null;
    root.querySelectorAll('.finding').forEach((el) => {
      const on = !!selected && el.dataset.fp === selected.fingerprint;
      el.setAttribute('aria-selected', String(on));
      el.tabIndex = on ? 0 : -1;
      if (on) active = el.id;
    });
    const list = $('#list');
    if (list) {
      if (active) list.setAttribute('aria-activedescendant', active);
      else list.removeAttribute('aria-activedescendant');
    }
  };

  // ── Detail ──────────────────────────────────────────────────────────────
  const visualMedia = (f) => {
    const regions = f.regions || [];
    const ref = esc(safeUrl(f.referenceImage));
    const cur = esc(safeUrl(f.screenshot));
    const diff = f.diffImage ? esc(safeUrl(f.diffImage)) : '';
    const bar = `<div class="mode-bar" role="tablist" aria-label="Comparison mode">${MODES.filter(([k]) => k !== 'diff' || diff).map(([k, l]) => `<button role="tab" class="mode ${mode === k ? 'on' : ''}" data-mode="${k}" aria-selected="${mode === k}">${l}</button>`).join('')}
      <span class="grow"></span><button class="btn sm ghost" id="mask-toggle" title="Drag on the screenshot to stop comparing an area">${icon('eye')}Mask an area</button></div>`;
    let stage;
    if (mode === 'side') {
      stage = `<div class="compare-scroll side" id="compare-scroll"><div class="side-grid"><figure><figcaption>Baseline</figcaption><img src="${ref}" alt="Baseline"></figure><figure><figcaption>Current</figcaption><div class="compare full" id="compare"><img class="before" src="${cur}" alt="Current"><div class="region-layer" aria-hidden="true">${regionBoxes(regions)}</div></div></figure></div></div>`;
    } else if (mode === 'diff') {
      stage = `<div class="compare-scroll" id="compare-scroll"><div class="compare full" id="compare"><img class="before" src="${diff}" alt="Difference heatmap"><div class="region-layer" aria-hidden="true">${regionBoxes(regions)}</div></div></div>`;
    } else {
      stage = `<div class="compare-scroll" id="compare-scroll"><div class="compare full mode-${mode}" id="compare">
          <img class="before" src="${ref}" alt="Baseline">
          <img class="after" src="${cur}" alt="Current">
          ${mode === 'slider' ? '<div class="handle"></div><input type="range" min="0" max="100" value="50" aria-label="Slide between baseline and current screenshot">' : ''}
          ${mode === 'onion' ? '' : ''}
          <div class="region-layer" aria-hidden="true">${regionBoxes(regions)}</div>
          <div class="mask-layer" hidden></div>
        </div></div>
        ${mode === 'onion' ? '<div class="region-bar"><span class="muted">Current over baseline</span><input type="range" id="onion" min="0" max="100" value="50" aria-label="Opacity of the current screenshot" style="flex:1"></div>' : ''}
        ${mode === 'blink' ? '<div class="region-bar"><span class="muted" id="blink-label">Baseline</span><span class="muted">Flipping twice a second — differences jump out.</span></div>' : ''}`;
    }
    const nav = regions.length ? `<div class="region-bar"><span class="muted" id="region-label" aria-live="polite">${regions.length} changed region${regions.length === 1 ? '' : 's'} · press n for the next one</span>
      <button class="btn sm" id="region-prev" aria-label="Previous change">‹ Prev</button><button class="btn sm primary" id="region-next" aria-label="Next change">Next change ›</button></div>` : '';
    return bar + stage + nav;
  };
  const regionBoxes = (regions) => regions.map((r, i) => `<div class="region" data-region="${i}"><span>${i + 1}</span></div>`).join('');

  // A fix → verify loop: a run of only the pages this issue is on.
  const recheckHref = (issue) => {
    const pages = (issue.pages || []).filter((u) => /^https?:\/\//i.test(u));
    if (!pages.length || pages.length > 20) return '';
    return `#/launch?again=${encodeURIComponent(params.slug)}/${encodeURIComponent(params.runId)}&only=${encodeURIComponent(pages.join('\n'))}`;
  };

  const paintDetail = (issue) => {
    clearInterval(blinkTimer);
    const host = $('#detail');
    detailKeys = null;
    if (!issue) { host.innerHTML = '<div class="body empty">Select an issue to see its evidence.</div>'; return; }
    const occ = occurrencesOf(issue);
    occurrence = Math.min(occurrence, occ.length - 1);
    const f = occ[occurrence] || occ[0];
    const visual = f.engine === 'visual' && f.referenceImage && f.screenshot;
    const media = visual ? visualMedia(f) : f.screenshot ? `<div class="shot-lg"><img src="${esc(safeUrl(f.screenshot))}" alt="Screenshot of ${esc(pathOnly(f.page))}"></div>` : '';
    const target = safeUrl(f.target);
    const page = safeUrl(f.page);
    const st = STATUS[issue.status];
    const tr = issue.triage;
    const group = f.changeGroup ? data.findings.filter((x) => x.changeGroup === f.changeGroup && x.approveFile) : [];
    host.innerHTML = `${media}
      <div class="body">
        <div class="row wrap"><span class="badge ${issue.severity === 'critical' ? 'bad' : issue.severity === 'major' ? 'warn' : 'info'}"><span class="pip"></span>${esc(issue.severity)}</span><span class="badge muted"><i class="eng-dot" style="background:${ENGINES[f.engine].color}"></i>${esc(ENGINES[f.engine].name)}</span>
          ${data.previousRunId && st ? `<span class="badge ${st[0]}">${st[1]}</span>` : ''}
          <span class="muted" style="font-size:12px">${issue.seenInRuns > 1 ? `Seen in ${issue.seenInRuns} runs since ${esc(runLabel(issue.firstSeen))}` : 'First seen in this run'}</span></div>
        <h3>${esc(issue.title)}</h3>
        <p style="margin:0;color:var(--muted);word-break:break-word">${esc(f.detail)}</p>
        ${f.flake && f.flake.status === 'unknown' ? `<p class="muted" style="font-size:12.5px;margin:0">${icon('alert')} This change could not be re-captured (${esc(f.flake.reason || 'unknown reason')}), so flakiness is unverified — do not treat it as confirmed stable.</p>` : f.flake && !f.flake.stable ? `<div class="flake-box"><h4>${icon('alert')}Unstable area</h4><p>This page also changed between two captures taken moments apart, so part of this difference is movement (a clock, carousel or ad), not a regression.${(f.flake.selectors || []).length ? ` Moving: ${f.flake.selectors.map((x) => `<span class="sel" title="${esc(x)}">${esc(shortSelector(x))}</span>`).join(', ')}. Mask it with “Mask an area” above.` : ''}</p></div>` : f.flake && f.flake.stable ? `<p class="muted" style="font-size:12.5px;margin:0">${icon('check')} Re-captured once: the page rendered identically, so this change is stable.</p>` : ''}
        ${(f.causes || []).length ? `<div class="causes"><h4>${icon('spark')}What changed</h4><ul>${f.causes.map((x) => `<li><span class="sel" title="${esc(x.selector)}">${esc(shortSelector(x.selector))}</span> ${esc(x.summary)}</li>`).join('')}</ul></div>` : ''}
        ${!f.fix && adviceFor(f) ? `<div class="fix-hint advice"><h4>${icon('check')}What to do</h4><p>${esc(adviceFor(f))}</p></div>` : ''}
        ${f.fix ? `<div class="fix-hint"><h4>${icon('spark')}Suggested fix</h4><p>${esc(f.fix.summary)}</p>${f.fix.swatches ? `<div class="row">${f.fix.swatches.map((s) => `<span class="swatch" style="background:${esc(s.bg)};color:${esc(s.fg)}">${esc(s.label)}</span>`).join('')}</div>` : ''}</div>` : ''}
        ${occ.length > 1 ? `<div class="occ"><h4>${occ.length} occurrences <span class="muted">· [ and ] step through</span></h4><div class="occ-list">${occ.map((o, i) => `<button class="occ-chip" data-occ="${i}" aria-pressed="${i === occurrence}">${esc(pathOnly(o.page))}${(o.devices || []).length ? ` <span class="muted">${esc(o.devices.join(', '))}</span>` : ''}</button>`).join('')}</div></div>` : ''}
        <dl>
          <dt>Page</dt><dd>${page ? `<a href="${esc(page)}" target="_blank" rel="noopener">${esc(f.page)}</a> · <a href="#/page/${esc(params.slug)}/${esc(params.runId)}?url=${encodeURIComponent(f.page)}">Page replay</a>` : esc(f.page || '—')}</dd>
          ${(f.devices || []).length ? `<dt>Screens</dt><dd>${esc(f.devices.join(', '))}</dd>` : ''}
          ${f.where ? `<dt>Where</dt><dd class="mono">${esc(f.where)}</dd>` : ''}
          ${target ? `<dt>Target</dt><dd><a href="${esc(target)}" target="_blank" rel="noopener">${esc(f.target)}</a></dd>` : ''}
          ${f.helpUrl ? `<dt>Rule</dt><dd><a href="${esc(safeUrl(f.helpUrl))}" target="_blank" rel="noopener">${esc(f.ruleId || 'Guidance')} ${icon('external')}</a>${wcagLabel(f.wcag) ? ` <span class="muted">${esc(wcagLabel(f.wcag))}</span>` : ''}</dd>` : ''}
        </dl>
        ${f.approveFile ? `<div class="approve-box"><div><strong>Intended change?</strong><br><span class="muted">${group.length > 1 ? `The same change appears on ${group.length} screenshots.` : 'Make this screenshot the new baseline.'} The current baseline is kept as a version on disk.</span></div>
          <div class="row wrap"><button class="btn sm primary" id="approve-one">${icon('check')}Approve as new baseline</button>${group.length > 1 ? `<button class="btn sm" id="approve-group">Approve this change on all ${group.length}</button>` : ''}${approvableCount > 1 ? `<button class="btn sm ghost" id="approve-all">Approve all ${approvableCount}</button>` : ''}</div></div>` : ''}
        <div class="triage-box">
          <div class="row wrap" style="gap:6px">
            ${tr ? `<span class="badge ${TRIAGE[tr.state][1]}">${TRIAGE[tr.state][0]}</span>${tr.link ? `<a href="${esc(safeUrl(tr.link))}" target="_blank" rel="noopener" class="mono" style="font-size:12px">${esc(tr.link)}</a>` : ''}${tr.note ? `<span class="muted" style="font-size:12px">“${esc(tr.note)}”</span>` : ''}<button class="btn sm ghost" data-triage="">Undo</button>`
              : `<button class="btn sm" data-triage="ignored" title="i">Ignore</button><button class="btn sm" data-triage="accepted" title="a">Accept risk</button><button class="btn sm" data-triage="fixing">Being fixed</button><button class="btn sm" data-triage="ticketed" title="t">Ticket…</button>`}
          </div>
          <div class="ticket-row" hidden><input class="input" id="ticket-link" placeholder="Ticket link (https://…)"><input class="input" id="ticket-note" placeholder="Note (optional)"><button class="btn sm primary" id="ticket-save">Save</button></div>
        </div>
        <div class="row wrap">
          ${recheckHref(issue) ? `<a class="btn sm primary" href="${esc(recheckHref(issue))}" title="A new run of only the page${issue.pages.length === 1 ? '' : 's'} with this issue, same checks and screens. Its Issues tab then says whether it is fixed.">${icon('refresh')}Re-check ${issue.pages.length === 1 ? 'this page' : `these ${issue.pages.length} pages`}</a>` : ''}
          <button class="btn sm" id="copy-ticket">${icon('save')}Copy as ticket</button>
          ${ticketUrl(issue, f) ? `<a class="btn sm" href="${esc(ticketUrl(issue, f))}" target="_blank" rel="noopener">Open GitHub issue ${icon('external')}</a>` : ''}
          ${f.report ? `<a class="btn sm" href="${esc(safeUrl(f.report))}" target="_blank" rel="noopener">Full ${esc(ENGINES[f.engine].name)} report ${icon('external')}</a>` : ''}
          ${f.where ? '<button class="btn sm ghost" id="copy-where">Copy location</button>' : ''}
        </div>
      </div>`;

    wireVisual(host, f);
    host.querySelectorAll('[data-occ]').forEach((b) => b.addEventListener('click', () => { occurrence = Number(b.dataset.occ); paintDetail(issue); }));
    host.querySelector('#copy-where')?.addEventListener('click', () => navigator.clipboard?.writeText(f.where));
    host.querySelector('#copy-ticket').addEventListener('click', async () => {
      await navigator.clipboard?.writeText(ticketMarkdown(issue, f, { site: detail.siteName, runId: params.runId, chain: detail.evidenceChain, advice: adviceFor(f) }));
      toast('Ticket text copied: paste it into GitHub, Jira or Linear.', 'good');
    });
    host.querySelectorAll('[data-triage]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.triage === 'ticketed') { host.querySelector('.ticket-row').hidden = false; host.querySelector('#ticket-link').focus(); return; }
      triage(issue, b.dataset.triage || null);
    }));
    host.querySelector('#ticket-save')?.addEventListener('click', () => triage(issue, 'ticketed', host.querySelector('#ticket-link').value.trim(), host.querySelector('#ticket-note').value.trim()));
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
    host.querySelector('#approve-group')?.addEventListener('click', () => approve(group.map((x) => x.approveFile)));
    host.querySelector('#approve-all')?.addEventListener('click', async () => {
      if (!await askConfirm(`Approve all ${approvableCount} changed screenshots?`, 'They become the new baseline. Each current baseline is kept as a version you can restore.', 'Approve all')) return;
      approve(data.findings.filter((x) => x.approveFile).map((x) => x.approveFile));
    });
  };

  const wireVisual = (host, f) => {
    host.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
    const compare = host.querySelector('#compare');
    if (!compare) return;
    compare.querySelector('input[type=range]')?.addEventListener('input', (e) => compare.style.setProperty('--pos', `${e.target.value}%`));
    host.querySelector('#onion')?.addEventListener('input', (e) => compare.style.setProperty('--onion', String(e.target.value / 100)));
    if (mode === 'blink') {
      let showCurrent = false;
      blinkTimer = setInterval(() => {
        showCurrent = !showCurrent;
        compare.classList.toggle('show-current', showCurrent);
        const label = host.querySelector('#blink-label');
        if (label) label.textContent = showCurrent ? 'Current' : 'Baseline';
      }, reducedMotion() ? 1500 : 500);
    }
    const list = f.regions || [];
    const img = compare.querySelector('img.before');
    const place = () => {
      const w = img.naturalWidth || 1;
      const h = img.naturalHeight || 1;
      list.forEach((r, i) => {
        const box = compare.querySelector(`[data-region="${i}"]`);
        if (!box) return;
        Object.assign(box.style, { left: `${(r.x / w) * 100}%`, top: `${(r.y / h) * 100}%`, width: `${Math.max(0.6, (r.width / w) * 100)}%`, height: `${Math.max(0.4, (r.height / h) * 100)}%` });
        const cause = (f.causes || []).find((x) => x.region === i);
        box.title = `${cause ? `${cause.selector}: ${cause.summary} · ` : ''}${r.changedPixels} changed pixels${r.antialiasedPixels ? `, ${r.antialiasedPixels} anti-aliased` : ''}`;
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
      if (box && scroller) scroller.scrollTo({ top: Math.max(0, box.offsetTop - scroller.clientHeight / 3), behavior: reducedMotion() ? 'auto' : 'smooth' });
      const r = list[current];
      const cause = (f.causes || []).find((x) => x.region === current);
      host.querySelector('#region-label').textContent = `Change ${current + 1} of ${list.length} · ${cause ? `${cause.selector}: ${cause.summary}` : `${Number(r.changedPixels || 0).toLocaleString()} px`}`;
    };
    host.querySelector('#region-next')?.addEventListener('click', () => go(1));
    host.querySelector('#region-prev')?.addEventListener('click', () => go(-1));
    if (list.length) detailKeys = (e) => go(e.key === 'p' ? -1 : 1);

    // Drag to mask an area: the server maps the rectangle to the element under it.
    const maskBtn = host.querySelector('#mask-toggle');
    const layer = compare.querySelector('.mask-layer');
    if (!maskBtn || !layer) { if (maskBtn) maskBtn.hidden = true; return; }
    maskBtn.addEventListener('click', () => {
      layer.hidden = !layer.hidden;
      maskBtn.classList.toggle('primary', !layer.hidden);
      if (!layer.hidden) toast('Drag over the area to stop comparing (a carousel, a date, an ad).');
    });
    let start = null;
    let box = null;
    const point = (e) => { const r = layer.getBoundingClientRect(); return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)), w: r.width, h: r.height }; };
    layer.addEventListener('pointerdown', (e) => { start = point(e); box = document.createElement('div'); box.className = 'mask-box'; layer.append(box); layer.setPointerCapture(e.pointerId); });
    layer.addEventListener('pointermove', (e) => {
      if (!start) return;
      const p = point(e);
      Object.assign(box.style, { left: `${Math.min(p.x, start.x)}px`, top: `${Math.min(p.y, start.y)}px`, width: `${Math.abs(p.x - start.x)}px`, height: `${Math.abs(p.y - start.y)}px` });
    });
    layer.addEventListener('pointerup', async (e) => {
      if (!start) return;
      const p = point(e);
      const scale = (img.naturalWidth || p.w) / p.w;
      const rect = { x: Math.round(Math.min(p.x, start.x) * scale), y: Math.round(Math.min(p.y, start.y) * scale), width: Math.round(Math.abs(p.x - start.x) * scale), height: Math.round(Math.abs(p.y - start.y) * scale) };
      start = null;
      if (rect.width < 6 || rect.height < 6) { box.remove(); return; }
      try {
        const r = await api(`/api/sites/${params.slug}/masks`, { method: 'POST', body: { runId: params.runId, pageLabel: f.pageLabel, viewport: (f.devices || [])[0], rect } });
        box.classList.add('saved');
        box.textContent = r.selector || 'masked';
        toast(`Masked “${r.selector}” on this page from the next run on. Approve this screenshot once so the baseline is captured without it too.`, 'good');
      } catch (err) {
        box.remove();
        toast(err.message, 'bad');
      }
    });
  };

  const setMode = (m) => {
    mode = m;
    try { localStorage.setItem('ql.compareMode', m); } catch (_) { /* optional */ }
    paintDetail(selected);
  };

  // Triage is optimistic: the list changes at once, the server catches up,
  // and a failure puts everything back. An issue that leaves the list hands
  // focus to the next one straight away; its row fades out, the rest close
  // the gap. From the keyboard there is no animation at all (it is done tens
  // of times in a row), and Undo is in the toast and on Ctrl+Z (⌘Z).
  let undoLast = null;
  let undoToast = null;
  let disposed = false; // set when the page is left: late async work then stays quiet
  const cardOf = (issue) => issue && root.querySelector(`.finding[data-fp="${CSS.escape(issue.fingerprint)}"]`);
  const listHasFocus = () => !document.activeElement || document.activeElement === document.body || !!document.activeElement.closest?.('#list, #detail');
  const triage = async (issue, state, link = '', note = '', { fromKeyboard = false, quiet = false, reselect = false } = {}) => {
    const before = issue.triage || null;
    const shown = shownIssues();
    const idx = shown.indexOf(issue);
    issue.triage = state ? { ...(before || {}), state, link: link || undefined, note: note || undefined, at: new Date().toISOString() } : null;
    const leaves = !matches(issue);
    const focusWasHere = listHasFocus();
    // Saving starts now, alongside any animation, and the Undo toast appears
    // with the change: nothing waits for motion.
    const saving = api(`/api/sites/${params.slug}/triage`, { method: 'POST', body: { fingerprint: issue.fingerprint, state, link: link || undefined, note: note || undefined, title: issue.title } });
    saving.catch(() => {}); // handled below; it may fail while the row is still fading
    let myToast = null;
    const undo = () => {
      if (undoLast === undo) undoLast = null;
      myToast?.dismiss();
      triage(issue, before ? before.state : null, before?.link || '', before?.note || '', { quiet: true, reselect: true });
    };
    if (!quiet) {
      undoLast = undo;
      undoToast?.dismiss();
      myToast = undoToast = toast(state ? `${TRIAGE[state][0]}: “${issue.title.slice(0, 60)}”. It stays that way in later runs.` : 'Triage removed.', 'good', { action: { label: 'Undo', run: undo } });
    }
    if (leaves) {
      const rest = shownIssues();
      const next = rest[Math.min(Math.max(0, idx), rest.length - 1)] || null;
      const card = cardOf(issue);
      selected = next; occurrence = 0;
      markSelected(); paintDetail(next);
      // Focus moves at once; the list scrolls only if the next issue is out of view.
      const nextCard = cardOf(next);
      nextCard?.focus({ preventScroll: true });
      nextCard?.scrollIntoView({ block: 'nearest' });
      if (card && !fromKeyboard) {
        card.setAttribute('inert', '');
        await exit(card);
        if (disposed) return;
        flip($('#list'), '.finding', (el) => el.dataset.fp, paintList);
      } else paintList();
      if (focusWasHere && next) cardOf(next)?.focus({ preventScroll: true });
    } else {
      flip($('#list'), '.finding', (el) => el.dataset.fp, paintList);
      if (reselect && shownIssues().includes(issue)) select(issue);
      else paintDetail(issue);
    }
    try {
      const r = await saving;
      issue.triage = r.triage;
      if (!disposed && !leaves && selected === issue) paintDetail(issue);
    } catch (e) {
      issue.triage = before;
      if (undoLast === undo) undoLast = null;
      myToast?.dismiss();
      toast(`Could not save: ${e.message}`, 'bad');
      if (disposed) return;
      paintList();
      select(issue, focusWasHere);
    }
  };

  const select = (issue, focus = true) => {
    if (selected !== issue) occurrence = 0;
    selected = issue || null;
    markSelected();
    paintDetail(selected);
    // The detail panel is not a live region (it is large and re-rendered on
    // every move); announce just the selected issue in one short sentence.
    const status = $('#detail-status');
    if (status) status.textContent = selected ? `${selected.severity} ${ENGINES[selected.engine].name}: ${selected.title}` : '';
    if (issue && focus) root.querySelector(`.finding[data-fp="${CSS.escape(issue.fingerprint)}"]`)?.focus();
  };

  $('#list').addEventListener('click', (e) => {
    const btn = e.target.closest('.finding');
    if (btn) select(issues.find((i) => i.fingerprint === btn.dataset.fp), false);
  });
  const toggle = (set, key, b) => { set.has(key) ? set.delete(key) : set.add(key); b.setAttribute('aria-pressed', String(set.has(key))); paintList(); };
  root.querySelectorAll('[data-sev]').forEach((b) => b.addEventListener('click', () => toggle(filter.severity, b.dataset.sev, b)));
  root.querySelectorAll('[data-engine]').forEach((b) => b.addEventListener('click', () => toggle(filter.engine, b.dataset.engine, b)));
  root.querySelectorAll('[data-status]').forEach((b) => b.addEventListener('click', () => toggle(filter.status, b.dataset.status, b)));
  root.querySelectorAll('[data-status-jump]').forEach((b) => b.addEventListener('click', () => {
    const k = b.dataset.statusJump;
    if (k === 'fixed') { const d = root.querySelector('.fixed-list'); d.open = true; d.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth' }); return; }
    filter.status = new Set([k]);
    root.querySelectorAll('[data-status]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.status === k)));
    paintList();
  }));
  $('#f-triaged').addEventListener('change', (e) => { filter.triaged = e.target.checked; paintList(); });
  $('#f-text').addEventListener('input', (e) => { filter.text = e.target.value.trim().toLowerCase(); paintList(); });
  $('#f-device')?.addEventListener('change', (e) => { filter.device = e.target.value; paintList(); });
  $('#f-page')?.addEventListener('change', (e) => { filter.page = e.target.value; paintList(); });
  $('#run-select')?.addEventListener('change', (e) => { location.hash = `#/findings/${params.slug}/${e.target.value}`; });
  $('#f-clear').addEventListener('click', () => {
    filter.severity.clear(); filter.engine.clear(); filter.status.clear(); filter.device = ''; filter.page = ''; filter.text = '';
    root.querySelectorAll('[aria-pressed]').forEach((b) => { if (!b.dataset.occ) b.setAttribute('aria-pressed', 'false'); });
    $('#f-text').value = '';
    if ($('#f-device')) $('#f-device').value = '';
    if ($('#f-page')) $('#f-page').value = '';
    paintList();
  });

  // Keyboard: j/k issues, [ ] occurrences, n/p regions, i/a/t/u triage, m mode.
  const onKey = (e) => {
    const el = document.activeElement;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && undoLast && !['INPUT', 'TEXTAREA'].includes(el?.tagName)) { e.preventDefault(); undoLast(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(el?.tagName) && el.type !== 'range' && el.type !== 'checkbox') return;
    if ((e.key === 'n' || e.key === 'p') && detailKeys) { e.preventDefault(); detailKeys(e); return; }
    if (selected && e.key === '[' || selected && e.key === ']') {
      const n = selected.occurrences.length;
      occurrence = (occurrence + (e.key === ']' ? 1 : -1) + n) % n;
      paintDetail(selected);
      return;
    }
    if (selected && !selected.triage && (e.key === 'i' || e.key === 'a')) { e.preventDefault(); triage(selected, e.key === 'i' ? 'ignored' : 'accepted', '', '', { fromKeyboard: true }); return; }
    if (selected && e.key === 't') { $('#detail [data-triage="ticketed"]')?.click(); e.preventDefault(); return; }
    if (selected && e.key === 'u' && selected.triage) { triage(selected, null); return; }
    if (e.key === 'm' && selected && selected.engine === 'visual') { const i = MODES.findIndex(([k]) => k === mode); setMode(MODES[(i + 1) % MODES.length][0]); return; }
    if (el?.type === 'range') return;
    const keys = { j: 1, k: -1, ArrowDown: 1, ArrowUp: -1 };
    if (!(e.key in keys)) return;
    const shown = shownIssues();
    if (!shown.length) return;
    e.preventDefault();
    const i = Math.max(0, shown.indexOf(selected));
    select(shown[Math.min(shown.length - 1, Math.max(0, i + keys[e.key]))]);
  };
  document.addEventListener('keydown', onKey);

  // Deep link to an issue (from the command palette).
  const want = q && q.get('issue');
  paintList();
  // Issues new since the last run get one soft tint the first time this run's
  // list is opened, beside their lasting "New" badge (colour is never the
  // only signal). Not again on revisits, and never more than a dozen rows.
  if (data.previousRunId) {
    const key = `ql.seenNew.${params.slug}/${params.runId}`;
    let seen = false;
    try { seen = sessionStorage.getItem(key) === '1'; sessionStorage.setItem(key, '1'); } catch (_) { /* no storage: show it */ }
    if (!seen) {
      root.querySelectorAll('.finding').forEach((el, n) => {
        const i = issues.find((x) => x.fingerprint === el.dataset.fp);
        if (n < 12 && i && (i.status === 'new' || i.status === 'regressed')) tint(el, { color: 'color-mix(in srgb, var(--accent) 12%, transparent)', dur: 1200 });
      });
    }
  }
  if (want) { const hit = issues.find((i) => i.fingerprint === want); if (hit) { filter.triaged = true; $('#f-triaged').checked = true; paintList(); select(hit); } }
  // Undo belongs to this list: it leaves with it.
  return () => { disposed = true; document.removeEventListener('keydown', onKey); clearInterval(blinkTimer); undoToast?.dismiss(); };
}

function runLabel(runId) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(String(runId || ''));
  if (!m) return String(runId || '');
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00`).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
