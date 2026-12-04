// App shell: one sidebar for everything, routing, live status.

import { $, esc, icon, live, connectLive, subscribe, refreshStatus, api, toast, when, duration, tone } from './lib.js';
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
];

// Addresses that moved. Old links in PR comments, monitor alerts and
// evidence packs keep working.
const MOVED = [
  [new RegExp(`^/city/${RUN}$`), (m) => `#/map/${m[1]}/${m[2]}`],
];

const OUTCOME = { completed: ['good', 'Passed'], 'issues-found': ['warn', 'Issues found'], failed: ['bad', 'Failed'], stopped: ['muted', 'Stopped'] };

const ENGINE_NAMES = { health: 'Page health', links: 'Links', images: 'Images', console: 'Browser errors', layout: 'Layout', a11y: 'Accessibility', audit: 'Lighthouse', visual: 'Visual' };

/** The run's result in one plain sentence, from its own numbers. */
function verdict(run) {
  if (run.outcome === 'failed') return 'This run failed before it finished.';
  if (run.outcome === 'stopped') return 'This run was stopped before it finished.';
  const total = Object.values(run.findings || {}).reduce((a, b) => a + (b || 0), 0);
  if (!total) return 'No findings. Every check that ran is clean.';
  const scored = Object.entries(run.engineScores || {}).filter(([, v]) => typeof v === 'number').sort((a, b) => a[1] - b[1]);
  const worst = scored[0] && scored[0][1] < 100 ? ` ${ENGINE_NAMES[scored[0][0]] || scored[0][0]} lost the most.` : '';
  return `${total} finding${total === 1 ? '' : 's'} to review.${worst}`;
}

/** Header and tabs shared by every screen of one run; returns the body element. */
async function runShell(view, slug, runId, tab) {
  const [run, all] = await Promise.all([api(`/api/runs/${slug}/${runId}`), api('/api/runs').catch(() => [])]);
  const siblings = all.filter((r) => r.slug === slug).slice(0, 30);
  const outcome = OUTCOME[run.outcome] || ['muted', run.outcome || 'Unknown'];
  const pages = ((run.plan && run.plan.pages) || []).length;
  const screens = ((run.plan && run.plan.viewports) || []).length;
  view.innerHTML = `
    <header class="run-head ${tab === 'run' ? '' : 'compact'}">
      <div class="run-title">
        <div class="run-site"><a href="#/site/${esc(slug)}">${esc(run.siteName)}</a><span aria-hidden="true">·</span><span>${esc(outcome[1])}</span></div>
        <h1>${esc(verdict(run))}</h1>
        <div class="run-meta"><span>${esc(when(run.finishedAt))}</span><span>${esc(duration(run.durationMs))}</span><span>${pages} page${pages === 1 ? '' : 's'} × ${screens} screen${screens === 1 ? '' : 's'}</span><span class="mono">${esc(run.runId)}</span></div>
      </div>
      ${typeof run.score === 'number' ? `<div class="run-score" title="Quality score: the checks that ran, weighed together"><b>${run.score}</b><span>score of 100</span></div>` : '<div></div>'}
      <div class="run-actions">
        ${siblings.length > 1 ? `<select class="input sm" id="run-switch" aria-label="Show another run of this site">${siblings.map((r) => `<option value="${esc(r.runId)}" ${r.runId === runId ? 'selected' : ''}>${esc(when(r.finishedAt))}${typeof r.score === 'number' ? ` · ${r.score}` : ''}</option>`).join('')}</select>` : ''}
        <a class="btn sm" href="#/site/${esc(slug)}">${icon('pulse')}History</a>
        <a class="btn sm" href="/api/runs/${esc(slug)}/${esc(runId)}/pack" download>${icon('shield')}Evidence pack</a>
      </div>
    </header>
    <nav class="tabs" aria-label="Run sections">${RUN_TABS.map(([id, label]) => `<a href="#/${id}/${esc(slug)}/${esc(runId)}" ${id === tab ? 'aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>
    <div class="run-body"></div>`;
  view.querySelector('#run-switch')?.addEventListener('change', (e) => { location.hash = `#/${tab}/${slug}/${e.target.value}`; });
  return view.querySelector('.run-body');
}

let cleanup = null;
let activeId = 'overview';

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
  const view = $('#view');
  view.innerHTML = '';
  try {
    const body = match.tab ? await runShell(view, match.params.slug, match.params.runId, match.tab) : view;
    cleanup = await match.view(body, match.params, { setCrumbs, inRun: !!match.tab });
  } catch (e) {
    view.innerHTML = `<div class="panel pad empty"><h2>This page could not load</h2><p>${esc(e.message)}</p><a class="btn" href="#/">Back to Overview</a></div>`;
  }
  view.focus({ preventScroll: true });
  window.scrollTo({ top: 0 });
}

function updateChip() {
  const chip = $('#live-chip');
  const text = $('#live-chip-text');
  const map = {
    running: ['running', `Scan running · ${Math.round(live.sub && live.sub.pct > live.pct ? live.sub.pct : live.pct)}%`],
    success: ['good', 'Last scan: passed'],
    issues: ['warn', 'Last scan: issues found'],
    error: ['bad', 'Last scan failed'],
  };
  const entry = map[live.state];
  chip.hidden = !entry;
  if (!entry) return;
  chip.className = `status-chip ${entry[0]}`;
  text.textContent = entry[1];
}

$('#logo').innerHTML = `<span class="logo-mark">${icon('logo')}</span><span class="logo-word">QualityLens</span>`;
$('#top-launch').innerHTML = `${icon('rocket')}<span>New scan</span>`;
$('#top-search').innerHTML = `${icon('search')}<span>Search</span><kbd>Ctrl K</kbd>`;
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
$('#menu-btn').innerHTML = icon('menu');
$('#menu-btn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
$('#scrim').addEventListener('click', () => document.body.classList.remove('nav-open'));

connectLive();
subscribe((type, data) => {
  if (type === 'monitor-alert' && data) toast(`${data.title} — open Monitors for details.`, data.title.includes('failed') ? 'bad' : 'warn');
  updateChip();
  if (['plan', 'complete', 'stopped', 'failed', 'status'].includes(type)) renderNav();
});
refreshStatus();
window.addEventListener('hashchange', route);
route();
