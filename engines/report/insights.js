'use strict';

/**
 * engines/report/insights.js
 *
 * Turns the files a run leaves behind into the three things the app shows:
 *
 *   buildFindings(runDir)  every problem from every engine in one shape
 *   scoreRun(runDir)       one 0–100 quality score plus a score per engine
 *   buildGraph(runDir)     pages and the links between them, for the site map
 *
 * Everything here is read-only and tolerant of missing files: an engine that
 * did not run simply contributes nothing.
 */

const fs = require('fs');
const path = require('path');
const { PROJECT_ROOT: PROJECT_ROOT_FOR_APPROVAL } = require('../../src/utils/project-paths');
const { explain, mapsFor, bestElement } = require('./root-cause');
const { fixFor } = require('./fixes');

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
};

const readDir = (dir) => {
  try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => readJson(path.join(dir, f))).filter(Boolean); }
  catch (_) { return []; }
};

const CC_SLD = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'me']);
function registrableDomain(host) {
  const parts = String(host || '').toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  const last = parts[parts.length - 1];
  if (last.length === 2 && CC_SLD.has(parts[parts.length - 2])) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (_) { return ''; } };
const pathOf = (url) => { try { const u = new URL(url); return (u.pathname || '/') + (u.search || ''); } catch (_) { return url; } };

/** Same file name rule as the scan runner. */
function thumbName(label, viewport) {
  const base = String(label || 'page').replace(/[^a-z0-9-]/gi, '_').slice(0, 90);
  const vp = String(viewport || 'viewport').replace(/[^a-z0-9-]/gi, '_').slice(0, 40);
  return `${base}__${vp}.jpg`;
}

/** Context shared by every builder: the plan, page labels, thumbnails. */
/**
 * The page × screen plan of a run. Runs from before run-plan.json existed
 * get one rebuilt from whatever the engines left behind.
 */
function readPlan(runDir) {
  const stored = readJson(path.join(runDir, 'run-plan.json'));
  if (stored && Array.isArray(stored.pages)) return stored;
  const pages = new Map();
  const viewports = new Set();
  const add = (url, label, viewport) => {
    if (viewport) viewports.add(viewport);
    if (!url) return;
    const key = String(url).split('#')[0].replace(/\/$/, '');
    const existing = pages.get(key);
    if (!existing) pages.set(key, { label: label || url, url });
    else if (label && existing.label === existing.url) existing.label = label;
  };
  const health = readJson(path.join(runDir, 'health-results.json'));
  for (const p of (health && health.pages) || []) for (const c of p.checks || []) add(p.pageUrl, p.pageLabel, c.viewport);
  for (const file of ['link-data', 'image-data', 'console-data', 'a11y-data']) {
    for (const d of readDir(path.join(runDir, file))) add(d.requestedUrl || d.pageUrl, d.pageLabel && d.pageLabel.replace(/ \([^)]*\)$/, ''), d.viewport);
  }
  const links = readJson(path.join(runDir, 'link-results.json'));
  for (const p of (links && links.pages) || []) { add(p.pageUrl, p.pageLabel); (p.devices || []).forEach((d) => viewports.add(d)); }
  for (const d of readDir(path.join(runDir, 'layout-data'))) add(d.url, d.scenarioLabel, d.device);
  const audit = readJson(path.join(runDir, 'audit-results.json'));
  for (const r of (audit && audit.results) || []) add(r.url, '');
  return { pages: [...pages.values()], viewports: [...viewports].map((label) => ({ label })), rebuilt: true };
}

function runContext(runDir, serveBase) {
  const plan = readPlan(runDir);
  const pages = Array.isArray(plan.pages) ? plan.pages : [];
  const viewports = Array.isArray(plan.viewports) ? plan.viewports : [];
  const labelByUrl = new Map();
  for (const p of pages) {
    labelByUrl.set(p.url, p.label);
    labelByUrl.set(String(p.url).replace(/\/$/, ''), p.label);
  }
  const thumbDir = path.join(runDir, 'scan-thumbs');
  const thumb = (label, viewport) => {
    if (!label) return null;
    const preferred = viewport ? [viewport] : viewports.map((v) => v.label || v);
    for (const vp of preferred) {
      const name = thumbName(label, vp);
      if (fs.existsSync(path.join(thumbDir, name))) return `${serveBase}/scan-thumbs/${encodeURIComponent(name)}`;
    }
    return null;
  };
  const labelFor = (url) => labelByUrl.get(url) || labelByUrl.get(String(url || '').replace(/\/$/, '')) || '';
  return { plan, pages, viewports, thumb, labelFor, serveBase };
}

// ── Findings ────────────────────────────────────────────────────────────────

const SEVERITY_RANK = { critical: 0, major: 1, minor: 2 };

/**
 * Sitewide changes: a visual finding joins the group of its cause that is
 * shared by the most other screenshots ("the header changed on 30 pages").
 * Causes in areas the flake check saw moving are instability, not change.
 * Mutates the findings (kind, changeGroup, groupCause). Exported so the
 * validation harness measures this exact code.
 */
function groupVisualChanges(visualFindings) {
  for (const f of visualFindings) {
    if (!f.flake || f.flake.stable || f.flake.status === 'unknown') continue;
    const moving = new Set(f.flake.selectors || []);
    for (const c of f.causes) if (moving.has(c.selector) && c.kind !== 'shift') { c.kind = 'flaky'; c.summary = `unstable — ${c.summary}`; }
  }
  const shared = new Map();
  // A generic "looks different" says nothing specific, so it never makes two
  // pages "the same change" (validation: noise grouped unrelated pages).
  const groupable = (c) => c.kind !== 'masked' && c.kind !== 'shifted' && c.kind !== 'flaky' && !/^looks different/.test(c.summary);
  for (const f of visualFindings) for (const sig of new Set(f.causes.filter(groupable).map((c) => c.sig))) shared.set(sig, (shared.get(sig) || 0) + 1);
  for (const f of visualFindings) {
    let best = null;
    for (const c of f.causes) if (groupable(c) && (shared.get(c.sig) || 0) > (best ? shared.get(best.sig) : 1)) best = c;
    if (best) { f.changeGroup = best.sig; f.groupCause = { selector: best.selector, summary: best.summary }; }
  }
  return visualFindings;
}

/**
 * One readable sentence from axe's rule description and node summary. The
 * summary lists every way the element could have passed ("Fix any of the
 * following: …"); any one fixes it, so only the first is named.
 */
function a11yDetail(description, summary) {
  const desc = String(description || '').trim().replace(/([^.])$/, '$1.');
  const lines = String(summary || '').split('\n').slice(1).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return desc;
  return `${desc} Found: ${lines[0].replace(/\.$/, '')}.`;
}

function buildFindings(runDir, serveBase) {
  const ctx = runContext(runDir, serveBase);
  const findings = [];
  const add = (f) => findings.push({ id: `${f.engine}-${findings.length + 1}`, devices: [], ...f });
  const report = (name) => (fs.existsSync(path.join(runDir, name)) ? `${serveBase}/${name}` : null);

  // Health
  const health = readJson(path.join(runDir, 'health-results.json'));
  for (const page of (health && health.pages) || []) {
    if (page.verdict === 'healthy') continue;
    const bad = page.checks.filter((c) => c.verdict !== 'healthy');
    // One line per reason across screens: "4 errors" on desktop and "2 errors"
    // on phone read as two problems, so counted reasons keep the highest count.
    const byTail = new Map();
    for (const r of bad.flatMap((c) => c.reasons || [])) {
      const m = /^(\d+) (.*)$/.exec(r);
      const key = m ? m[2] : r;
      const prev = byTail.get(key);
      if (!prev || (m && prev.n < Number(m[1]))) byTail.set(key, { text: r, n: m ? Number(m[1]) : 0 });
    }
    const reasons = [...byTail.values()].map((v) => v.text);
    add({
      engine: 'health',
      severity: page.verdict === 'down' || page.verdict === 'untested' ? 'critical' : 'major',
      title: page.verdict === 'down' ? 'Page is down'
        : page.verdict === 'untested' ? 'Page was not tested (access refused)' : 'Page needs review',
      detail: reasons.join(' '),
      page: page.pageUrl,
      pageLabel: page.pageLabel,
      devices: bad.map((c) => c.viewport),
      screenshot: ctx.thumb(page.pageLabel, bad[0] && bad[0].viewport),
      report: report('health-report.html'),
    });
  }

  // Links
  const links = readJson(path.join(runDir, 'link-results.json'));
  for (const page of (links && links.pages) || []) {
    for (const link of page.links || []) {
      if (!['broken', 'env-leak', 'blocked'].includes(link.category)) continue;
      const title = link.category === 'broken'
        ? `Broken link${link.status ? ` (HTTP ${link.status})` : ''}`
        : link.category === 'env-leak' ? 'Link to a non-production site' : `Link blocked (HTTP ${link.status})`;
      add({
        engine: 'links',
        severity: link.category === 'blocked' ? 'minor' : 'critical',
        title,
        detail: `“${link.text || '(no text)'}” → ${link.href}${link.detail && link.detail !== 'ok' ? ` — ${link.detail}` : ''}`,
        page: page.pageUrl,
        pageLabel: page.pageLabel,
        devices: link.devices || [],
        where: [link.section, link.selector].filter(Boolean).join(' · '),
        target: link.href,
        screenshot: ctx.thumb(page.pageLabel, (link.devices || [])[0]),
        report: report('link-report.html'),
      });
    }
  }

  // Images
  const images = readJson(path.join(runDir, 'image-results.json'));
  for (const page of (images && images.pages) || []) {
    for (const img of page.images || []) {
      if (img.category === 'broken') {
        add({
          engine: 'images',
          severity: 'major',
          title: img.softNotFound ? 'Image is a soft 404' : 'Broken image',
          detail: `${img.reason || 'did not load'} — ${img.href}`,
          page: page.pageUrl,
          pageLabel: page.pageLabel,
          devices: img.devices || [],
          where: [img.section, img.selector].filter(Boolean).join(' · '),
          target: img.isDataURI ? null : img.href,
          screenshot: ctx.thumb(page.pageLabel, (img.devices || [])[0]),
          report: report('image-report.html'),
        });
      } else if (img.missingAlt && img.source === 'img') {
        add({
          engine: 'images',
          severity: 'minor',
          title: 'Image without alt text',
          detail: `Screen readers cannot describe ${img.href.slice(0, 160)}`,
          page: page.pageUrl,
          pageLabel: page.pageLabel,
          devices: img.devices || [],
          where: [img.section, img.selector].filter(Boolean).join(' · '),
          target: img.isDataURI ? null : img.href,
          screenshot: ctx.thumb(page.pageLabel, (img.devices || [])[0]),
          report: report('image-report.html'),
        });
      }
    }
  }

  // Browser errors
  const consoleResults = readJson(path.join(runDir, 'console-results.json'));
  const CONSOLE = {
    'js-exception': ['major', 'JavaScript exception'],
    'promise-rejection': ['major', 'Unhandled promise rejection'],
    'http-error': ['major', 'Failed request'],
    'network-failure': ['major', 'Network failure'],
    'console.error': ['minor', 'console.error()'],
  };
  for (const page of (consoleResults && consoleResults.pages) || []) {
    for (const e of page.errors || []) {
      let [severity, title] = CONSOLE[e.type] || ['minor', e.type];
      // Name the well-known browser complaints for what they are.
      if (/Mixed Content/i.test(e.message)) { severity = 'major'; title = 'Insecure resource on a secure page'; }
      else if (/Content Security Policy|Refused to (load|execute|connect)/i.test(e.message)) { severity = 'major'; title = 'Blocked by Content Security Policy'; }
      else if (/hydrat/i.test(e.message)) { severity = 'major'; title = 'Hydration mismatch'; }
      add({
        engine: 'console',
        severity,
        title,
        detail: e.message,
        page: page.pageUrl,
        pageLabel: page.pageLabel,
        devices: e.devices || [],
        where: e.location || '',
        screenshot: ctx.thumb(page.pageLabel, (e.devices || [])[0]),
        report: report('console-report.html'),
      });
    }
  }

  // Layout
  const LAYOUT_SEVERITY = { critical: 'critical', high: 'major', medium: 'minor', low: 'minor' };
  for (const data of readDir(path.join(runDir, 'layout-data'))) {
    for (const issue of data.issues || []) {
      add({
        engine: 'layout',
        severity: LAYOUT_SEVERITY[issue.severity] || 'minor',
        title: String(issue.type || 'layout issue').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()),
        detail: [issue.explanation, issue.recommendation].filter(Boolean).join(' '),
        page: data.url,
        pageLabel: data.scenarioLabel,
        devices: [data.device].filter(Boolean),
        where: issue.selector || '',
        screenshot: ctx.thumb(data.scenarioLabel, data.device),
        report: report('layout-report.html'),
      });
    }
  }

  // Accessibility (axe-core / WCAG)
  const a11y = readJson(path.join(runDir, 'a11y-results.json'));
  const A11Y_SEVERITY = { critical: 'critical', serious: 'major', moderate: 'minor', minor: 'minor' };
  for (const rule of (a11y && a11y.violations) || []) {
    for (const page of rule.pages || []) {
      const node = (page.nodes || [])[0];
      add({
        engine: 'a11y',
        severity: A11Y_SEVERITY[rule.impact] || 'minor',
        title: rule.help,
        detail: a11yDetail(rule.description, node && node.summary),
        page: page.pageUrl,
        pageLabel: page.pageLabel,
        devices: page.devices || [],
        where: `${page.nodeCount} element${page.nodeCount === 1 ? '' : 's'} · ${(page.nodes || []).slice(0, 3).map((n) => n.target).join(' · ')}`,
        wcag: rule.wcag,
        helpUrl: rule.helpUrl,
        ruleId: rule.id,
        fix: fixFor(rule.id, (page.nodes || []).find((n) => n.contrast) || node),
        screenshot: ctx.thumb(page.pageLabel, (page.devices || [])[0]),
        report: report('a11y-report.html'),
      });
    }
  }
  // axe could not decide these automatically ("needs review"). Validation on
  // the W3C ACT test cases: surfacing them lifts recall from 70 % to 82 % at
  // the cost of more items to check, so they are shown as minor issues a
  // person must confirm, and never count towards the score or budgets.
  for (const rule of (a11y && a11y.needsReview) || []) {
    for (const page of rule.pages || []) {
      add({
        engine: 'a11y',
        severity: 'minor',
        review: true,
        title: `Check by hand: ${rule.help}`,
        detail: `${rule.description} Automated testing could not decide; a person needs to look.`,
        page: page.pageUrl,
        pageLabel: page.pageLabel,
        devices: page.devices || [],
        where: `${page.nodeCount} element${page.nodeCount === 1 ? '' : 's'} · ${(page.nodes || []).slice(0, 3).map((n) => n.target).join(' · ')}`,
        wcag: rule.wcag,
        helpUrl: rule.helpUrl,
        ruleId: `review:${rule.id}`,
        screenshot: ctx.thumb(page.pageLabel, (page.devices || [])[0]),
        report: report('a11y-report.html'),
      });
    }
  }

  // Lighthouse
  const audit = readJson(path.join(runDir, 'audit-results.json'));
  for (const r of (audit && audit.results) || []) {
    const label = ctx.labelFor(r.url);
    if (r.error) {
      add({ engine: 'audit', severity: 'major', title: `Not audited: ${r.statusLabel || 'audit failed'}`, detail: r.error, page: r.url, pageLabel: label, screenshot: ctx.thumb(label), report: report('audit-report.html') });
      continue;
    }
    for (const [cat, score] of Object.entries(r.scores || {})) {
      if (typeof score === 'number' && score < 50) {
        add({ engine: 'audit', severity: 'major', title: `Low ${cat.replace('-', ' ')} score (${score})`, detail: `Lighthouse rates ${cat.replace('-', ' ')} as poor on this page.`, page: r.url, pageLabel: label, screenshot: ctx.thumb(label), report: report('audit-report.html') });
      }
    }
    for (const issue of ((r.failingIssues && r.failingIssues.accessibility) || [])) {
      add({
        engine: 'audit',
        severity: issue.score === 0 ? 'major' : 'minor',
        title: `Accessibility: ${issue.title}`,
        detail: String(issue.description || '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
        page: r.url,
        pageLabel: label,
        where: issue.items ? `${issue.items} element${issue.items === 1 ? '' : 's'} · rule ${issue.id}` : `rule ${issue.id}`,
        screenshot: ctx.thumb(label),
        report: report('audit-report.html'),
      });
    }
  }

  // Visual. Baseline-mode runs keep the reference outside the run folder, so
  // their changes can be approved as the new baseline.
  const visual = findVisualReport(runDir);
  const backstopConfig = readJson(path.join(runDir, 'runtime-backstop.json'));
  // The report holds content-addressed copies (<sha256>.png); the review
  // manifest maps each hash back to the capture's file name.
  const review = readJson(path.join(runDir, 'bitmaps_test', path.basename(runDir), 'qualitylens-review.json'));
  const captureName = (pair) => {
    const hash = pair.test ? path.basename(String(pair.test).replace(/\\/g, '/'), '.png') : '';
    const entry = review && Array.isArray(review.images) && review.images.find((i) => i.testHash === hash || i.fileName === pair.fileName);
    return entry && !entry.error ? entry.fileName : null;
  };
  // Root cause from the element maps recorded at capture time; the same
  // change on several pages shares a changeGroup.
  const rootCause = (pair) => {
    const regions = (pair.diff && pair.diff.regions) || [];
    try {
      const { reference, test } = mapsFor(runDir, PROJECT_ROOT_FOR_APPROVAL, pair.label, pair.viewportLabel);
      const { causes, signature } = explain(regions, reference, test);
      // A masked element still differs from a baseline captured before the mask.
      const masked = new Set((readJson(path.join(path.dirname(path.dirname(runDir)), 'masks.json')) || []).filter((m) => m.label === pair.label).map((m) => m.selector));
      for (const c of causes) if (masked.has(c.selector)) { c.kind = 'masked'; c.summary = 'masked area — the baseline predates the mask; approve once to refresh it'; }
      const geometry = regions.length ? regions.slice(0, 3).map((r) => [r.x >> 3, r.y >> 3, r.width >> 3, r.height >> 3].join(',')).join(';') : null;
      return { causes, changeGroup: signature || (geometry ? `geo:${pair.viewportLabel}:${geometry}` : null) };
    } catch (_) {
      return { causes: [], changeGroup: null };
    }
  };
  // Flake check: the failing page was captured twice; what moved between the
  // two captures is unstable, not a regression.
  const flake = readJson(path.join(runDir, 'flake-check.json'));
  const flakeFor = (pair) => {
    if (!flake) return {};
    const file = captureName(pair);
    const hit = (flake.pairs || []).find((p) => p.fileName === file);
    if (!hit) return {};
    if (hit.stable === null || hit.stable === undefined) {
      return { flake: { status: 'unknown', reason: hit.reason || 'retry capture missing' } };
    }
    if (hit.stable) return { flake: { stable: true } };
    let selectors = [];
    try {
      const { test } = mapsFor(runDir, PROJECT_ROOT_FOR_APPROVAL, pair.label, pair.viewportLabel);
      selectors = [...new Set((hit.regions || []).slice(0, 8).map((r) => bestElement(test && test.elements, { x: r.x, y: r.y, w: r.width, h: r.height })).filter(Boolean).map((e) => e.s))];
    } catch (_) { /* no map */ }
    return { flake: { stable: false, regions: (hit.regions || []).slice(0, 20), changedPixels: hit.changedPixels, selectors } };
  };
  const approvable = !!(backstopConfig && backstopConfig.paths && backstopConfig.paths.bitmaps_reference
    && !path.resolve(PROJECT_ROOT_FOR_APPROVAL, backstopConfig.paths.bitmaps_reference).startsWith(path.resolve(runDir) + path.sep));
  for (const t of (visual && visual.tests) || []) {
    if (t.status !== 'fail') continue;
    const pair = t.pair || {};
    const label = pair.label || '';
    const mismatch = pair.diff && (pair.diff.misMatchPercentage || pair.diff.mismatchPercentage);
    add({
      engine: 'visual',
      severity: 'major',
      title: `Visual change on ${(() => { try { return new URL(pair.url).pathname || '/'; } catch (_) { return label; } })()}${pair.viewportLabel ? ` (${pair.viewportLabel})` : ''}`,
      detail: `${label} on ${pair.viewportLabel || 'screen'}${mismatch != null && !Number.isNaN(Number(mismatch)) ? ` — ${Number(Number(mismatch).toFixed(2))}% of pixels differ` : ''}${Array.isArray(pair.diff && pair.diff.regions) && pair.diff.regions.length ? ` across ${pair.diff.regions.length}${pair.diff.regions.length >= 50 ? '+' : ''} region${pair.diff.regions.length === 1 ? '' : 's'}` : ''}.`,
      page: pair.url || '',
      pageLabel: label,
      devices: [pair.viewportLabel].filter(Boolean),
      screenshot: visual.assetBase && pair.test ? `${visual.assetBase}/${pair.test.replace(/\\/g, '/')}` : null,
      diffImage: visual.assetBase && pair.diffImage ? `${visual.assetBase}/${pair.diffImage.replace(/\\/g, '/')}` : null,
      referenceImage: visual.assetBase && pair.reference ? `${visual.assetBase}/${pair.reference.replace(/\\/g, '/')}` : null,
      // Changed regions from the native engine, for "next change" review.
      regions: Array.isArray(pair.diff && pair.diff.regions) ? pair.diff.regions.slice(0, 50) : [],
      antialiasedPixels: pair.diff ? pair.diff.antialiasedPixels : undefined,
      approveFile: approvable ? captureName(pair) : null,
      ...rootCause(pair),
      ...flakeFor(pair),
      report: report('html_report/index.html'),
    });
  }

  findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.engine.localeCompare(b.engine));
  const counts = { total: findings.length, critical: 0, major: 0, minor: 0, byEngine: {} };
  for (const f of findings) {
    counts[f.severity] += 1;
    counts.byEngine[f.engine] = (counts.byEngine[f.engine] || 0) + 1;
  }
  groupVisualChanges(findings.filter((f) => f.engine === 'visual' && Array.isArray(f.causes)));

  return { findings, counts };

  function findVisualReport(dir) {
    // BackstopJS writes bitmaps_test/<runId>/report.json; image paths inside
    // are relative to the html_report folder.
    const runId = path.basename(dir);
    const json = readJson(path.join(dir, 'bitmaps_test', runId, 'report.json'));
    if (!json) return null;
    return { ...json, assetBase: `${serveBase}/html_report` };
  }
}

// ── Score ───────────────────────────────────────────────────────────────────

const WEIGHTS = { health: 3, links: 2, console: 2, a11y: 2, audit: 2, visual: 2, images: 1.5, layout: 1 };
// 100 means nothing was lost. A check that lost anything rounds to 99 at
// most, so a perfect score never sits beside an open issue.
const clamp = (n) => (n >= 100 ? 100 : Math.max(0, Math.min(99, Math.round(n))));

function grade(score) {
  if (score == null) return { label: 'No data', tone: 'muted' };
  if (score >= 90) return { label: 'Excellent', tone: 'good' };
  if (score >= 75) return { label: 'Good', tone: 'good' };
  if (score >= 50) return { label: 'Needs work', tone: 'warn' };
  return { label: 'Critical', tone: 'bad' };
}

function scoreRun(runDir) {
  const engines = {};

  const health = readJson(path.join(runDir, 'health-results.json'));
  if (health && health.pages && health.pages.length) {
    const value = { healthy: 100, 'needs-review': 65, down: 0, untested: 0 };
    engines.health = clamp(health.pages.reduce((n, p) => n + (value[p.verdict] ?? 50), 0) / health.pages.length);
  }

  const links = readJson(path.join(runDir, 'link-results.json'));
  if (links && links.summary) {
    const s = links.summary;
    const total = Object.entries(s).filter(([k]) => k !== 'total').reduce((n, [, v]) => n + (Number(v) || 0), 0);
    if (total) engines.links = clamp(100 - 500 * ((s.broken || 0) + (s['env-leak'] || 0)) / total - 100 * (s.blocked || 0) / total);
  }

  const images = readJson(path.join(runDir, 'image-results.json'));
  if (images && images.summary && images.summary.total) {
    const s = images.summary;
    engines.images = clamp(100 - 500 * (s.broken || 0) / s.total - 60 * (s.missingAlt || 0) / s.total);
  }

  const consoleResults = readJson(path.join(runDir, 'console-results.json'));
  if (consoleResults && Array.isArray(consoleResults.pages) && consoleResults.pages.length) {
    let penalty = 0;
    for (const p of consoleResults.pages) for (const e of p.errors || []) penalty += e.type === 'console.error' ? 3 : 15;
    engines.console = clamp(100 - penalty / consoleResults.pages.length);
  }

  const layoutData = readDir(path.join(runDir, 'layout-data'));
  if (layoutData.length) {
    const weight = { critical: 12, high: 6, medium: 2, low: 0.5 };
    const penalty = layoutData.reduce((n, d) => n + (d.issues || []).reduce((m, i) => m + (weight[i.severity] || 1), 0), 0);
    engines.layout = clamp(100 - penalty / layoutData.length);
  }

  const a11y = readJson(path.join(runDir, 'a11y-results.json'));
  if (a11y && a11y.summary && a11y.summary.pages) {
    // Penalty per failing rule per page, by impact.
    const weight = { critical: 12, serious: 7, moderate: 3, minor: 1 };
    const penalty = (a11y.violations || []).reduce((n, r) => n + (weight[r.impact] || 2) * (r.pages || []).length, 0);
    engines.a11y = clamp(100 - penalty / a11y.summary.pages);
  }

  const audit = readJson(path.join(runDir, 'audit-results.json'));
  if (audit && audit.summary && audit.summary.auditedPages) {
    const avgs = Object.values(audit.summary.averageScores || {}).filter((v) => typeof v === 'number');
    if (avgs.length) {
      const failedShare = (audit.summary.failedPages || 0) / (audit.summary.totalPages || 1);
      engines.audit = clamp(avgs.reduce((a, b) => a + b, 0) / avgs.length * (1 - failedShare));
    }
  }

  const runId = path.basename(runDir);
  const visual = readJson(path.join(runDir, 'bitmaps_test', runId, 'report.json'));
  if (visual && Array.isArray(visual.tests) && visual.tests.length) {
    engines.visual = clamp(100 * visual.tests.filter((t) => t.status === 'pass').length / visual.tests.length);
  }

  const keys = Object.keys(engines);
  const score = keys.length
    ? clamp(keys.reduce((n, k) => n + engines[k] * WEIGHTS[k], 0) / keys.reduce((n, k) => n + WEIGHTS[k], 0))
    : null;
  return { score, grade: grade(score), engines };
}

// ── Site map graph ──────────────────────────────────────────────────────────

const CATEGORY_RANK = { broken: 0, 'env-leak': 1, blocked: 2, redirect: 3, ok: 4, external: 5, skipped: 6 };

function buildGraph(runDir, serveBase) {
  const ctx = runContext(runDir, serveBase);
  const links = readJson(path.join(runDir, 'link-results.json'));
  const health = readJson(path.join(runDir, 'health-results.json'));
  const verdictByUrl = new Map();
  for (const page of (health && health.pages) || []) verdictByUrl.set(page.pageUrl, page.verdict);

  const nodes = new Map();
  const edges = new Map();
  const norm = (url) => String(url || '').split('#')[0].replace(/\/$/, '') || url;
  const node = (id, data) => {
    if (!nodes.has(id)) nodes.set(id, { id, inbound: 0, outbound: 0, status: 'ok', ...data });
    return nodes.get(id);
  };

  const scannedPages = (links && links.pages) || ctx.pages.map((p) => ({ pageUrl: p.url, pageLabel: p.label, links: [] }));
  for (const page of scannedPages) {
    const id = norm(page.pageUrl);
    node(id, {
      kind: 'page',
      url: page.pageUrl,
      label: pathOf(page.pageUrl),
      title: page.pageLabel || '',
      scanned: true,
      verdict: verdictByUrl.get(page.pageUrl) || null,
      thumb: ctx.thumb(page.pageLabel),
    });
  }

  for (const page of (links && links.pages) || []) {
    const from = norm(page.pageUrl);
    const site = registrableDomain(hostOf(page.pageUrl));
    for (const link of page.links || []) {
      let to;
      const linkSite = registrableDomain(hostOf(link.href));
      if (link.category === 'external' && linkSite !== site) {
        to = 'ext:' + linkSite;
        node(to, { kind: 'external', url: `https://${linkSite}`, label: linkSite, scanned: false });
      } else {
        to = norm(link.href);
        node(to, { kind: linkSite === site ? 'internal' : 'external', url: link.href, label: linkSite === site ? pathOf(link.href) : hostOf(link.href), scanned: false });
      }
      if (to === from) continue;
      const key = from + '\n' + to;
      const edge = edges.get(key) || { source: from, target: to, count: 0, category: link.category };
      edge.count += 1;
      if ((CATEGORY_RANK[link.category] ?? 9) < (CATEGORY_RANK[edge.category] ?? 9)) edge.category = link.category;
      edges.set(key, edge);
      const target = nodes.get(to);
      if ((CATEGORY_RANK[link.category] ?? 9) < (CATEGORY_RANK[target.status] ?? 9)) target.status = link.category;
    }
  }

  for (const edge of edges.values()) {
    nodes.get(edge.source).outbound += 1;
    nodes.get(edge.target).inbound += 1;
  }

  // Keep the map legible: every scanned page and every problem, then the
  // best-connected of the rest.
  const all = Array.from(nodes.values());
  const keep = new Set(all.filter((n) => n.scanned || ['broken', 'env-leak', 'blocked'].includes(n.status)).map((n) => n.id));
  all.filter((n) => !keep.has(n.id)).sort((a, b) => b.inbound - a.inbound).slice(0, Math.max(0, 260 - keep.size)).forEach((n) => keep.add(n.id));
  const keptEdges = Array.from(edges.values()).filter((e) => keep.has(e.source) && keep.has(e.target));

  return {
    nodes: all.filter((n) => keep.has(n.id)),
    edges: keptEdges,
    totals: { nodes: nodes.size, edges: edges.size, shownNodes: keep.size, shownEdges: keptEdges.length },
  };
}

module.exports = { groupVisualChanges, buildFindings, scoreRun, buildGraph, grade, thumbName, readPlan, registrableDomain, WEIGHTS };
