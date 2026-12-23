// Shared helpers: escaping, API, formatting, icons, the live run store, toasts.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Only http(s) and same-origin paths may become a link or image source. */
export function safeUrl(value) {
  const text = String(value || '');
  return /^https?:\/\//i.test(text) || /^\/(?!\/)/.test(text) ? text : '';
}

// Screens ask for the same run several times while they open (the header, the
// tab, the chip). Answers to those reads are shared for a moment; anything
// that writes, and the end of a scan, forgets them. Callers get their own
// copy, so changing one screen's data never leaks into another.
const SHARED_MS = 4000;
const shared = new Map(); // path -> { at, text: Promise<string> }
const SHAREABLE = /^\/api\/(runs|sites)(\/|$)(?!.*\/evidence$)/;
export function forgetReads() { shared.clear(); }
async function readShared(path) {
  const now = Date.now();
  let hit = shared.get(path);
  if (!hit || now - hit.at > SHARED_MS) {
    const text = fetch(path).then(async (res) => {
      const body = await res.text();
      if (!res.ok) { let m = ''; try { m = JSON.parse(body).error; } catch (_) { /* not JSON */ } throw Object.assign(new Error(m || `Request failed (${res.status})`), { status: res.status }); }
      return body;
    });
    hit = { at: now, text };
    shared.set(path, hit);
    text.catch(() => { if (shared.get(path) === hit) shared.delete(path); });
  }
  return JSON.parse(await hit.text);
}

export async function api(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  if (method === 'GET' && !options.headers && !options.signal && SHAREABLE.test(path)) return readShared(path);
  if (method !== 'GET') forgetReads();
  const init = { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } };
  if (init.body && typeof init.body !== 'string') init.body = JSON.stringify(init.body);
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && edition.server) location.replace('/signin'); // the session ended
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status });
  if (method !== 'GET') forgetReads();
  return data;
}

// ── Platform ─────────────────────────────────────────────────────────────
export const isMac = /mac|iphone|ipad/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');
/** A shortcut as this computer writes it: keys('K') is "Ctrl K" or "⌘K". */
export const keys = (key) => (isMac ? `⌘${key === 'Enter' ? '↩' : key}` : `Ctrl ${key}`);

// ── Where the app is running ─────────────────────────────────────────────
// On your own computer (the desktop app or `node cli.js studio`) or on a
// QualityLens server that people sign in to. loadEdition() runs before the
// first screen; edition.server is null on your own computer.
export const edition = { server: null };
export async function loadEdition() {
  try {
    const res = await fetch('/api/server/session');
    if (res.status === 401) { location.replace('/signin'); return new Promise(() => {}); }
    if (res.status === 200) edition.server = await res.json();
  } catch (_) { /* own computer, or offline */ }
  document.documentElement.dataset.edition = edition.server ? 'server' : 'local';
}
/** May this person change things? Always yes on your own computer. */
export const canEdit = () => !edition.server || edition.server.role !== 'viewer';
/** "this computer" or "your QualityLens server", for sentences about where things are. */
export const place = () => (edition.server ? 'your QualityLens server' : 'this computer');

// ── Dialogs ──────────────────────────────────────────────────────────────
// In-app, not window.confirm/prompt: those are missing or bare in some
// desktop webviews, and cannot say what a button does.
function dialog({ title, body = '', field = null, action, danger = false }) {
  return new Promise((resolve) => {
    const el = document.createElement('dialog');
    el.className = 'ask';
    el.setAttribute('aria-labelledby', 'ask-title');
    el.innerHTML = `<form method="dialog">
      <h2 id="ask-title">${esc(title)}</h2>
      ${body ? `<p>${esc(body)}</p>` : ''}
      ${field ? `<label class="field"><span>${esc(field.label)}</span><input class="input" id="ask-field" value="${esc(field.value || '')}" maxlength="120" autocomplete="off"></label>` : ''}
      <div class="row ask-actions"><button class="btn" value="" type="submit" formnovalidate>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" value="ok" type="submit" id="ask-ok">${esc(action)}</button></div>
    </form>`;
    const input = el.querySelector('#ask-field');
    // Enter in the field means the action, not the first button (Cancel).
    input?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.close('ok'); } });
    el.addEventListener('close', () => {
      const ok = el.returnValue === 'ok';
      el.remove();
      resolve(field ? (ok ? input.value.trim() : null) : ok);
    });
    el.addEventListener('click', (e) => { if (e.target === el) el.close(''); });
    document.body.append(el);
    el.showModal();
    // A dangerous action is never one stray Enter away.
    if (input) { input.focus(); input.select(); } else el.querySelector(danger ? '.btn' : '#ask-ok').focus();
  });
}
export const askConfirm = (title, body, action, { danger = false } = {}) => dialog({ title, body, action, danger });
export const askText = (title, label, value, action) => dialog({ title, field: { label, value }, action });

// ── Motion preference ────────────────────────────────────────────────────
// "system" (default) follows the OS reduce-motion switch; "reduced" and
// "full" override it. The resolved state lives on <html data-motion>, which
// the CSS reads, and reducedMotion() is the one check every script uses.
const MOTION_KEY = 'ql.motion';
const osReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
const motionListeners = new Set();
export function motionPref() {
  try { const v = localStorage.getItem(MOTION_KEY); return v === 'reduced' || v === 'full' ? v : 'system'; } catch (_) { return 'system'; }
}
function applyMotion() {
  const p = motionPref();
  const reduced = p === 'reduced' || (p === 'system' && osReduce.matches);
  const was = document.documentElement.dataset.motion;
  document.documentElement.dataset.motion = reduced ? 'reduced' : 'full';
  // Switching to reduced mid-animation lands every running animation on its end state.
  if (reduced && was !== 'reduced' && document.getAnimations) {
    for (const a of document.getAnimations()) { try { a.finish(); } catch (_) { /* infinite: leave it to CSS */ } }
  }
  for (const fn of motionListeners) { try { fn(reduced); } catch (_) { /* a listener must not break others */ } }
}
export function setMotionPref(value) {
  try { if (value === 'reduced' || value === 'full') localStorage.setItem(MOTION_KEY, value); else localStorage.removeItem(MOTION_KEY); } catch (_) { /* session only */ }
  applyMotion();
}
export function onMotionChange(fn) { motionListeners.add(fn); return () => motionListeners.delete(fn); }
osReduce.addEventListener?.('change', applyMotion);
applyMotion();
export const reducedMotion = () => document.documentElement.dataset.motion === 'reduced';

export function tone(score) {
  if (score == null) return 'muted';
  if (score >= 75) return 'good';
  if (score >= 50) return 'warn';
  return 'bad';
}

export function gradeLabel(score) {
  if (score == null) return 'No data';
  if (score >= 90) return 'Excellent';
  if (score >= 75) return 'Good';
  if (score >= 50) return 'Needs work';
  return 'Critical';
}

export function duration(ms) {
  if (!ms && ms !== 0) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(s % 60).padStart(2, '0')}s`;
}

export function when(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.round(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)} h ago`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function shortUrl(url) {
  try { const u = new URL(url); return u.hostname.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname); } catch (_) { return String(url || ''); }
}

export function pathOnly(url) {
  try { const u = new URL(url); return u.pathname + u.search || '/'; } catch (_) { return String(url || ''); }
}

// ── Icons (stroke, 24 grid) ───────────────────────────────────────────────
const P = {
  logo: '<path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7a5 5 0 1 0 5 5"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><path d="M12 12l7.5-7.5"/>',
  radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l6-6"/><circle cx="12" cy="12" r="1" fill="currentColor"/>',
  rocket: '<path d="M5 15c-1.5 1.5-2 4-2 6 2 0 4.5-.5 6-2"/><path d="M9 13l2 2"/><path d="M14.5 3.5C18 3 21 6 20.5 9.5L14 16l-6-6z"/><circle cx="15" cy="9" r="1.5"/>',
  pulse: '<path d="M3 12h4l2-6 4 12 2-6h6"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  graph: '<circle cx="5" cy="6" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M7 7.5l4 8.5M17 7.5l-4 8.5M7.5 6h9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>',
  classic: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 4v5"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M13 15h4"/>',
  layout: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12"/>',
  heart: '<path d="M20.8 6.6a5 5 0 0 0-8.8-2.4 5 5 0 0 0-8.8 2.4C2.5 11 12 20 12 20s9.5-9 8.8-13.4z"/><path d="M6 11h3l1.5-2 2 4 1.5-2H18"/>',
  gauge: '<path d="M4.5 18a9 9 0 1 1 15 0"/><path d="M12 13l4-4"/><circle cx="12" cy="13" r="1.4" fill="currentColor"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  play: '<path d="M7 4l13 8-13 8z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.900 1.900 6.500 5.500M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.800c2 .7 3.200 2.500 3.500 5.200"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  alert: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>',
  save: '<path d="M5 3h11l3 3v15H5z"/><path d="M8 3v6h8M8 21v-7h8v7"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  sitemap: '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/>',
  monitor: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  tablet: '<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M11 18h2"/>',
  bell: '<path d="M6 9a6 6 0 1 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9z"/><path d="M10 19a2 2 0 0 0 4 0"/>',
  spark: '<path d="M12 2l2.2 6.8L21 11l-6.8 2.2L12 20l-2.2-6.8L3 11l6.8-2.2z"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14-5l-2 2M4 13a8 8 0 0 0 14 5l2-2"/><path d="M4 4v4h4M20 20v-4h-4"/>',
  access: '<circle cx="12" cy="4.5" r="1.8"/><path d="M5 8.5l7 1.5 7-1.5M12 10v5M9 21l3-6 3 6"/>',
  journey: '<circle cx="5" cy="6" r="2"/><circle cx="19" cy="18" r="2"/><path d="M7 6h7a3 3 0 0 1 0 6H10a3 3 0 0 0 0 6h7"/>',
  api: '<path d="M8 6l-5 6 5 6M16 6l5 6-5 6M14 4l-4 16"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h.01"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
};
/**
 * The folder a site or run is saved in, with Open folder and Copy path. Bind
 * with bindFolder(root) after the markup is in the page.
 */
export function folderRow(site, run, label = 'Saved in') {
  // On a server the folder is not on the reader's computer: nothing to open.
  if (edition.server) return '';
  return `<div class="folder-row" data-folder-site="${esc(site || '')}" data-folder-run="${esc(run || '')}">
    <span class="folder-label">${icon('folder')}${esc(label)}</span>
    <code class="folder-path" title="Folder on this computer">…</code>
    <span class="folder-actions"><button type="button" class="btn sm" data-folder-open>${icon('folder')}Open folder</button><button type="button" class="btn sm ghost" data-folder-copy aria-label="Copy folder path">${icon('copy')}</button></span>
  </div>`;
}
export function bindFolder(root) {
  root.querySelectorAll('.folder-row').forEach(async (row) => {
    const site = row.dataset.folderSite || '';
    const run = row.dataset.folderRun || '';
    const pathEl = row.querySelector('.folder-path');
    let where = '';
    try {
      const r = await api(`/api/storage?site=${encodeURIComponent(site)}&run=${encodeURIComponent(run)}`);
      where = r.folder || r.sites;
      pathEl.textContent = where;
    } catch { pathEl.textContent = 'Unavailable'; }
    row.querySelector('[data-folder-open]').addEventListener('click', async () => {
      try { await api('/api/reveal', { method: 'POST', body: { site, run } }); toast('Opened in your file manager'); } catch (e) { toast(e.message, 'bad'); }
    });
    row.querySelector('[data-folder-copy]').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(where); toast('Folder path copied'); } catch { toast('Could not copy the path', 'bad'); }
    });
  });
}

export function icon(name, extra = '') {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${P[name] || ''}</svg>`;
}

/** A theme colour (CSS custom property) for canvas drawing. */
export function themeColor(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

// `color` is a chart series colour only (history charts need one line per
// check). It is never used to decorate icons or rows: status colour belongs
// to severity alone.
export const ENGINES = {
  health:  { name: 'Page health', icon: 'heart',    color: '#1F6B3A', desc: 'Every page loads, with a heading and content.', clean: 'Every page loads, with a heading and content.' },
  links:   { name: 'Links',       icon: 'link',     color: '#3E5C76', desc: 'Dead links and links to staging or test sites.', clean: 'No dead links, and none to staging or test sites.' },
  images:  { name: 'Images',      icon: 'image',    color: '#7D8F9F', desc: 'Broken images, soft 404s and missing alt text.', clean: 'Every image loads and has alt text.' },
  console: { name: 'Browser errors', icon: 'terminal', color: '#8C3B5E', desc: 'JavaScript exceptions and failed requests.', clean: 'No JavaScript exceptions or failed requests.' },
  layout:  { name: 'Layout',      icon: 'layout',   color: '#8A5A00', desc: 'Overlaps, clipped text and elements off screen.', clean: 'No overlaps, clipped text or elements off screen.' },
  a11y:    { name: 'Accessibility', icon: 'access', color: '#2F6E6B', desc: 'WCAG 2.2 A/AA failures, mapped to success criteria.', clean: 'No WCAG 2.2 A/AA failures that a tool can detect.' },
  audit:   { name: 'Lighthouse',  icon: 'gauge',    color: '#5E5287', desc: 'Performance, accessibility, best practices and SEO.', clean: 'Performance, accessibility, best practices and SEO pass.' },
  visual:  { name: 'Visual',      icon: 'eye',      color: '#B8571A', desc: 'Pixel changes against a baseline or another site.', clean: 'Every screenshot matches its baseline.' },
};
/** Severity colours for charts and canvas, matching the CSS tokens. */
export const SEVERITY_COLORS = { critical: '#B42318', major: '#B07A10', minor: '#3E5C76', clean: '#1F6B3A' };
export const BRAND = { accent: '#B8571A', ink: '#111316', muted: '#6B6F75' };
export const ENGINE_ORDER = ['health', 'links', 'images', 'console', 'a11y', 'layout', 'audit', 'visual'];

// ── Tools (browser journeys, API tests) run on the workspace engine ───────
// Its runs belong to a project; the app finds or creates one for the address
// so people never have to manage projects by hand.
export async function ensureProject(url) {
  const target = new URL(url).href;
  const projects = await api('/api/v3/projects');
  const found = projects.find((p) => p.url === target);
  if (found) return found;
  return api('/api/v3/projects', { method: 'POST', body: { name: new URL(target).hostname.replace(/^www\./, ''), url: target } });
}

/** Poll a tool run until it leaves the queue. */
export async function waitForRun(id, onUpdate, { timeoutMs = 180000 } = {}) {
  const started = Date.now();
  for (;;) {
    const run = await api(`/api/v3/runs/${encodeURIComponent(id)}`);
    if (onUpdate) onUpdate(run);
    if (!['queued', 'running'].includes(run.status)) return run;
    if (Date.now() - started > timeoutMs) throw new Error('The run is taking longer than expected. It will appear in the history when it finishes.');
    await new Promise((r) => setTimeout(r, 1200));
  }
}

export { outcomeLabel } from './pure.js';

export const RUN_STATUS = {
  passed: ['good', 'Passed'], failed: ['bad', 'Failed'], error: ['bad', 'Error'],
  'needs-review': ['warn', 'Needs review'], queued: ['muted', 'Queued'], running: ['info', 'Running'],
};

// ── Toasts ────────────────────────────────────────────────────────────────
/**
 * A short message in the corner. action: { label, run } adds a button (Undo).
 * It stays while hovered or focused and while the window is hidden, so it is
 * never missed; at most three show at once. Returns { dismiss }.
 */
const MAX_TOASTS = 3;
export function toast(message, kind = '', { action = null, ms = 0 } = {}) {
  const host = $('#toasts');
  if (!host) return { dismiss() {} };
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  if (kind === 'bad') el.setAttribute('role', 'alert');
  const text = document.createElement('span');
  text.textContent = message;
  el.append(text);
  let left = ms || (action ? 8000 : 4200);
  let started = 0;
  let timer = 0;
  let gone = false;
  const dismiss = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVis);
    el.classList.add('leaving');
    const remove = () => el.remove();
    el.addEventListener('animationend', remove, { once: true });
    setTimeout(remove, 400);
  };
  const run = () => { if (gone) return; started = Date.now(); clearTimeout(timer); timer = setTimeout(dismiss, left); };
  const hold = () => { if (gone || !started) return; clearTimeout(timer); left = Math.max(800, left - (Date.now() - started)); started = 0; };
  const onVis = () => (document.hidden ? hold() : run());
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    // Once only: a double click must not undo twice.
    b.addEventListener('click', () => { if (gone) return; dismiss(); try { action.run(); } catch (_) { /* the action reports its own errors */ } });
    el.append(b);
  }
  el.addEventListener('mouseenter', hold);
  el.addEventListener('mouseleave', run);
  el.addEventListener('focusin', hold);
  el.addEventListener('focusout', run);
  document.addEventListener('visibilitychange', onVis);
  el._dismiss = dismiss;
  host.append(el);
  // The oldest go first when more than three are showing.
  const showing = [...host.querySelectorAll('.toast:not(.leaving)')];
  for (const old of showing.slice(0, Math.max(0, showing.length - MAX_TOASTS))) old._dismiss?.();
  if (!document.hidden) run();
  return { dismiss };
}

// ── Live run store (one EventSource for the whole app) ────────────────────
const listeners = new Set();
export const live = {
  state: 'idle',
  stage: '',
  label: '',
  pct: 0,
  plan: null,
  targets: new Map(),
  reports: {},
  findings: {},
  score: null,
  error: null,
  logs: [],
  startedAt: null,
  last: null,
  connected: false,
};
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(type, data) { for (const fn of listeners) { try { fn(type, data); } catch (e) { console.error(e); } } }

const targetKey = (t) => `${t.label}\n${t.viewport}`;

function applyStatus(status) {
  live.state = status.state === 'done' ? 'success' : status.state;
  live.stage = status.stage || '';
  live.error = status.error || null;
  live.findings = status.findings || {};
  live.reports = status.reports || {};
  live.score = status.score || null;
  live.plan = status.plan || null;
  live.targets = new Map((status.targets || []).map((t) => [targetKey(t), t]));
  if (live.plan && live.plan.startedAt) live.startedAt = new Date(live.plan.startedAt).getTime();
}

export async function refreshStatus() {
  try { applyStatus(await api('/api/status')); emit('status', live); } catch (_) { /* offline */ }
}

export function connectLive() {
  const source = new EventSource('/api/stream');
  source.addEventListener('open', () => { live.connected = true; refreshStatus(); });
  source.addEventListener('monitor-alert', (e) => { try { emit('monitor-alert', JSON.parse(e.data)); } catch (_) { /* malformed */ } });
  source.addEventListener('plan', (e) => {
    const plan = JSON.parse(e.data);
    live.plan = plan;
    live.state = 'running';
    live.targets = new Map((plan.targets || []).map((t) => [targetKey(t), t]));
    live.startedAt = Date.now();
    live.reports = {};
    live.findings = {};
    live.score = null;
    live.error = null;
    live.logs = [];
    live.pct = 2;
    live.sub = null;
    live.stage = '';
    live.label = '';
    emit('plan', plan);
  });
  source.addEventListener('progress', (e) => {
    const d = JSON.parse(e.data);
    if (d.pct != null) live.pct = d.pct;
    if (d.stage) live.stage = d.stage;
    if (d.label) live.label = d.label;
    if (d.current && d.total) {
      const span = d.phase === 'audit' ? 9 : d.phase === 'scan' ? 12 : 18;
      live.pct = Math.max(live.pct, Math.min(99, (live.pct || 0) + 0.0001));
      live.sub = { phase: d.phase, current: d.current, total: d.total, pct: Math.min(99, (d.pct ?? live.pct) + span * (d.current / d.total)) };
    }
    emit('progress', d);
  });
  source.addEventListener('target', (e) => {
    const t = JSON.parse(e.data);
    live.targets.set(targetKey(t), { ...(live.targets.get(targetKey(t)) || {}), ...t });
    emit('target', t);
  });
  source.addEventListener('log', (e) => {
    const d = JSON.parse(e.data);
    if (!d.line) return;
    live.logs.push({ at: Date.now(), line: d.line });
    if (live.logs.length > 600) live.logs.splice(0, live.logs.length - 600);
    emit('log', d);
  });
  source.addEventListener('report-ready', (e) => {
    const d = JSON.parse(e.data);
    if (d.kind && d.url) live.reports[d.kind] = d.url;
    emit('report', d);
  });
  source.addEventListener('complete', (e) => {
    const d = JSON.parse(e.data);
    live.state = d.hasFindings ? 'issues' : 'success';
    live.reports = d.reports || live.reports;
    live.findings = d.findings || {};
    live.score = d.score || null;
    live.pct = 100;
    live.last = { slug: d.slug, runId: d.runId };
    forgetReads(); // a new run exists: lists and histories read before it are out of date
    emit('complete', d);
  });
  source.addEventListener('stopped', (e) => {
    const d = JSON.parse(e.data);
    live.state = 'idle';
    live.reports = d.reports || live.reports;
    forgetReads();
    emit('stopped', d);
  });
  source.addEventListener('error', (e) => {
    if (!e.data) { live.connected = false; emit('connection', false); return; }
    const d = JSON.parse(e.data);
    live.state = 'error';
    live.error = d.message;
    live.reports = d.reports || live.reports;
    emit('failed', d);
  });
  return source;
}

/** The last two parts of a CSS selector: enough to recognise, short enough to read. */
export function shortSelector(sel) {
  const parts = String(sel || '').split(' > ');
  return parts.length > 2 ? `… ${parts.slice(-2).join(' > ')}` : String(sel || '');
}

// ── Tickets ───────────────────────────────────────────────────────────────
// An issue as Markdown for GitHub, Jira or Linear, and (when a GitHub
// repository is set in Settings) a prefilled new-issue link. Nothing is sent
// anywhere by QualityLens: the browser opens the link and you submit it.
export function ticketMarkdown(issue, f, ctx = {}) {
  const lines = [
    `**${issue.title}** (${issue.severity}, ${ENGINES[issue.engine] ? ENGINES[issue.engine].name : issue.engine})`,
    '',
    f.detail ? `${f.detail}` : '',
    '',
    ctx.advice ? `**What to do:** ${ctx.advice}` : '',
    '',
    `- Site: ${ctx.site || ''}`,
    `- Pages affected: ${issue.pages.length}${issue.pages.length ? ` — ${issue.pages.slice(0, 10).join(', ')}${issue.pages.length > 10 ? ', …' : ''}` : ''}`,
    issue.devices.length ? `- Screens: ${issue.devices.join(', ')}` : '',
    f.where ? `- Where: \`${f.where}\`` : '',
    f.target ? `- Target: ${f.target}` : '',
    f.helpUrl ? `- Guidance: ${f.helpUrl}` : '',
    `- First seen: run ${issue.firstSeen}${issue.seenInRuns > 1 ? ` (in ${issue.seenInRuns} runs)` : ''}`,
    `- Found by QualityLens run ${ctx.runId || ''}${ctx.chain ? `, evidence chain ${String(ctx.chain).slice(0, 16)}…` : ''}`,
    `- Issue fingerprint: ${issue.fingerprint}`,
  ];
  return lines.filter((l, i, a) => l !== '' || (a[i - 1] !== '' && i > 0)).join('\n').trim();
}

export function ticketRepo() {
  try { return localStorage.getItem('ql.ticketRepo') || ''; } catch (_) { return ''; }
}

export function ticketUrl(issue, f) {
  const repo = ticketRepo();
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(repo)) return '';
  const body = ticketMarkdown(issue, f).slice(0, 6000);
  return `${repo.replace(/\/$/, '')}/issues/new?title=${encodeURIComponent(issue.title.slice(0, 120))}&body=${encodeURIComponent(body)}`;
}
