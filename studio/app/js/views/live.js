// Live: pipeline, page × screen matrix, counters, console, and the finale.

import { esc, icon, live, subscribe, api, toast, pathOnly, gradeLabel, duration, place, edition } from '../lib.js';
import { countUp } from '../fx.js';
import { enter, tint, token } from '../motion.js';

const STAGES = [
  ['auth', 'Prepare', 'key'],
  ['visual', 'Screenshots', 'eye'],
  ['scan', 'Visit pages', 'radar'],
  ['report', 'Check results', 'list'],
  ['audit', 'Lighthouse', 'gauge'],
  ['done', 'Done', 'check'],
];
const REPORT_STAGES = new Set(['health', 'links', 'images', 'console', 'layout', 'a11y']);
// Engine lines that repeat a report's numbers as raw JSON stay in the copied
// log but are not shown: the counters beside the log already say it.
const NOISE = /^\[QA\]\s*ℹ️?\s*Summary: \{/;
const stageIndex = (stage) => {
  if (REPORT_STAGES.has(stage)) return 3;
  const i = STAGES.findIndex(([id]) => id === stage);
  return i < 0 ? 0 : i;
};

// The counters in "Collected so far", in the order they are shown.
const COUNTERS = [['links', 'links found'], ['images', 'images found'], ['errors', 'blocking errors'], ['a11y', 'WCAG failures'], ['down', 'pages down']];
// Progress is announced to screen readers at these fractions, never per tick.
const MILESTONES = [0.25, 0.5, 0.75];

export async function render(root, _params, { setCrumbs }) {
  setCrumbs(['Live']);
  let timer = null;
  let maxStage = 0;
  // WCAG 2.2.2: everything here updates on its own for minutes, so it can be
  // paused. The scan keeps running; the store keeps collecting; Resume paints
  // the latest state in one go.
  let paused = false;
  let missed = 0;
  let announced = new Set();
  let unseenLines = 0;
  let closeFinale = null;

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
      <h1 style="font-size:22px">Nothing is running</h1>
      <p style="max-width:52ch;margin:0 auto 22px">When a scan starts, every page and screen appears here and lights up as it is inspected.</p>
      <div class="row wrap" style="justify-content:center">
        <a class="btn primary" href="#/launch">${icon('rocket')}Launch a scan</a>
        ${last ? `<a class="btn" style="max-width:100%" href="#/run/${esc(last.slug)}/${esc(last.runId)}"><span class="truncate">Last run: ${esc(last.siteName)}</span> ${icon('arrow')}</a>` : ''}
      </div></section>`;
  };

  const paintFrame = () => {
    const plan = live.plan;
    const viewports = plan.viewports || [];
    const cols = `minmax(150px, 220px) repeat(${Math.max(1, viewports.length)}, minmax(0, 1fr))`;
    root.innerHTML = `
      <section class="panel live-head">
        <div class="orbit" aria-hidden="true"><span class="spin"></span>
          <svg viewBox="0 0 120 120"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#B8571A"/><stop offset="1" stop-color="#B8571A"/></linearGradient></defs>
            <circle cx="60" cy="60" r="52" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="8"/>
            <circle id="orbit-arc" cx="60" cy="60" r="52" fill="none" stroke="url(#lg)" stroke-width="8" stroke-linecap="round" stroke-dasharray="${2 * Math.PI * 52}" stroke-dashoffset="${2 * Math.PI * 52}" style="transition:stroke-dashoffset var(--dur-ring) var(--ease-standard)"/></svg>
          <div class="pct" id="pct">0%</div></div>
        <div style="min-width:0">
          <p class="eyebrow" id="live-eyebrow">Scanning</p>
          <h1>${esc(plan.siteName || plan.slug)}</h1>
          <div class="stage-label" id="stage-label"></div>
          <p class="paused-note" id="paused-note" hidden>Updates paused. The scan keeps running in the background.</p>
        </div>
        <div class="stack" style="align-items:flex-end;gap:10px">
          <div class="timer" id="timer">0:00</div>
          <div class="row" style="gap:8px">
            <button class="btn sm ghost" id="pause-btn" aria-pressed="false" title="Stop the screen from changing while you read. The scan keeps running.">${icon('pause')}Pause updates</button>
            <button class="btn danger" id="stop-btn">${icon('stop')}Stop</button>
          </div>
        </div>
        <p class="sr-only" id="live-announce" role="status"></p>
      </section>
      <section class="panel pipeline" id="pipeline" style="margin-top:18px" aria-label="Pipeline stages"></section>
      <div class="live-grid" style="margin-top:18px">
        <section class="panel pad">
          <div class="panel-head"><h2>Pages × screens</h2><div class="grow"></div><span class="muted mono" id="matrix-count"></span></div>
          <div class="matrix">
            <div class="matrix-head" style="grid-template-columns:${cols}"><span>Page</span>${viewports.map((v) => `<span>${esc(v.label)} <span class="mono" style="letter-spacing:0;text-transform:none;color:var(--dim)">${v.width}×${v.height}</span></span>`).join('')}</div>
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
          <section class="panel pad" id="reports-panel" hidden>
            <div class="panel-head"><h2>Reports ready</h2></div>
            <div class="report-links" id="report-links"></div>
          </section>
          <details class="panel pad log-details" id="log-details">
            <summary class="panel-head"><h2>Detailed log</h2><span class="muted log-last" id="log-last"></span></summary>
            <div class="console" id="console" role="log" aria-live="off" aria-label="Detailed log" tabindex="0"></div>
            <div class="row" style="justify-content:space-between;margin-top:8px"><button class="btn sm" id="log-jump" hidden>${icon('arrow')}Jump to latest</button><span class="grow"></span><button class="btn sm ghost" id="copy-log">Copy log</button></div>
          </details>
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
    root.querySelector('#pause-btn').addEventListener('click', () => setPaused(!paused));
    const con = root.querySelector('#console');
    con.addEventListener('scroll', () => { if (atBottom(con)) { unseenLines = 0; paintJump(); } });
    root.querySelector('#log-jump').addEventListener('click', () => { con.scrollTop = con.scrollHeight; unseenLines = 0; paintJump(); con.focus(); });
    paused = false; missed = 0; announced = new Set();
    paintAll();
    clearInterval(timer);
    timer = setInterval(paintTimer, 500);
    paintTimer();
  };

  // Every live part from the store, without motion: first paint and Resume.
  const paintAll = () => {
    for (const t of live.targets.values()) paintTarget(t, false);
    const con = root.querySelector('#console');
    if (con) con.textContent = '';
    for (const l of live.logs.slice(-200)) appendLog(l, false);
    if (con) con.scrollTop = con.scrollHeight;
    unseenLines = 0; paintJump();
    paintPipeline(); paintCounters(false); paintProgress(); paintReports(); paintTimer();
  };

  const setPaused = (value) => {
    paused = value;
    const btn = root.querySelector('#pause-btn');
    if (btn) {
      btn.setAttribute('aria-pressed', String(paused));
      btn.innerHTML = paused ? `${icon('play')}Resume updates` : `${icon('pause')}Pause updates`;
    }
    const note = root.querySelector('#paused-note');
    if (note) note.hidden = !paused;
    if (!paused) {
      const n = missed;
      missed = 0;
      paintAll();
      if (n) say(`Updates resumed. ${progressSentence()}`);
    }
  };

  const say = (text) => {
    const el = root.querySelector('#live-announce');
    if (!el) return;
    el.textContent = '';
    // A fresh text node after clearing makes screen readers announce it again.
    setTimeout(() => { el.textContent = text; }, 50);
  };
  const progressSentence = () => {
    const all = [...live.targets.values()];
    const done = all.filter((x) => x.state === 'done').length;
    return all.length ? `${done} of ${all.length} page views inspected.` : '';
  };
  // Milestones only: a quarter, a half, three quarters. Finished is said by the dialog.
  const announceProgress = () => {
    const all = [...live.targets.values()];
    if (!all.length) return;
    const k = all.filter((x) => x.state === 'done').length / all.length;
    for (const m of MILESTONES) {
      if (k >= m && !announced.has(m)) { announced.add(m); say(`Scan ${Math.round(m * 100)}% done. ${progressSentence()}`); }
    }
  };

  const atBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  const paintJump = () => {
    const b = root.querySelector('#log-jump');
    if (!b) return;
    b.hidden = !unseenLines;
    if (unseenLines) b.innerHTML = `${icon('arrow')}Jump to latest (${unseenLines > 99 ? '99+' : unseenLines} new)`;
  };

  const paintTimer = () => {
    if (paused) return;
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
    // Progress in the tab title, for when QualityLens is behind another window.
    if (location.hash.startsWith('#/live')) document.title = live.state === 'running' ? `${pct}% · Live · QualityLens` : 'Live · QualityLens';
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
    // A tile can be painted again (Resume, a status refresh): a finished one
    // has no "waiting" label any more.
    const wait = tile.querySelector('.wait');
    if (wait && t.state === 'scanning') wait.textContent = 'inspecting…';
    else if (wait && t.state === 'queued') wait.textContent = 'queued';
    if (t.state === 'done') {
      wait?.remove();
      const img = tile.querySelector('img');
      if (t.thumb && img.getAttribute('src') !== t.thumb) {
        img.onload = () => tile.classList.add('has-img');
        img.src = t.thumb;
      }
      const c = t.counts || {};
      const verdictTone = { healthy: 'good', 'needs-review': 'warn', down: 'bad' }[t.verdict] || 'info';
      let state = tile.querySelector('.state');
      const fresh = !state;
      if (!state) { state = document.createElement('div'); state.className = 'state'; tile.append(state); }
      state.innerHTML = `<span class="badge ${verdictTone}"><span class="pip"></span>${t.ok === false ? esc(t.error || 'failed').slice(0, 28) : t.verdict === 'needs-review' ? 'review' : esc(t.verdict || 'done')}</span>
        <span class="counts">${c.links ? `<span title="links">${c.links}↗</span>` : ''}${c.images ? `<span title="images">${c.images}▣</span>` : ''}${c.blocking ? `<span title="errors" style="color:var(--bad)">${c.blocking}!</span>` : ''}</span>`;
      // Tiles finish in the order pages finish; each settles in as it does.
      if (animate && fresh) enter(state, { dur: '--dur-fast', rise: 4 });
    }
    const all = [...live.targets.values()];
    const count = root.querySelector('#matrix-count');
    if (count) count.textContent = `${all.filter((x) => x.state === 'done').length}/${all.length} inspected`;
  };

  // Counters keep their nodes: a value that changes swaps at once (no
  // rolling digits to wait for) and its cell gets a faint tint that fades.
  const paintCounters = (animate = true) => {
    const host = root.querySelector('#counters');
    if (!host) return;
    const totals = { links: 0, images: 0, errors: 0, a11y: 0, down: 0 };
    for (const t of live.targets.values()) {
      const c = t.counts || {};
      totals.links += c.links || 0; totals.images += c.images || 0; totals.errors += c.blocking || 0; totals.a11y += c.a11y || 0;
      if (t.verdict === 'down') totals.down += 1;
    }
    if (host.childElementCount !== COUNTERS.length) {
      host.innerHTML = COUNTERS.map(([k, l]) => `<div class="counter" data-counter="${k}"><div class="n">0</div><div class="l">${l}</div></div>`).join('');
    }
    // Counts are ink; only a count that is a problem takes the status colour.
    const problem = { errors: 'var(--bad)', a11y: 'var(--warn)', down: 'var(--bad)' };
    for (const [k] of COUNTERS) {
      const cell = host.querySelector(`[data-counter="${k}"]`);
      const n = cell.querySelector('.n');
      const v = String(totals[k]);
      n.style.color = totals[k] && problem[k] ? problem[k] : 'var(--text)';
      if (n.textContent === v) continue;
      n.textContent = v;
      if (animate) tint(cell);
    }
  };

  const paintReports = () => {
    const panel = root.querySelector('#reports-panel');
    if (!panel) return;
    const names = { qa: 'Visual', comparison: 'Visual comparison', link: 'Links', image: 'Images', console: 'Browser errors', consoleExcel: 'Errors (Excel)', layout: 'Layout', health: 'Page health', audit: 'Lighthouse', a11y: 'Accessibility' };
    const entries = Object.entries(live.reports || {}).filter(([, url]) => url);
    panel.hidden = !entries.length;
    root.querySelector('#report-links').innerHTML = entries.map(([k, url]) => `<a class="btn sm" href="${esc(url)}" target="_blank" rel="noopener">${esc(names[k] || k)} ${icon('external')}</a>`).join('');
  };

  const appendLog = (entry, scroll = true) => {
    const host = root.querySelector('#console');
    if (!host) return;
    const line = document.createElement('div');
    const text = entry.line;
    if (NOISE.test(text)) return;
    const last = root.querySelector('#log-last');
    if (last) last.textContent = text.replace(/^\[QA\]\s*/, '').replace(/^[^\p{L}\p{N}]+|[\s─]+$/gu, '');
    line.className = /⚠|fail|error/i.test(text) ? 'warn' : /✓|✅|complete|saved|ready/i.test(text) ? 'ok' : '';
    const t = new Date(entry.at || Date.now()).toLocaleTimeString([], { hour12: false });
    line.innerHTML = `<span class="t">${t}</span>${esc(text)}`;
    // Follow the log only while the reader is at its end; someone who has
    // scrolled up to read is not yanked away, and is told what arrived.
    const follow = atBottom(host);
    host.append(line);
    while (host.childElementCount > 400) host.firstElementChild.remove();
    if (!scroll) return;
    if (follow) host.scrollTop = host.scrollHeight;
    else { unseenLines += 1; paintJump(); }
    if (follow && host.closest('details')?.open) enter(line, { dur: '--dur-fast' });
  };

  const finale = (d) => {
    const score = d.score || {};
    const overlay = document.createElement('div');
    overlay.className = 'finale';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'finale-title');
    overlay.setAttribute('aria-describedby', 'finale-line');
    const total = Object.values(d.findings || {}).reduce((a, b) => a + (b || 0), 0);
    const hasScore = typeof score.score === 'number';
    overlay.innerHTML = `
      <div class="panel card">
        <p class="eyebrow">Scan complete · ${esc(duration(Date.now() - (live.startedAt || Date.now())))}</p>
        ${hasScore ? `<div class="finale-score"><b data-final="${score.score}" aria-label="Score ${score.score} of 100">${score.score}</b><span aria-hidden="true">score of 100</span></div>` : ''}
        <h2 id="finale-title" style="margin:0 0 6px;font-size:24px">${hasScore ? esc(gradeLabel(score.score)) : 'Scan complete'}</h2>
        <p class="muted" id="finale-line" style="margin:0 0 22px">${d.action === 'reference' ? 'Baseline saved.' : total ? `${total} finding${total === 1 ? '' : 's'} to review.` : 'Nothing found in the checks that ran.'}</p>
        <div class="row wrap" style="justify-content:center">
          <a class="btn primary" href="#/findings/${esc(d.slug)}/${esc(d.runId)}" data-close>${icon('list')}Open issues</a>
          <a class="btn" href="#/run/${esc(d.slug)}/${esc(d.runId)}" data-close>Summary</a>
          <button class="btn ghost" data-close>${icon('x')}Close</button>
        </div>
        <p class="finale-files">Screenshots and reports are saved on ${place()}.${edition.server ? '' : ` <button type="button" class="link-btn" id="finale-folder">${icon('folder')}Open folder</button>`}</p>
      </div>`;
    document.querySelector('.finale')?.remove();
    document.body.append(overlay);
    // Modal: the app behind is inert while it is open, Tab stays inside it,
    // and focus goes back where it was when it closes.
    const shell = document.querySelector('.shell');
    const returnTo = document.activeElement;
    shell?.setAttribute('inert', '');
    let closing = false;
    const close = (restore = true) => {
      if (closing) return;
      closing = true;
      document.removeEventListener('keydown', onKey);
      shell?.removeAttribute('inert');
      if (restore && returnTo && returnTo.isConnected && returnTo !== document.body) returnTo.focus?.();
      // Leaves faster than it came; removed whether or not the fade runs.
      overlay.classList.add('closing');
      const gone = () => overlay.remove();
      overlay.addEventListener('animationend', gone, { once: true });
      setTimeout(gone, token('--dur-fast') + 80);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      const f = [...overlay.querySelectorAll('a[href], button:not([disabled])')];
      if (!f.length) return;
      const first = f[0]; const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    closeFinale = close;
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close(!b.getAttribute('href'))));
    overlay.querySelector('#finale-folder')?.addEventListener('click', () => {
      api('/api/reveal', { method: 'POST', body: { site: d.slug, run: d.runId } }).then(() => toast('Opened in your file manager')).catch((e) => toast(e.message, 'bad'));
    });
    // The score counts up once, briefly: this dialog is a rare moment. Its
    // final value is in the markup and the label from the start.
    const num = overlay.querySelector('.finale-score b');
    if (num) { num.textContent = '0'; num.dataset.count = String(score.score); countUp(num, score.score, 400); num.setAttribute('aria-label', `Score ${score.score} of 100`); }
    overlay.querySelector('.btn.primary').focus({ preventScroll: true });
    // Say it in open issues, and what changed since the site's previous run.
    if (d.action !== 'reference' && d.slug && d.runId) {
      api(`/api/runs/${d.slug}/${d.runId}/issues`).then((r) => {
        const c = r.counts || {};
        const open = (r.issues || []).filter((i) => !i.triage || i.triage.state === 'fixing' || i.triage.state === 'ticketed');
        const minorOnly = open.length && open.every((i) => i.severity === 'minor');
        const parts = [minorOnly ? `${c.active} minor issue${c.active === 1 ? '' : 's'}, nothing urgent` : `${c.active} open issue${c.active === 1 ? '' : 's'}`];
        if (r.previousRunId) {
          if (c.fixed) parts.push(`${c.fixed} fixed`);
          if (c.new + c.regressed) parts.push(`${c.new + c.regressed} new`);
          if (!c.fixed && !(c.new + c.regressed)) parts.push('no change since the last run');
        }
        const line = overlay.querySelector('#finale-line');
        if (line) line.textContent = `${c.active ? parts.join(' · ') : r.previousRunId && c.fixed ? `Nothing open · ${c.fixed} fixed` : 'Nothing open'}.`;
      }).catch(() => {});
    }
  };

  // A finished run keeps its matrix on screen until the next one starts.
  const settle = (type) => {
    clearInterval(timer);
    paintPipeline(); paintProgress(); paintReports(); paintTimer();
    root.querySelector('#stop-btn')?.remove();
    const eyebrow = root.querySelector('#live-eyebrow');
    const label = { complete: 'Finished', stopped: 'Stopped', failed: 'Failed', success: 'Finished', issues: 'Finished', error: 'Failed', idle: 'Stopped' }[type] || 'Finished';
    if (eyebrow) eyebrow.textContent = label;
    // A failed run is explained by its log, so open it.
    if (label === 'Failed') { const det = root.querySelector('#log-details'); if (det) det.open = true; }
    root.querySelectorAll('.tile.queued .wait, .tile.scanning .wait').forEach((w) => { w.textContent = label === 'Finished' ? 'not inspected' : label.toLowerCase(); });
    root.querySelectorAll('.tile.scanning').forEach((t) => t.classList.replace('scanning', 'queued'));
    const head = root.querySelector('.live-head .stack');
    if (head && live.plan && !root.querySelector('#live-findings')) {
      head.insertAdjacentHTML('beforeend', `<a class="btn sm" id="live-findings" href="#/findings/${esc(live.plan.slug)}/${esc(live.plan.runId)}">${icon('list')}Issues so far</a>`);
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
    if (['target', 'progress', 'log', 'report'].includes(type)) {
      if (type === 'target') announceProgress();
      // Paused: the store keeps every update; Resume paints them at once.
      if (paused) { missed += 1; return; }
    }
    if (type === 'target') { paintTarget(live.targets.get(`${data.label}\n${data.viewport}`) || data); paintCounters(); }
    if (type === 'progress') { paintProgress(); paintPipeline(); }
    if (type === 'log') appendLog(live.logs[live.logs.length - 1]);
    if (type === 'report') paintReports();
    if (['complete', 'stopped', 'failed'].includes(type)) {
      // The run is over: nothing moves any more, so show its final state.
      if (paused) setPaused(false);
      root.querySelector('#pause-btn')?.remove();
      settle(type);
      if (type === 'complete') finale(data);
      if (type === 'failed') toast(data.message || 'The run failed.', 'bad');
      if (type === 'stopped') toast('Run stopped. Finished reports are kept.', '');
    }
  });
  if (live.plan && (live.state === 'running' || live.targets.size)) showFrame();
  else await paintIdle();
  return () => {
    clearInterval(timer); unsubscribe();
    if (closeFinale) closeFinale(false);
    document.querySelector('.finale')?.remove();
    document.querySelector('.shell')?.removeAttribute('inert');
  };
}
