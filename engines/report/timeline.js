'use strict';

/**
 * timeline.js — a site's quality over every run: score, engine scores, issue
 * counts by severity and lab Core Web Vitals. Issue counts come from the
 * cached per-run fingerprint index, so a long history stays cheap.
 */

const fs = require('fs');
const path = require('path');
const { runIndex } = require('./issues');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };

function siteTimeline(siteDir, serveBase = (runId) => '') {
  const runsDir = path.join(siteDir, 'runs');
  if (!fs.existsSync(runsDir)) return { runs: [] };
  const runs = [];
  for (const name of fs.readdirSync(runsDir).sort()) {
    const runDir = path.join(runsDir, name);
    const summary = readJson(path.join(runDir, 'run-summary.json'));
    if (!summary || !summary.finishedAt) continue;
    let index = null;
    try { index = runIndex(runDir, serveBase(name)); } catch (_) { /* unreadable run */ }
    const bySeverity = { critical: 0, major: 0, minor: 0 };
    for (const i of (index && index.issues) || []) bySeverity[i.severity] = (bySeverity[i.severity] || 0) + 1;
    const audit = readJson(path.join(runDir, 'audit-results.json'));
    const vitals = {};
    const ok = ((audit && audit.results) || []).filter((r) => r.metrics);
    for (const key of ['largestContentfulPaintMs', 'cumulativeLayoutShift', 'totalBlockingTimeMs', 'firstContentfulPaintMs']) {
      const vals = ok.map((r) => r.metrics[key]).filter((v) => typeof v === 'number');
      if (vals.length) vitals[key] = vals.reduce((a, b) => a + b, 0) / vals.length;
    }
    runs.push({
      runId: name,
      finishedAt: summary.finishedAt,
      outcome: summary.outcome,
      score: typeof summary.score === 'number' ? summary.score : null,
      engines: summary.engineScores || {},
      issues: index ? index.issues.length : null,
      bySeverity,
      pages: summary.pages || 0,
      vitals,
      checks: summary.checks || {},
    });
  }
  return { runs };
}

module.exports = { siteTimeline };
