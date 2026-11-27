'use strict';

/**
 * page-replay.js — everything one run knows about one page, on one timeline.
 *
 * Per screen: the screenshot, the load timeline (first byte, DOM ready, first
 * paint, load), status, entry-gate and settle evidence and page facts. Then
 * the issues on the page, its browser errors and link statistics, and, when
 * Lighthouse ran, the load filmstrip and the request waterfall. Nothing is
 * re-run: this is the evidence the run already recorded.
 */

const fs = require('fs');
const path = require('path');
const { buildIssues } = require('./issues');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };
const readDir = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(dir, f))).filter(Boolean); } catch (_) { return []; } };
const norm = (u) => { try { const x = new URL(u); return `${x.origin}${x.pathname.replace(/\/$/, '')}`; } catch (_) { return String(u || ''); } };

function pageReplay(runDir, serveBase, url) {
  const key = norm(url);
  const same = (u) => norm(u) === key;
  const screens = readDir(path.join(runDir, 'health-data')).filter((d) => same(d.pageUrl)).map((d) => ({
    viewport: d.viewport,
    size: d.viewportSize || null,
    status: d.status,
    verdict: d.verdict,
    reasons: d.reasons || [],
    loadMs: d.loadMs,
    gate: d.gate || null,
    settled: d.settled,
    screenshot: d.screenshot ? `${serveBase}/${d.screenshot}` : null,
    facts: d.facts || {},
    timeline: d.facts && d.facts.timing ? [
      ['First byte', d.facts.timing.ttfbMs],
      ['First paint', d.facts.firstContentfulPaintMs],
      ['DOM ready', d.facts.timing.domContentLoadedMs],
      ['Load', d.facts.timing.loadMs],
    ].filter(([, v]) => typeof v === 'number') : [],
  }));
  const label = screens.length ? null : undefined;
  const consoleErrors = readDir(path.join(runDir, 'console-data')).filter((d) => same(d.pageUrl))
    .flatMap((d) => (d.errors || []).map((e) => ({ ...e, viewport: d.viewport })));
  const linkData = readDir(path.join(runDir, 'link-data')).filter((d) => same(d.pageUrl) || same(d.requestedUrl));
  const linkResults = readJson(path.join(runDir, 'link-results.json'));
  const linkPage = ((linkResults && linkResults.pages) || []).find((p) => same(p.pageUrl));
  const linkCounts = {};
  for (const l of (linkPage && linkPage.links) || []) linkCounts[l.category] = (linkCounts[l.category] || 0) + 1;
  const audit = readJson(path.join(runDir, 'audit-results.json'));
  const lh = ((audit && audit.results) || []).find((r) => same(r.url));
  const issues = buildIssues(runDir, serveBase);
  const onPage = issues.issues.filter((i) => i.pages.some(same)).map((i) => ({ fingerprint: i.fingerprint, engine: i.engine, severity: i.severity, title: i.title, status: i.status, triage: i.triage, pages: i.pages.length }));
  const thumbs = issues.findings.filter((f) => same(f.page) && f.engine === 'visual').map((f) => ({ viewport: (f.devices || [])[0], referenceImage: f.referenceImage, screenshot: f.screenshot, causes: f.causes || [] }));
  return {
    url,
    label,
    screens,
    issues: onPage,
    visual: thumbs,
    console: consoleErrors.slice(0, 200),
    links: { total: linkData.reduce((n, d) => n + (d.links || []).length, 0), byCategory: linkCounts },
    lighthouse: lh ? { status: lh.status, scores: lh.scores || {}, metrics: lh.metrics || {}, filmstrip: lh.filmstrip || [], waterfall: lh.waterfall || [], reportFile: lh.reportFile ? `${serveBase}/lighthouse/${lh.reportFile}` : null } : null,
  };
}

module.exports = { pageReplay };
