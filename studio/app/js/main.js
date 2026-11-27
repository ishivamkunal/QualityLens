// App shell: one sidebar for everything, routing, live status.

import { $, esc, icon, live, connectLive, subscribe, refreshStatus, api, toast } from './lib.js';
import { startBackground } from './fx.js';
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
import * as city from './views/city.js';
import * as monitorsView from './views/monitors.js';
import { installPalette, openPalette } from './palette.js';

// The whole product in one menu. Order follows the usual job:
// start a scan, watch it, read the results, then the deeper tools.
const NAV = [
  { group: 'Website quality' },
  { id: 'overview', href: '#/', label: 'Overview', icon: 'radar' },
  { id: 'launch', href: '#/launch', label: 'New scan', icon: 'rocket' },
  { id: 'live', href: '#/live', label: 'Live', icon: 'pulse' },
  { id: 'findings', href: '#/findings', label: 'Findings', icon: 'list' },
  { id: 'accessibility', href: '#/accessibility', label: 'Accessibility', icon: 'access' },
  { id: 'map', href: '#/map', label: 'Site map', icon: 'graph' },
  { id: 'runs', href: '#/runs', label: 'Runs', icon: 'clock' },
  { id: 'monitors', href: '#/monitors', label: 'Monitors', icon: 'state' },
  { group: 'Tools' },
  { id: 'journeys', href: '#/journeys', label: 'Browser journeys', icon: 'journey' },
  { id: 'api', href: '#/api', label: 'API tests', icon: 'api' },
  { group: 'Help' },
  { id: 'help', href: '#/help', label: 'How it works', icon: 'help' },
  { id: 'settings', href: '#/settings', label: 'Settings', icon: 'settings' },
];

const RUN = '([\\w-]+)\\/([\\d-]+)';
const ROUTES = [
  ['^/?$', 'overview', command.render],
  ['^/launch$', 'launch', launch.render],
  ['^/live$', 'live', liveView.render],
  ['^/runs$', 'runs', runs.render],
  [`^/run/${RUN}$`, 'runs', runs.render, true],
  ['^/findings$', 'findings', findings.render, 'latest'],
  [`^/findings/${RUN}$`, 'findings', findings.render, true],
  ['^/map$', 'map', sitemap.render, 'latest'],
  [`^/map/${RUN}$`, 'map', sitemap.render, true],
  [`^/changes/${RUN}$`, 'findings', changes.render, true],
  [`^/page/${RUN}$`, 'runs', replay.render, true],
  [`^/city/${RUN}$`, 'map', city.render, true],
  ['^/site/([\\w-]+)$', 'runs', siteView.render, 'site'],
  ['^/accessibility$', 'accessibility', accessibility.render],
  [`^/accessibility/${RUN}$`, 'accessibility', accessibility.render, true],
  ['^/monitors$', 'monitors', monitorsView.render],
  ['^/journeys$', 'journeys', journeys],
  ['^/api$', 'api', apiTests],
  ['^/settings$', 'settings', settings],
  ['^/help$', 'help', help],
];

let cleanup = null;
let activeId = 'overview';

function renderNav() {
  $('#nav-links').innerHTML = NAV.map((n) => (n.group
    ? `<div class="nav-group">${esc(n.group)}</div>`
    : `<a class="nav" href="${n.href}" ${n.id === activeId ? 'aria-current="page"' : ''}>
        ${icon(n.icon)}<span>${esc(n.label)}</span>${n.id === 'live' && live.state === 'running' ? '<i class="live-dot" aria-label="scan running"></i>' : ''}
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
  let match = null;
  for (const [pattern, id, view, kind] of ROUTES) {
    const m = path.match(new RegExp(pattern));
    if (m) { match = { id, view, kind, params: { slug: kind === true || kind === 'site' ? m[1] : undefined, runId: kind === true ? m[2] : undefined, query: new URLSearchParams(queryString || '') } }; break; }
  }
  if (!match) { location.replace('#/'); return; }

  // Findings and the site map open the most recent run when none is named.
  if (match.kind === 'latest') {
    try {
      const all = await api('/api/runs');
      const latest = all.find((r) => r.outcome !== 'stopped' && r.outcome !== 'failed') || all[0];
      if (latest) { location.replace(`#/${match.id}/${latest.slug}/${latest.runId}`); return; }
    } catch (_) { /* render the empty state */ }
  }

  if (typeof cleanup === 'function') cleanup();
  cleanup = null;
  activeId = match.id;
  renderNav();
  document.body.classList.remove('nav-open');
  const view = $('#view');
  view.innerHTML = '';
  view.style.animation = 'none';
  void view.offsetWidth;
  view.style.animation = '';
  try {
    cleanup = await match.view(view, match.params, { setCrumbs });
  } catch (e) {
    view.innerHTML = `<div class="panel pad empty"><div class="orb"></div><h3>This page could not load</h3><p>${esc(e.message)}</p><a class="btn" href="#/">Back to Overview</a></div>`;
  }
  view.focus({ preventScroll: true });
  window.scrollTo({ top: 0 });
}

function updateChip() {
  const chip = $('#live-chip');
  const text = $('#live-chip-text');
  const map = {
    running: ['running', `Scan running · ${Math.round(live.sub && live.sub.pct > live.pct ? live.sub.pct : live.pct)}%`],
    success: ['good', 'Last scan: clean'],
    issues: ['warn', 'Last scan: findings'],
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
$('#top-search').innerHTML = `${icon('search')}<span>Search or ask</span><kbd>Ctrl K</kbd>`;
$('#top-search').addEventListener('click', () => openPalette());
installPalette();
$('#menu-btn').innerHTML = icon('menu');
$('#menu-btn').addEventListener('click', () => document.body.classList.toggle('nav-open'));
$('#scrim').addEventListener('click', () => document.body.classList.remove('nav-open'));

startBackground($('#fx-bg'));
connectLive();
subscribe((type, data) => {
  if (type === 'monitor-alert' && data) toast(`${data.title} — open Monitors for details.`, data.title.includes('failed') ? 'bad' : 'warn');
  updateChip();
  if (['plan', 'complete', 'stopped', 'failed', 'status'].includes(type)) renderNav();
});
refreshStatus();
window.addEventListener('hashchange', route);
route();
