'use strict';

/**
 * issues.js — group findings into issues and give them a history.
 *
 * A finding is one occurrence (this broken link on this page). An issue is
 * every occurrence of the same problem, identified by a fingerprint: the
 * engine plus a normalised key (the link target, the axe rule, a console
 * message with its numbers removed, the element selector…). Fingerprints let
 * QualityLens say, for each run, what is New, Regressed, Still open or Fixed
 * compared with earlier runs of the same site, and let triage decisions
 * (ignore, accept, ticket) follow an issue from run to run.
 *
 * Nothing is written inside a run folder (they are sealed as evidence): the
 * per-run fingerprint index and the triage file live beside the runs.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { buildFindings } = require('./insights');

const SEVERITY_RANK = { critical: 3, major: 2, minor: 1 };
const TRIAGE_STATES = new Set(['ignored', 'accepted', 'ticketed', 'fixing']);
const INDEX_VERSION = 3;

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const readDir = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(dir, f))).filter(Boolean); } catch (_) { return []; } };

/** Strip what varies between occurrences of the same problem. */
function normaliseMessage(text) {
  return String(text || '')
    .replace(/https?:\/\/[^\s"')]+/g, (u) => { try { const x = new URL(u); return x.origin + x.pathname; } catch (_) { return u; } })
    .replace(/:\d+:\d+/g, ':L:C')
    .replace(/\b[0-9a-f]{8,}\b/gi, '#')
    .replace(/\d+/g, 'N')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function normaliseUrl(u) {
  try { const x = new URL(u); return `${x.origin}${x.pathname.replace(/\/$/, '')}`; } catch (_) { return String(u || ''); }
}

/** What makes two findings "the same problem". */
function fingerprintKey(f) {
  const kind = String(f.title || '').replace(/\s*\(HTTP \d+\)/, '').replace(/\(\d+\)/, '').trim();
  switch (f.engine) {
    case 'links': return `links|${kind}|${normaliseUrl(f.target)}`;
    case 'images': return `images|${kind}|${f.target ? normaliseUrl(f.target) : f.where || ''}`;
    case 'console': return `console|${kind}|${normaliseMessage(f.detail)}`;
    case 'layout': return `layout|${kind}|${f.where || ''}|${normaliseUrl(f.page)}`;
    case 'a11y': return `a11y|${f.ruleId || kind}`;
    // What differs, not just where: a new change on an already-changed page is new.
    case 'visual': return `visual|${f.pageLabel || normaliseUrl(f.page)}|${(f.devices || []).join(',')}|${(f.causes || []).filter((c) => c.kind !== 'shifted' && c.kind !== 'masked' && c.kind !== 'flaky').map((c) => c.sig).filter(Boolean).sort().join(',')}`;
    case 'health':
    case 'audit':
    default: return `${f.engine}|${kind}|${normaliseUrl(f.page)}`;
  }
}

const fingerprint = (f) => crypto.createHash('sha256').update(fingerprintKey(f)).digest('hex').slice(0, 16);

/** Group a run's findings into issues (without history). */
function groupFindings(findings) {
  const map = new Map();
  for (const f of findings) {
    const fp = fingerprint(f);
    let issue = map.get(fp);
    if (!issue) {
      issue = { fingerprint: fp, engine: f.engine, severity: f.severity, title: f.title, detail: f.detail, target: f.target || null, ruleId: f.ruleId || null, occurrences: [], pages: [], devices: [] };
      map.set(fp, issue);
    }
    if ((SEVERITY_RANK[f.severity] || 0) > (SEVERITY_RANK[issue.severity] || 0)) issue.severity = f.severity;
    issue.occurrences.push(f.id);
    if (f.page && !issue.pages.includes(f.page)) issue.pages.push(f.page);
    for (const d of f.devices || []) if (!issue.devices.includes(d)) issue.devices.push(d);
  }
  return [...map.values()];
}

// ── History ───────────────────────────────────────────────────────────────

const siteDir = (runDir) => path.dirname(path.dirname(runDir));
const indexPath = (runDir) => path.join(siteDir(runDir), 'issue-index', `${path.basename(runDir)}.json`);
const triagePath = (slugDir) => path.join(slugDir, 'triage.json');

/** Engines that actually ran in a run: an issue cannot be "fixed" by a check that did not run. */
function enginesRan(runDir) {
  const summary = readJson(path.join(runDir, 'run-summary.json')) || {};
  const checks = summary.checks || {};
  const ran = new Set(Object.entries(checks).filter(([, v]) => v).map(([k]) => k));
  return ran;
}

/** Fingerprints of one run, cached beside the runs (never inside a sealed run). */
function runIndex(runDir, serveBase = '') {
  const file = indexPath(runDir);
  const summary = fs.existsSync(path.join(runDir, 'run-summary.json')) ? fs.statSync(path.join(runDir, 'run-summary.json')).mtimeMs : 0;
  const cached = readJson(file);
  if (cached && cached.version === INDEX_VERSION && cached.summaryMtime === summary) return cached;
  const { findings } = buildFindings(runDir, serveBase);
  const issues = groupFindings(findings).map((i) => ({ fingerprint: i.fingerprint, engine: i.engine, severity: i.severity, title: i.title, detail: String(i.detail || '').slice(0, 300), pages: i.pages.length, pageUrls: i.pages.filter(Boolean).map(normaliseUrl), occurrences: i.occurrences.length }));
  const pages = [];
  const plan = readJson(path.join(runDir, 'run-plan.json'));
  for (const p of (plan && plan.pages) || []) if (p.url) pages.push(normaliseUrl(p.url));
  const internal = new Set();
  const links = readJson(path.join(runDir, 'link-results.json'));
  for (const page of (links && links.pages) || []) {
    let origin = '';
    try { origin = new URL(page.pageUrl).origin; } catch (_) { /* skip */ }
    for (const l of page.links || []) {
      try { const u = new URL(l.href); if (u.origin === origin) internal.add(normaliseUrl(u.href)); } catch (_) { /* skip */ }
    }
  }
  const index = { version: INDEX_VERSION, runId: path.basename(runDir), summaryMtime: summary, engines: [...enginesRan(runDir)], issues, pages, linked: [...internal] };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(index));
  } catch (_) { /* cache only */ }
  return index;
}

function earlierRuns(runDir) {
  const runsDir = path.dirname(runDir);
  const me = path.basename(runDir);
  return fs.readdirSync(runsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name < me && fs.existsSync(path.join(runsDir, e.name, 'run-summary.json')))
    .map((e) => path.join(runsDir, e.name))
    .sort();
}

function readTriage(slugDir) {
  return readJson(triagePath(slugDir)) || {};
}

function setTriage(slugDir, fp, decision) {
  if (!/^[0-9a-f]{16}$/.test(String(fp))) throw new Error('Invalid issue fingerprint');
  const all = readTriage(slugDir);
  if (!decision || !decision.state) {
    delete all[fp];
  } else {
    if (!TRIAGE_STATES.has(decision.state)) throw new Error('Unknown triage state');
    let link = null;
    if (decision.link) {
      const u = new URL(String(decision.link));
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Ticket links must be http(s)');
      link = u.href;
    }
    all[fp] = { state: decision.state, note: String(decision.note || '').slice(0, 1000), link, at: new Date().toISOString(), title: String(decision.title || '').slice(0, 200) };
  }
  fs.mkdirSync(slugDir, { recursive: true });
  const tmp = `${triagePath(slugDir)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
  fs.renameSync(tmp, triagePath(slugDir));
  return all[fp] || null;
}

/**
 * Issues of a run with their history:
 *   status  new | regressed | ongoing
 *   fixed   issues of the previous run that this run no longer finds
 *           (only for engines this run actually ran)
 *   firstSeen / seenIn  across earlier runs of the site
 */
function buildIssues(runDir, serveBase = '') {
  const { findings, counts } = buildFindings(runDir, serveBase);
  const issues = groupFindings(findings);
  const prior = earlierRuns(runDir).map((d) => runIndex(d, serveBase));
  const previous = prior[prior.length - 1] || null;
  const ran = enginesRan(runDir);
  const triage = readTriage(siteDir(runDir));
  const seen = new Map(); // fingerprint -> runIds it appeared in
  for (const idx of prior) for (const i of idx.issues) {
    if (!seen.has(i.fingerprint)) seen.set(i.fingerprint, []);
    seen.get(i.fingerprint).push(idx.runId);
  }
  const prevSet = new Set(previous ? previous.issues.map((i) => i.fingerprint) : []);
  for (const issue of issues) {
    const history = seen.get(issue.fingerprint) || [];
    issue.status = !previous ? 'new' : prevSet.has(issue.fingerprint) ? 'ongoing' : history.length ? 'regressed' : 'new';
    issue.firstSeen = history[0] || path.basename(runDir);
    issue.seenInRuns = history.length + 1;
    issue.triage = triage[issue.fingerprint] || null;
  }
  const current = new Set(issues.map((i) => i.fingerprint));
  // An issue is fixed only where this run actually looked again. The plan is
  // not enough: a page can be planned and then fail to load. Evidence is the
  // scan result (ok means the page was rendered), the per-engine data folder
  // for that issue's engine, and the health verdict (refused/down pages were
  // never tested).
  const plan = readJson(path.join(runDir, 'run-plan.json'));
  const planned = new Set(((plan && plan.pages) || []).map((p) => p.url).filter(Boolean).map(normaliseUrl));
  const scan = readJson(path.join(runDir, 'scan-summary.json'));
  const okPages = new Set();
  for (const r of (scan && scan.results) || []) if (r.ok && r.url) okPages.add(normaliseUrl(r.url));
  const health = readJson(path.join(runDir, 'health-results.json'));
  const refused = new Set();
  for (const p of (health && health.pages) || [])
    if (p.verdict === 'down' || p.verdict === 'untested') refused.add(normaliseUrl(p.pageUrl));
  // Raw per-page data is written by the scan for each selected engine, so its
  // presence is page-level proof that that engine looked at that page.
  const ENGINE_DIRS = {
    links: 'link-data', images: 'image-data', console: 'console-data',
    health: 'health-data', a11y: 'a11y-data', layout: 'layout-data',
  };
  const enginePages = {};
  for (const [engine, dir] of Object.entries(ENGINE_DIRS)) {
    const files = readDir(path.join(runDir, dir));
    if (files.length) enginePages[engine] = new Set(files.map((f) => f.pageUrl || f.url).filter(Boolean).map(normaliseUrl));
  }
  const checkedAgain = (i) => {
    // A legacy run with no plan cannot say what was not re-checked.
    if (!planned.size) return true;
    if (!Array.isArray(i.pageUrls)) return true;
    return i.pageUrls.every((u) => {
      const n = normaliseUrl(u);
      if (!planned.has(n) || refused.has(n)) return false;
      // Visual changes are their own evidence; audit records its own pages.
      if (i.engine === 'visual' || i.engine === 'audit') return true;
      const proof = enginePages[i.engine];
      if (proof) return proof.has(n);
      // No per-page proof for this engine: fall back to the scan result.
      return okPages.size ? okPages.has(n) : true;
    });
  };
  const fixed = previous
    ? previous.issues.filter((i) => !current.has(i.fingerprint) && (!ran.size || ran.has(i.engine)) && checkedAgain(i))
      .map((i) => ({ ...i, triage: triage[i.fingerprint] || null }))
    : [];
  // Open in the previous run, on pages this run did not check: not judged either way.
  const notChecked = previous ? previous.issues.filter((i) => !current.has(i.fingerprint) && !checkedAgain(i)).length : 0;
  // Pages discovered by link checking (crawl diff), when both runs checked links.
  const me = runIndex(runDir, serveBase);
  let pagesDiff = null;
  if (previous && previous.linked.length && me.linked.length) {
    const before = new Set(previous.linked);
    const now = new Set(me.linked);
    pagesDiff = {
      added: [...now].filter((u) => !before.has(u)).slice(0, 200),
      removed: [...before].filter((u) => !now.has(u)).slice(0, 200),
    };
  }
  const rank = { regressed: 0, new: 1, ongoing: 2 };
  issues.sort((a, b) => (SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]) || (rank[a.status] - rank[b.status]) || (b.occurrences.length - a.occurrences.length));
  const active = issues.filter((i) => !i.triage || i.triage.state === 'fixing' || i.triage.state === 'ticketed');
  return {
    runId: path.basename(runDir),
    previousRunId: previous ? previous.runId : null,
    issues,
    fixed,
    pagesDiff,
    findings,
    counts: {
      findings: counts.total,
      issues: issues.length,
      active: active.length,
      new: issues.filter((i) => i.status === 'new').length,
      regressed: issues.filter((i) => i.status === 'regressed').length,
      ongoing: issues.filter((i) => i.status === 'ongoing').length,
      fixed: fixed.length,
      notChecked,
      triaged: issues.filter((i) => i.triage).length,
    },
  };
}

module.exports = { buildIssues, groupFindings, fingerprint, fingerprintKey, normaliseMessage, readTriage, setTriage, runIndex, TRIAGE_STATES };
