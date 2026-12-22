// Command palette: Ctrl/Cmd+K (or /) anywhere. Jump to any screen, site, run,
// issue or saved setup, run an action, or ask a question about your runs.

import { api, esc, icon, when, ENGINES } from './lib.js';

let items = [];
let loadedAt = 0;
let open = false;
let lastFocus = null;
let host;

const NAV = [
  ['Overview', '#/', 'radar'], ['New scan', '#/launch', 'rocket'], ['Runs', '#/runs', 'clock'], ['Monitors', '#/monitors', 'bell'],
  ['Running scan', '#/live', 'pulse'], ['Latest issues', '#/findings', 'list'], ['Latest accessibility results', '#/accessibility', 'access'], ['Latest links', '#/map', 'graph'],
  ['Browser journeys', '#/journeys', 'journey'], ['API tests', '#/api', 'api'], ['How it works', '#/help', 'help'], ['Settings', '#/settings', 'settings'],
];

async function load() {
  if (Date.now() - loadedAt < 30000 && items.length) return;
  const base = NAV.map(([label, href, ic]) => ({ kind: 'Go to', label, href, icon: ic }));
  base.push({ kind: 'Action', label: 'Start a new scan', href: '#/launch', icon: 'rocket' });
  base.push({ kind: 'Action', label: 'Discover the pages of a site (crawl)', href: '#/launch?focus=discover', icon: 'sitemap' });
  // Make the built-in destinations usable before the slower API calls land.
  items = base;
  const [sites, runs, setups] = await Promise.all([api('/api/sites').catch(() => []), api('/api/runs').catch(() => []), api('/api/configs').catch(() => [])]);
  for (const s of sites) {
    const r = s.latest;
    base.push({ kind: 'Site', label: s.siteName, sub: `score ${r.score ?? '—'} · ${when(r.finishedAt)}`, href: `#/findings/${s.slug}/${r.runId}`, icon: 'radar' });
    base.push({ kind: 'History', label: `${s.siteName} — score history and budgets`, href: `#/site/${s.slug}`, icon: 'pulse' });
    base.push({ kind: 'Links', label: `${s.siteName} — links between pages`, href: `#/map/${s.slug}/${r.runId}`, icon: 'graph' });
  }
  for (const r of runs.slice(0, 30)) base.push({ kind: 'Run', label: `${r.siteName} · ${when(r.finishedAt)}`, sub: `score ${r.score ?? '—'} · ${r.outcome}`, href: `#/run/${r.slug}/${r.runId}`, icon: 'clock' });
  for (const c of (Array.isArray(setups) ? setups : [])) base.push({ kind: 'Setup', label: `Open setup “${c.name || c.slug}”`, href: `#/launch?setup=${encodeURIComponent(c.slug)}`, icon: 'save' });
  // Issues of each site's latest run.
  const latest = sites.slice(0, 6);
  const issueLists = await Promise.all(latest.map((s) => api(`/api/runs/${s.slug}/${s.latest.runId}/issues`).then((d) => ({ s, d })).catch(() => null)));
  for (const entry of issueLists.filter(Boolean)) {
    for (const i of entry.d.issues.slice(0, 80)) {
      base.push({ kind: 'Issue', label: i.title, sub: `${entry.s.siteName} · ${ENGINES[i.engine] ? ENGINES[i.engine].name : i.engine} · ${i.pages.length} page${i.pages.length === 1 ? '' : 's'}${i.status !== 'ongoing' ? ` · ${i.status}` : ''}`, href: `#/findings/${entry.s.slug}/${entry.d.runId}?issue=${i.fingerprint}`, icon: ENGINES[i.engine] ? ENGINES[i.engine].icon : 'list', sev: i.severity });
    }
  }
  items = base;
  loadedAt = Date.now();
}

/** Subsequence match with bonuses for word starts and contiguous runs. */
function score(text, query) {
  if (!query) return 1;
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (t.includes(q)) return 1000 - t.indexOf(q) - t.length / 100;
  let s = 0, ti = 0, streak = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return 0;
    streak = found === ti ? streak + 1 : 0;
    s += 1 + streak * 2 + (found === 0 || /[\s/·—-]/.test(t[found - 1]) ? 3 : 0);
    ti = found + 1;
  }
  return s;
}

// Ask is experimental and off unless the server was started with QL_ASK=1.
let askState = null;
export function askStatus() {
  if (!askState) askState = api('/api/ask/status').then((r) => !!(r && r.enabled)).catch(() => false);
  return askState;
}
let askOn = false;

function paint(query) {
  const list = host.querySelector('.pal-list');
  const ask = askOn && query.trim().length > 8 && /\?$|^(why|what|which|how|when|show|list|did)\b/i.test(query.trim());
  const ranked = items.map((it) => ({ it, s: Math.max(score(it.label, query), score(`${it.kind} ${it.label} ${it.sub || ''}`, query) * 0.8) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 40).map((x) => x.it);
  const rows = (ask ? [{ kind: 'Ask', label: `Ask about your runs: “${query.trim()}”`, ask: query.trim(), icon: 'spark' }] : []).concat(ranked);
  list.innerHTML = rows.length ? rows.map((it, i) => `<li role="option" class="pal-item" data-i="${i}" aria-selected="${i === 0}">
      <span class="pal-ic ${it.sev || ''}">${icon(it.icon || 'arrow')}</span>
      <span class="pal-text"><span class="pal-label">${esc(it.label)}</span>${it.sub ? `<span class="pal-sub">${esc(it.sub)}</span>` : ''}</span>
      <span class="pal-kind">${esc(it.kind)}</span></li>`).join('') : `<li class="pal-empty">Nothing matches.${askOn ? ' Ending with “?” asks the local model.' : ''}</li>`;
  list._rows = rows;
}

function choose(it) {
  if (!it) return;
  if (it.ask) { askQuestion(it.ask); return; }
  close();
  location.hash = it.href;
}

async function askQuestion(question) {
  const out = host.querySelector('.pal-answer');
  out.hidden = false;
  out.innerHTML = `<div class="pal-thinking">${icon('spark')} Reading your runs…</div>`;
  try {
    const r = await api('/api/ask', { method: 'POST', body: { question } });
    out.innerHTML = `<div class="pal-answer-text">${esc(r.answer).replace(/\n/g, '<br>')}</div>${(r.links || []).length ? `<div class="pal-links">${r.links.map((l) => `<a href="${esc(l.href)}" class="btn sm">${esc(l.label)}</a>`).join('')}</div>` : ''}<p class="muted" style="font-size:11.5px;margin:8px 0 0">${esc(r.source || '')}</p>`;
    out.querySelectorAll('a').forEach((a) => a.addEventListener('click', close));
  } catch (e) {
    out.innerHTML = `<div class="pal-answer-text" style="color:var(--warn)">${esc(e.message)}</div>`;
  }
}

function move(step) {
  const els = [...host.querySelectorAll('.pal-item')];
  if (!els.length) return;
  const i = Math.max(0, els.findIndex((e) => e.getAttribute('aria-selected') === 'true'));
  const next = (i + step + els.length) % els.length;
  els.forEach((e, k) => e.setAttribute('aria-selected', String(k === next)));
  els[next].scrollIntoView({ block: 'nearest' });
}

export async function openPalette(initial = '') {
  if (open) return;
  open = true;
  lastFocus = document.activeElement;
  // Show the palette at once. Ask is an optional extra that needs a round
  // trip; waiting for it made the button look dead when the server was busy,
  // and a hung request left `open` true with nothing on screen.
  host = document.createElement('div');
  host.className = 'palette-wrap';
  host.innerHTML = `<div class="palette" role="dialog" aria-modal="true" aria-label="Command palette">
      <div class="pal-search">${icon('search')}<input class="pal-input" placeholder="Jump to a site, run, issue or screen" aria-label="Search everything" autocomplete="off"><kbd>Esc</kbd></div>
      <div class="pal-answer" hidden></div>
      <ul class="pal-list" role="listbox"></ul>
      <div class="pal-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span></div>
    </div>`;
  document.body.append(host);
  // The palette is modal: take the page behind it out of the tab order so a
  // Tab cannot land on a control the palette is covering.
  const shell = document.querySelector('.shell');
  if (shell) shell.inert = true;
  const input = host.querySelector('.pal-input');
  input.value = initial;
  input.focus();
  // Ask is experimental and off unless the server was started with QL_ASK=1.
  askStatus().then((on) => {
    askOn = on;
    if (!on || !open) return;
    input.placeholder = 'Jump to a site, run, issue or screen — or ask a question?';
    const foot = host.querySelector('.pal-foot');
    if (foot) foot.insertAdjacentHTML('beforeend', '<span>end with <kbd>?</kbd> to ask</span>');
    paint(input.value);
  }).catch(() => {});
  host.addEventListener('mousedown', (e) => { if (e.target === host) close(); });
  host.querySelector('.pal-list').addEventListener('click', (e) => { const li = e.target.closest('.pal-item'); if (li) choose(host.querySelector('.pal-list')._rows[Number(li.dataset.i)]); });
  input.addEventListener('input', () => { host.querySelector('.pal-answer').hidden = true; paint(input.value); });
  host.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Tab') {
      // Keep focus inside the dialog. The list items are options, not tab
      // stops, so the input (and any answer links) are the cycle.
      const focusables = [...host.querySelectorAll('a[href], button, input, [tabindex]:not([tabindex="-1"])')]
        .filter((el) => el.offsetParent !== null);
      if (!focusables.length) { e.preventDefault(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const els = [...host.querySelectorAll('.pal-item')];
      const i = Math.max(0, els.findIndex((x) => x.getAttribute('aria-selected') === 'true'));
      choose((host.querySelector('.pal-list')._rows || [])[i]);
    }
  });
  // Start the lookup, paint the built-in destinations at once, then repaint
  // when sites, runs and issues arrive.
  const loading = load().catch(() => { /* built-in destinations still work */ });
  paint(initial);
  await loading;
  if (open) paint(input.value);
}

export function close() {
  if (!open) return;
  open = false;
  const shell = document.querySelector('.shell');
  if (shell) shell.inert = false;
  host.remove();
  // Return focus to where the user was before the palette opened.
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  lastFocus = null;
}

export function installPalette() {
  document.addEventListener('keydown', (e) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open ? close() : openPalette(); }
    else if (e.key === '/' && !typing && !open) { e.preventDefault(); openPalette(); }
  });
}
