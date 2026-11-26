// Live: pipeline, page × screen matrix, counters, console, and the finale.

import { esc, icon, live, subscribe, api, toast, ENGINES, pathOnly, tone, gradeLabel, duration } from '../lib.js';
import { scoreRing, animateIn, burst } from '../fx.js';

const STAGES = [
  ['auth', 'Sessions', 'key'],
  ['visual', 'Visual', 'eye'],
  ['scan', 'Scan', 'radar'],
  ['report', 'Analyse', 'list'],
  ['audit', 'Lighthouse', 'gauge'],
  ['done', 'Done', 'check'],
];
const REPORT_STAGES = new Set(['health', 'links', 'images', 'console', 'layout']);
const stageIndex = (stage) => {
  if (REPORT_STAGES.has(stage)) return 3;
  const i = STAGES.findIndex(([id]) => id === stage);
  return i < 0 ? 0 : i;
};

export async function render(root, _params, { setCrumbs }) {
  setCrumbs(['Live']);
  let timer = null;
  let maxStage = 0;

  const skipped = (id) => {
    const c = (live.plan && live.plan.checks) || {};
    if (id === 'visual') return !c.visual && live.plan?.action !== 'reference';
    if (id === 'scan' || id === 'report') return !['health', 'links', 'images', 'console', 'layout'].some((k) => c[k]);
    if (id === 'audit') return !c.audit;
    return false;
  };

  const paintIdle = async () => {
    let last = null;
    try { last = (await api('/api/runs'))[0]; } catch (_) { /* none */ }
    // A scan may have started (or status arrived) while the history was loading.
    if (live.plan) { showFrame(); return; }
    root.innerHTML =`<section class="panel pad empty" style="padding:64px 24px">
      <div class="orb"></div>
      <h3>Nothing is running</h3>
      <p style="max-width:52ch;margin:0 auto 22px">When a scan starts, every page and screen appears here and lights up as it is inspected.</p>
      <div class="row" style="justify-content:center">
        <a class="btn primary" href="#/launch">${icon('rocket')}Launch a scan</a>
        ${last ? `<a class="btn" href="#/run/${esc(last.slug)}/${esc(last.runId)}">Last run: ${esc(last.siteName)} ${icon('arrow')}</a>` : ''}
      </div></section>`;
  };

  const paintFrame = () => {
    const plan = live.plan;
    const viewports = plan.viewports || [];
    const cols = `minmax(150px, 220px) repeat(${Math.max(1, viewports.length)}, minmax(0, 1fr))`;
    root.innerHTML = `
      <section class="panel live-head">
        <div class="orbit" aria-hidden="true"><span class="spin"></span>
          <svg viewBox="0 0 120 120"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#45f0ff"/><stop offset="1" stop-color="#ff5fd2"/></linearGradient></defs>
            <circle cx="60" cy="60" r="52" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="8"/>
            <circle id="orbit-arc" cx="60" cy="60" r="52" fill="none" stroke="url(#lg)" stroke-width="8" stroke-linecap="round" stroke-dasharray="${2 * Math.PI * 52}" stroke-dashoffset="${2 * Math.PI * 52}" style="transition:stroke-dashoffset .6s"/></svg>
          <div class="pct" id="pct">0%</div></div>
        <div style="min-width:0">
          <p class="eyebrow" id="live-eyebrow">Scanning</p>
          <h1>${esc(plan.siteName || plan.slug)}</h1>
          <div class="stage-label" id="stage-label" aria-live="polite"></div>
        </div>
        <div class="stack" style="align-items:flex-end;gap:10px">
          <div class="timer" id="timer">0:00</div>
          <button class="btn danger" id="stop-btn">${icon('stop')}Stop</button>
        </div>
      </section>
      <section class="panel pipeline" id="pipeline" style="margin-top:18px" aria-label="Pipeline stages"></section>
      <div class="live-grid" style="margin-top:18px">
        <section class="panel pad">
          <div class="panel-head"><h2>Pages × screens</h2><div class="grow"></div><span class="muted mono" id="matrix-count"></span></div>
          <div class="matrix">
            <div class="matrix-head" style="grid-template-columns:${cols}"><span>Page</span>${viewports.map((v) => `<span>${esc(v.label)} <span class="mono" style="letter-spacing:0;text-transform:none;opacity:.7">${v.width}×${v.height}</span></span>`).join('')}</div>
            ${(plan.pages || []).map((p) => `
              <div class="matrix-row" style="grid-template-columns:${cols}">
                <div class="matrix-page"><strong title="${esc(p.url)}">${esc(pathOnly(p.url))}</strong><span>${esc(new URL(p.url).hostname)}</span></div>
                ${viewports.map((v) => `<div class="tile queued" data-key="${esc(p.label + '\n' + v.label)}"><div class="wait">queued</div><img alt=""></div>`).join('')}
              </div>`).join('')}
          </div>
        </section>
        <aside class="stack">
          <section class="panel pad">
            <div class="panel-head"><h2>Collected so far</h2></div>
            <div class="counters" id="counters"></div>
          </section>
          <section class="panel pad">
            <div class="panel-head"><h2>Engine log</h2><div class="grow"></div><button class="btn sm ghost" id="copy-log">Copy</button></div>
            <div class="console" id="console" role="log" aria-label="Engine log"></div>
          </section>
          <section class="panel pad" id="reports-panel" hidden>
            <div class="panel-head"><h2>Reports ready</h2></div>
            <div class="report-links" id="report-links"></div>
          </section>
        </aside>
      </div>`;

    root.querySelector('#stop-btn').addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      e.currentTarget.innerHTML = `${icon('refresh')}Stopping…`;
      try { await api('/api/stop', { method: 'POST' }); } catch (err) { toast(err.message, 'bad'); }
    });
    root.querySelector('#copy-log').addEventListener('click', () => {
      navigator.clipboard?.writeText(live.logs.map((l) => l.line).join('\n')).then(() => toast('Log copied.', 'good'));
    });
    for (const t of live.targets.values()) paintTarget(t, false);
    for (const l of live.logs.slice(-200)) appendLog(l, false);
    paintPipeline(); paintCounters(); paintProgress(); paintReports();
    clearInterval(timer);
    timer = setInterval(paintTimer, 500);
    paintTimer();
  };

  const paintTimer = () => {
    const el = root.querySelector('#timer');
    if (!el || !live.startedAt) return;
    const s = Math.max(0, Math.floor((Date.now() - live.startedAt) / 1000));
    el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  const paintPipeline = () => {
    const host = root.querySelector('#pipeline');
    if (!host) return;
    const finished = live.state !== 'running';
    const current = finished ? STAGES.length - 1 : stageIndex(live.stage);
    maxStage = Math.max(maxStage, current);
    host.innerHTML = STAGES.map(([id, label, ic], i) => {
      const cls = skipped(id) && id !== 'done' ? 'skipped' : i < maxStage || (finished && i <= maxStage) ? 'done' : i === maxStage ? 'active' : '';
      const node = `<div class="pipe-node ${cls}"><div class="bulb">${icon(ic)}</div>${label}</div>`;
      const link = i < STAGES.length - 1 ? `<div class="pipe-link ${i < maxStage ? 'done' : i === maxStage && !finished ? 'active' : ''}"></div>` : '';
      return node + link;
    }).join('');
  };

  const paintProgress = () => {
    const pct = Math.round(live.state === 'running' ? (live.sub && live.sub.pct > live.pct ? live.sub.pct : live.pct) : 100);
    const arc = root.querySelector('#orbit-arc');
    if (arc) arc.style.strokeDashoffset = String(2 * Math.PI * 52 * (1 - pct / 100));
    const el = root.querySelector('#pct');
    if (el) el.textContent = `${pct}%`;
    const label = root.querySelector('#stage-label');
    if (label) label.textContent = live.sub && live.state === 'running' && live.sub.phase
      ? `${live.label || live.stage} · ${live.sub.current}/${live.sub.total}`
      : (live.label || live.stage || 'Preparing…');
  };

  const paintTarget = (t, animate = true) => {
    const tile = root.querySelector(`.tile[data-key="${CSS.escape(t.label + '\n' + t.viewport)}"]`);
    if (!tile) return;
    tile.className = 'tile';
    tile.classList.add(t.state === 'done' ? `v-${t.verdict || 'healthy'}` : t.state || 'queued');
    const wait = tile.querySelector('.wait');
    if (t.state === 'scanning') wait.textContent = 'inspecting…';
    else if (t.state === 'queued') wait.textContent = 'queued';
    if (t.state === 'done') {
      wait.remove?.();
      const img = tile.querySelector('img');
      if (t.thumb && img.getAttribute('src') !== t.thumb) {
        img.onload = () => tile.classList.add('has-img');
        img.src = t.thumb;
      }
      const c = t.counts || {};
      const verdictTone = { healthy: 'good', 'needs-review': 'warn', down: 'bad' }[t.verdict] || 'info';
      let state = tile.querySelector('.state');
      if (!state) { state = document.createElement('div'); state.className = 'state'; tile.append(state); }
      state.innerHTML = `<span class="badge ${verdictTone}"><span class="pip"></span>${t.ok === false ? esc(t.error || 'failed').slice(0, 28) : t.verdict === 'needs-review' ? 'review' : esc(t.verdict || 'done')}</span>
        <span class="counts">${c.links ? `<span title="links">${c.links}↗</span>` : ''}${c.images ? `<span title="images">${c.images}▣</span>` : ''}${c.blocking ? `<span title="errors" style="color:var(--bad)">${c.blocking}!</span>` : ''}</span>`;
      if (animate) tile.classList.add('pop');
    }
    const all = [...live.targets.values()];
    const count = root.querySelector('#matrix-count');
    if (count) count.textContent = `${all.filter((x) => x.state === 'done').length}/${all.length} inspected`;
  };

  const paintCounters = () => {
    const host = root.querySelector('#counters');
    if (!host) return;
    const totals = { links: 0, images: 0, errors: 0, layout: 0 };
    let down = 0;
    for (const t of live.targets.values()) {
      const c = t.counts || {};
      totals.links += c.links || 0; totals.images += c.images || 0; totals.errors += c.blocking || 0; totals.layout += c.layout || 0; totals.a11y = (totals.a11y || 0) + (c.a11y || 0);
      if (t.verdict === 'down') down += 1;
    }
    const cell = (n, l, color) => `<div class="counter"><div class="n" style="color:${color}">${n}</div><div class="l">${l}</div></div>`;
    host.innerHTML = cell(totals.links, 'links found', ENGINES.links.color) + cell(totals.images, 'images found', ENGINES.images.color)
      + cell(totals.errors, 'blocking errors', totals.errors ? 'var(--bad)' : ENGINES.console.color) + cell(totals.a11y || 0, 'WCAG failures', ENGINES.a11y.color) + cell(down, 'pages down', down ? 'var(--bad)' : 'var(--good)');
  };

  const paintReports = () => {
    const panel = root.querySelector('#reports-panel');
    if (!panel) return;
    const names = { qa: 'Visual', link: 'Links', image: 'Images', console: 'Browser errors', consoleExcel: 'Errors (Excel)', layout: 'Layout', health: 'Health', audit: 'Lighthouse' };
    const entries = Object.entries(live.reports || {}).filter(([, url]) => url);
    panel.hidden = !entries.length;
    root.querySelector('#report-links').innerHTML = entries.map(([k, url]) => `<a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener">${esc(names[k] || k)} ${icon('external')}</a>`).join('');
  };

  const appendLog = (entry, scroll = true) => {
    const host = root.querySelector('#console');
    if (!host) return;
    const line = document.createElement('div');
    const text = entry.line;
    line.className = /⚠|fail|error/i.test(text) ? 'warn' : /✓|✅|complete|saved|ready/i.test(text) ? 'ok' : '';
    const t = new Date(entry.at || Date.now()).toLocaleTimeString([], { hour12: false });
    line.innerHTML = `<span class="t">${t}</span>${esc(text)}`;
    host.append(line);
    while (host.childElementCount > 400) host.firstElementChild.remove();
    if (scroll) host.scrollTop = host.scrollHeight;
  };

  const finale = (d) => {
    const score = d.score || {};
    const overlay = document.createElement('div');
    overlay.className = 'finale';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Scan complete');
    const total = Object.values(d.findings || {}).reduce((a, b) => a + (b || 0), 0);
    overlay.innerHTML = `<canvas aria-hidden="true"></canvas>
      <div class="panel card">
        <p class="eyebrow">Scan complete · ${esc(duration(Date.now() - (live.startedAt || Date.now())))}</p>
        <div style="display:grid;place-items:center;margin:18px 0">${scoreRing(score.score)}</div>
        <h2 style="margin:0 0 6px;font-size:24px">${esc(gradeLabel(score.score))}</h2>
        <p class="muted" style="margin:0 0 22px">${d.action === 'reference' ? 'Baseline saved.' : total ? `${total} finding${total === 1 ? '' : 's'} to review across ${Object.values(d.findings || {}).filter(Boolean).length} engine(s).` : 'No findings in the selected checks.'}</p>
        <div class="row wrap" style="justify-content:center">
          <a class="btn primary" href="#/findings/${esc(d.slug)}/${esc(d.runId)}" data-close>${icon('list')}Explore findings</a>
          <a class="btn" href="#/map/${esc(d.slug)}/${esc(d.runId)}" data-close>${icon('graph')}Site map</a>
          <a class="btn ghost" href="#/run/${esc(d.slug)}/${esc(d.runId)}" data-close>Details</a>
          <button class="btn ghost" data-close>${icon('x')}Close</button>
        </div>
      </div>`;
    document.body.append(overlay);
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc); };
    const onEsc = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
    animateIn(overlay);
    if (tone(score.score) !== 'bad') burst(overlay.querySelector('canvas'));
    overlay.querySelector('.btn.primary').focus();
  };

  // A finished run keeps its matrix on screen until the next one starts.
  const settle = (type) => {
    clearInterval(timer);
    paintPipeline(); paintProgress(); paintReports(); paintTimer();
    root.querySelector('#stop-btn')?.remove();
    const eyebrow = root.querySelector('#live-eyebrow');
    const label = { complete: 'Finished', stopped: 'Stopped', failed: 'Failed', success: 'Finished', issues: 'Finished', error: 'Failed', idle: 'Stopped' }[type] || 'Finished';
    if (eyebrow) eyebrow.textContent = label;
    root.querySelectorAll('.tile.queued .wait, .tile.scanning .wait').forEach((w) => { w.textContent = label === 'Finished' ? 'not inspected' : label.toLowerCase(); });
    root.querySelectorAll('.tile.scanning').forEach((t) => t.classList.replace('scanning', 'queued'));
    const head = root.querySelector('.live-head .stack');
    if (head && live.plan && !root.querySelector('#live-findings')) {
      head.insertAdjacentHTML('beforeend', `<a class="btn sm" id="live-findings" href="#/findings/${esc(live.plan.slug)}/${esc(live.plan.runId)}">${icon('list')}Findings</a>`);
    }
  };
  const showFrame = () => {
    paintFrame();
    if (live.state !== 'running') settle(live.state);
  };

  const unsubscribe = subscribe((type, data) => {
    if (type === 'plan') { maxStage = 0; paintFrame(); return; }
    if (!root.querySelector('#pipeline')) {
      if (live.plan && (live.state === 'running' || type === 'status')) showFrame();
      return;
    }
    if (type === 'target') { paintTarget(live.targets.get(`${data.label}\n${data.viewport}`) || data); paintCounters(); }
    if (type === 'progress') { paintProgress(); paintPipeline(); }
    if (type === 'log') appendLog(live.logs[live.logs.length - 1]);
    if (type === 'report') paintReports();
    if (['complete', 'stopped', 'failed'].includes(type)) {
      settle(type);
      if (type === 'complete') finale(data);
      if (type === 'failed') toast(data.message || 'The run failed.', 'bad');
      if (type === 'stopped') toast('Run stopped. Finished reports are kept.', '');
    }
  });
  if (live.plan && (live.state === 'running' || live.targets.size)) showFrame();
  else await paintIdle();
  return () => { clearInterval(timer); unsubscribe(); document.querySelector('.finale')?.remove(); };
}
