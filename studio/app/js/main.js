// App shell: one sidebar for everything, routing, live status.

import { $, esc, icon, live, connectLive, subscribe, refreshStatus, api, toast, when, duration, tone, outcomeLabel, keys, loadEdition, edition } from './lib.js';
import * as command from './views/command.js';
import * as launch from './views/launch.js';
import * as liveView from './views/live.js';
import * as findings from './views/findings.js';
import * as sitemap from './views/sitemap.js';
import * as runs from './views/runs.js';
import * as accessibility from './views/accessibility.js';
import { journeys, apiTests } from './views/tools.js';
import { settings, help } from './views/settings.js';
import * as changes from './views/changes.js';
import * as replay from './views/replay.js';
import * as siteView from './views/site.js';
import * as monitorsView from './views/monitors.js';
import { installPalette, openPalette, askStatus } from './palette.js';
import { enter } from './motion.js';
import { people, activity } from './views/people.js';

// The menu holds places, not tools: results live inside a run, reached from
// Overview or Runs. Order follows the job: look, start a scan, look back.
const NAV = [
  { id: 'overview', href: '#/', label: 'Overview', icon: 'radar' },
  { id: 'launch', href: '#/launch', label: 'New scan', icon: 'rocket' },
  { id: 'runs', href: '#/runs', label: 'Runs', icon: 'clock' },
  { id: 'monitors', href: '#/monitors', label: 'Monitors', icon: 'bell' },
  { group: 'More tests' },
  { id: 'journeys', href: '#/journeys', label: 'Browser journeys', icon: 'journey' },
  { id: 'api', href: '#/api', label: 'API tests', icon: 'api' },
  { group: 'Help' },
  { id: 'help', href: '#/help', label: 'How it works', icon: 'help' },
  { id: 'settings', href: '#/settings', label: 'Settings', icon: 'settings' },
];

// One run, one page: a shared header and these tabs.
const RUN_TABS = [
  ['run', 'Summary'],
  ['findings', 'Issues'],
  ['changes', 'Visual changes'],
  ['accessibility', 'Accessibility'],
  ['map', 'Links'],
];

const RUN = '([\\w-]+)\\/([\\d-]+)';
// [pattern, menu item, view, kind, run tab]
const ROUTES = [
  ['^/?$', 'overview', command.render],
  ['^/launch$', 'launch', launch.render],
  ['^/live$', 'runs', liveView.render],
  ['^/runs$', 'runs', runs.render],
  [`^/run/${RUN}$`, 'runs', runs.render, true, 'run'],
  ['^/findings$', 'runs', findings.render, 'latest'],
  [`^/findings/${RUN}$`, 'runs', findings.render, true, 'findings'],
  ['^/map$', 'runs', sitemap.render, 'latest'],
  [`^/map/${RUN}$`, 'runs', sitemap.render, true, 'map'],
  [`^/changes/${RUN}$`, 'runs', changes.render, true, 'changes'],
  [`^/page/${RUN}$`, 'runs', replay.render, true, 'run'],
  ['^/site/([\\w-]+)$', 'runs', siteView.render, 'site'],
  ['^/accessibility$', 'runs', accessibility.render, 'latest'],
  [`^/accessibility/${RUN}$`, 'runs', accessibility.render, true, 'accessibility'],
  ['^/monitors$', 'monitors', monitorsView.render],
  ['^/journeys$', 'journeys', journeys],
  ['^/api$', 'api', apiTests],
  ['^/settings$', 'settings', settings],
  ['^/help$', 'help', help],
  ['^/people$', 'people', (...a) => (edition.server ? people(...a) : settings(...a))],
  ['^/activity$', 'activity', (...a) => (edition.server ? activity(...a) : settings(...a))],
];

// Addresses that moved. Old links in PR comments, monitor alerts and
// evidence packs keep working.
const MOVED = [
  [new RegExp(`^/city/${RUN}$`), (m) => `#/map/${m[1]}/${m[2]}`],
];


const ENGINE_NAMES = { health: 'Page health', links: 'Links', images: 'Images', console: 'Browser errors', layout: 'Layout', a11y: 'Accessibility', audit: 'Lighthouse', visual: 'Visual' };

const SEV_RANK = { critical: 0, major: 1, minor: 2 };
// Open as the server counts it (counts.active): untriaged, ticketed or being fixed.
const isOpen = (i) => !i.triage || i.triage.state === 'fixing' || i.triage.state === 'ticketed';

/**
 * The run's result in one plain sentence, counted in the same unit as the
 * Issues tab (open issues), and naming where to start: the check holding the
 * most severe open issue, ties broken by that check's score.
 */
function verdict(run, issues) {
  if (run.outcome === 'failed') return 'This run failed before it finished.';
  if (run.outcome === 'stopped') return 'This run was stopped before it finished.';
  if (!issues) {
    const total = Object.values(run.findings || {}).reduce((a, b) => a + (b || 0), 0);
    return total ? `${total} finding${total === 1 ? '' : 's'} to review.` : 'No findings. Every check that ran is clean.';
  }
  const open = issues.filter(isOpen);
  if (!open.length) return issues.length ? 'Nothing left open. Every issue is triaged.' : 'Nothing to fix. Every check that ran is clean.';
  const critical = open.filter((i) => i.severity === 'critical').length;
  // Only minor issues: say so calmly, and point at all of them rather than one check.
  if (!critical && !open.some((i) => i.severity === 'major')) return { text: `Looks good: ${open.length} minor issue${open.length === 1 ? '' : 's'} left.`, start: null };
  const scores = run.engineScores || {};
  const first = [...open].sort((a, b) => (SEV_RANK[a.severity] ?? 3) - (SEV_RANK[b.severity] ?? 3) || (scores[a.engine] ?? 100) - (scores[b.engine] ?? 100))[0];
  return { text: `${open.length} open issue${open.length === 1 ? '' : 's'}${critical ? `, ${critical} critical` : ''}.`, start: first.engine };
}

/** The verdict as heading HTML; "Start with X" opens the Issues tab on that check. */
function verdictHtml(run, issues, slug, runId) {
  const v = verdict(run, issues);
  if (typeof v === 'string') return esc(v);
  if (!v.start) return `${esc(v.text)} <a class="verdict-start" href="#/findings/${esc(slug)}/${esc(runId)}">Review them.</a>`;
  return `${esc(v.text)} <a class="verdict-start" href="#/findings/${esc(slug)}/${esc(runId)}?engine=${esc(v.start)}">Start with ${esc(ENGINE_NAMES[v.start] || v.start)}.</a>`;
}

/** Header and tabs shared by every screen of one run; returns the body element. */
async function runShell(view, slug, runId, tab) {
  const [run, all, issueData] = await Promise.all([api(`/api/runs/${slug}/${runId}`), api('/api/runs').catch(() => []), api(`/api/runs/${slug}/${runId}/issues`).catch(() => null)]);
  const siblings = all.filter((r) => r.slug === slug).slice(0, 30);
  const counts = issueData && issueData.issues ? issueData.issues.filter(isOpen).reduce((c, i) => { c[i.severity] = (c[i.severity] || 0) + 1; return c; }, {}) : null;
  const outcome = outcomeLabel(run.outcome, counts);
  const pages = ((run.plan && run.plan.pages) || []).length;
  const screens = ((run.plan && run.plan.viewports) || []).length;
  view.innerHTML = `
    <header class="run-head ${tab === 'run' ? '' : 'compact'}">
      <div class="run-title">
        <div class="run-site"><a href="#/site/${esc(slug)}">${esc(run.siteName)}</a><span aria-hidden="true">·</span><span>${esc(outcome[1])}</span></div>
        <h1>${verdictHtml(run, issueData && issueData.issues, slug, runId)}</h1>
        <div class="run-meta"><span>${esc(when(run.finishedAt))}</span><span>${esc(duration(run.durationMs))}</span><span>${pages} page${pages === 1 ? '' : 's'} × ${screens} screen${screens === 1 ? '' : 's'}</span><span class="mono" title="Run ID: the name of this run's folder">Run ${esc(run.runId)}</span></div>
      </div>
      ${typeof run.score === 'number' ? `<div class="run-score" title="Quality score: the checks that ran, weighed together"><b>${run.score}</b><span>score of 100</span></div>` : '<div></div>'}
      <div class="run-actions">
        ${siblings.length > 1 ? `<select class="input sm" id="run-switch" aria-label="Show another run of this site">${siblings.map((r) => `<option value="${esc(r.runId)}" ${r.runId === runId ? 'selected' : ''}>${esc(when(r.finishedAt))}${typeof r.score === 'number' ? ` · ${r.score}` : ''}</option>`).join('')}</select>` : ''}
        <a class="btn sm primary" href="#/launch?again=${esc(slug)}/${esc(runId)}" title="Open a new scan with the same pages, screens and checks">${icon('refresh')}Run again</a>
        <a class="btn sm" href="#/site/${esc(slug)}">${icon('pulse')}History</a>
        <a class="btn sm" href="/api/runs/${esc(slug)}/${esc(runId)}/pack" download>${icon('shield')}Evidence pack</a>
      </div>
    </header>
    <nav class="tabs" aria-label="Run sections">${RUN_TABS.map(([id, label]) => `<a href="#/${id}/${esc(slug)}/${esc(runId)}" ${id === tab ? 'aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>
    <div class="run-body"></div>`;
  // On a phone the tab strip scrolls; keep the tab you are on visible.
  const currentTab = view.querySelector('.tabs [aria-current="page"]');
  if (currentTab) currentTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  view.querySelector('#run-switch')?.addEventListener('change', (e) => { location.hash = `#/${tab}/${slug}/${e.target.value}`; });
  return view.querySelector('.run-body');
}

let cleanup = null;
let activeId = 'overview';
// Moving between pages fades the content in (120ms, opacity only; the menu
// and top bar stay still). Not for tabs inside one run, not for a page
// re-rendering itself, and not when the move came from the keyboard: those
// happen many times in a row and should feel instant. A View Transition was
// considered, but views fetch their data inside the update, and a transition
// freezes the page until that resolves.
let lastPage = '';
let routeGen = 0;
let keyboardNav = false;
window.addEventListener('keydown', (e) => { if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) keyboardNav = true; }, true);
window.addEventListener('pointerdown', () => { keyboardNav = false; }, true);

function renderNav() {
  $('#nav-links').innerHTML = NAV.map((n) => (n.group
    ? `<div class="nav-group">${esc(n.group)}</div>`
    : `<a class="nav" href="${n.href}" ${n.id === activeId ? 'aria-current="page"' : ''}>
        ${icon(n.icon)}<span>${esc(n.label)}</span>${n.id === 'runs' && live.state === 'running' ? '<i class="live-dot" aria-label="scan running"></i>' : ''}
      </a>`)).join('');
}

export function setCrumbs(parts) {
  $('#crumbs').innerHTML = parts.map((p, i) => (i === parts.length - 1 ? `<strong>${esc(p)}</strong>` : `<span>${esc(p)}</span><span aria-hidden="true">/</span>`)).join('');
  document.title = `${parts[parts.length - 1]} · QualityLens`;
}

async function route() {
  const raw = location.hash || '#/';
  // Addresses from the previous workspace (#overview, #visual-results…) land here.
  if (/^#[a-z]/i.test(raw)) {
    const legacy = { overview: '#/', runs: '#/runs', accessibility: '#/accessibility', automation: '#/journeys', api: '#/api', settings: '#/settings', ai: '#/settings' };
    location.replace(legacy[raw.slice(1).split('-')[0]] || '#/runs');
    return;
  }
  const [path, queryString] = raw.slice(1).split('?');
  for (const [re, to] of MOVED) { const m = path.match(re); if (m) { location.replace(to(m)); return; } }
  let match = null;
  for (const [pattern, id, view, kind, tab] of ROUTES) {
    const m = path.match(new RegExp(pattern));
    if (m) { match = { id, view, kind, tab, params: { slug: kind === true || kind === 'site' ? m[1] : undefined, runId: kind === true ? m[2] : undefined, query: new URLSearchParams(queryString || '') } }; break; }
  }
  if (!match) { location.replace('#/'); return; }

  // Findings and the site map open the most recent run when none is named.
  if (match.kind === 'latest') {
    try {
      const all = await api('/api/runs');
      const latest = all.find((r) => r.outcome !== 'stopped' && r.outcome !== 'failed') || all[0];
      const name = path.replace(/^\/+/, '');
      if (latest) { location.replace(`#/${name}/${latest.slug}/${latest.runId}`); return; }
    } catch (_) { /* render the empty state */ }
  }

  if (typeof cleanup === 'function') cleanup();
  cleanup = null;
  activeId = match.id;
  renderNav();
  document.body.classList.remove('nav-open');
  // New scan has its own Launch button; two primaries would compete.
  $('#top-launch').hidden = match.id === 'launch';
  const view = $('#view');
  const page = match.tab ? `run:${match.params.slug}/${match.params.runId}` : `${match.id}:${match.params.slug || ''}`;
  const fade = !!lastPage && page !== lastPage && !keyboardNav;
  lastPage = page;
  // Each navigation renders into its own container. If another starts while
  // this one is still loading, this one keeps writing into a container that
  // is no longer on the page, cannot set the title, and is cleaned up: a
  // slow page can never paint over the page that replaced it.
  const gen = ++routeGen;
  const current = () => gen === routeGen;
  const host = document.createElement('div');
  host.className = 'route-host';
  view.replaceChildren(host);
  const crumbs = (parts) => { if (current()) setCrumbs(parts); };
  try {
    const body = match.tab ? await runShell(host, match.params.slug, match.params.runId, match.tab) : host;
    if (!current()) return;
    const done = await match.view(body, match.params, { setCrumbs: crumbs, inRun: !!match.tab });
    if (!current()) { if (typeof done === 'function') done(); return; }
    cleanup = done;
  } catch (e) {
    if (!current()) return;
    host.innerHTML = `<div class="panel pad empty"><h2>This page could not load</h2><p>${esc(e.message)}</p><a class="btn" href="#/">Back to Overview</a></div>`;
  }
  view.focus({ preventScroll: true });
  window.scrollTo({ top: 0 });
  if (fade) enter(view, { dur: '--dur-fast' });
}

// The last scan's open issues by severity, fetched once per run for the chip.
const chipCounts = { key: '', counts: null };
function updateChip() {
  const chip = $('#live-chip');
  const text = $('#live-chip-text');
  const key = live.plan && live.plan.slug && live.plan.runId ? `${live.plan.slug}/${live.plan.runId}` : '';
  if (live.state === 'issues' && key && chipCounts.key !== key) {
    chipCounts.key = key; chipCounts.counts = null;
    api(`/api/runs/${key}/issues`).then((r) => {
      chipCounts.counts = (r.issues || []).filter(isOpen).reduce((c, i) => { c[i.severity] = (c[i.severity] || 0) + 1; return c; }, {});
      updateChip();
    }).catch(() => {});
  }
  const calm = live.state === 'issues' && chipCounts.key === key && outcomeLabel('issues-found', chipCounts.counts)[0] === 'good';
  const map = {
    running: ['running', `Scan running · ${Math.round(live.sub && live.sub.pct > live.pct ? live.sub.pct : live.pct)}%`],
    success: ['good', 'Last scan: passed'],
    issues: calm ? ['good', `Last scan: ${outcomeLabel('issues-found', chipCounts.counts)[1].toLowerCase()}`] : ['warn', 'Last scan: issues found'],
    error: ['bad', 'Last scan failed'],
  };
  const entry = map[live.state];
  chip.hidden = !entry;
  if (!entry) return;
  chip.className = `status-chip ${entry[0]}`;
  text.textContent = entry[1];
  chip.title = entry[1];
}

$('#logo').innerHTML = `<span class="logo-mark">${icon('logo')}</span><span class="logo-word">QualityLens</span>`;
$('#top-launch').innerHTML = `${icon('rocket')}<span>New scan</span>`;
$('#top-search').innerHTML = `${icon('search')}<span>Search</span><kbd>${keys('K')}</kbd>`;
askStatus().then((on) => { if (on) $('#top-search span').textContent = 'Search or ask'; });
$('#top-search').addEventListener('click', () => openPalette());
installPalette();
// Theme: system → light → dark → system.
const THEMES = ['system', 'light', 'dark'];
function paintTheme() {
  let t = 'system';
  try { t = localStorage.getItem('ql.theme') || 'system'; } catch (_) { /* ignore */ }
  if (t === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t);
  const btn = $('#theme-btn');
  btn.innerHTML = icon(t === 'dark' ? 'moon' : t === 'light' ? 'sun' : 'monitor');
  btn.setAttribute('aria-label', `Theme: ${t}. Change theme`);
  btn.title = `Theme: ${t}`;
}
$('#theme-btn').addEventListener('click', () => {
  let t = 'system';
  try { t = localStorage.getItem('ql.theme') || 'system'; } catch (_) { /* ignore */ }
  const next = THEMES[(THEMES.indexOf(t) + 1) % THEMES.length];
  try { localStorage.setItem('ql.theme', next); } catch (_) { /* ignore */ }
  paintTheme();
});
paintTheme();
const menuBtn = $('#menu-btn');
menuBtn.innerHTML = icon('menu');
const setNav = (open) => {
  document.body.classList.toggle('nav-open', open);
  menuBtn.setAttribute('aria-expanded', String(open));
  menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
};
menuBtn.addEventListener('click', () => setNav(!document.body.classList.contains('nav-open')));
$('#scrim').addEventListener('click', () => setNav(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('nav-open')) setNav(false);
});
// Choosing a destination closes the drawer, so the page it opens is usable.
$('#nav-links').addEventListener('click', (e) => { if (e.target.closest('a')) setNav(false); });
setNav(false);

// Signed in to a server: who you are, and the way out.
await loadEdition();
if (edition.server) {
  const me = edition.server;
  if (me.role === 'admin') NAV.push({ group: 'Workspace' }, { id: 'people', href: '#/people', label: 'People', icon: 'people' }, { id: 'activity', href: '#/activity', label: 'Activity', icon: 'list' });
  if (me.role === 'viewer') $('#top-launch').hidden = true;
  const box = document.createElement('details');
  box.className = 'account';
  box.innerHTML = `<summary aria-label="Your account: ${esc(me.email)}">${esc(me.email.slice(0, 1).toUpperCase())}</summary>
    <div class="account-menu"><strong>${esc(me.email)}</strong><span class="muted">${esc({ admin: 'Administrator', member: 'Member', viewer: 'Viewer' }[me.role] || me.role)} · ${esc(me.workspaceName || me.workspace)}</span>
    <button class="btn sm" id="sign-out">Sign out</button></div>`;
  $('.topbar').append(box);
  box.querySelector('#sign-out').addEventListener('click', async () => {
    try { await fetch('/api/server/session', { method: 'DELETE' }); } catch (_) { /* leaving anyway */ }
    location.replace('/signin');
  });
  document.addEventListener('click', (e) => { if (box.open && !box.contains(e.target)) box.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') box.open = false; });
}

connectLive();
subscribe((type, data) => {
  if (type === 'monitor-alert' && data) toast(`${data.title} — open Monitors for details.`, data.title.includes('failed') ? 'bad' : 'warn');
  updateChip();
  if (['plan', 'complete', 'stopped', 'failed', 'status'].includes(type)) renderNav();
});
refreshStatus();
window.addEventListener('hashchange', route);
route();
