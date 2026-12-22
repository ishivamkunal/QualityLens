'use strict';

/**
 * budgets.js — quality budgets that pass or fail a run.
 *
 * A site's budgets live in projects/<site>/budgets.json, for example
 *   { "minScore": 85, "maxNewIssues": 0, "maxCritical": 0,
 *     "maxLcpMs": 2500, "maxCls": 0.1, "maxVisualRegions": 0 }
 * Only the limits that are set are checked. The verdict is written into the
 * run folder (budget-results.json) before the run is sealed, so it is part of
 * the evidence; `node cli.js gate <run>` exits 1 when a budget broke.
 */

const fs = require('fs');
const path = require('path');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };

const LIMITS = {
  minScore: { label: 'Quality score', cmp: 'min', unit: '' },
  maxNewIssues: { label: 'New or regressed issues', cmp: 'max', unit: '' },
  maxCritical: { label: 'Critical issues', cmp: 'max', unit: '' },
  maxSeriousA11y: { label: 'Serious accessibility issues', cmp: 'max', unit: '' },
  maxLcpMs: { label: 'Largest Contentful Paint (lab average)', cmp: 'max', unit: 'ms' },
  maxCls: { label: 'Cumulative Layout Shift (lab average)', cmp: 'max', unit: '' },
  maxVisualRegions: { label: 'Changed visual regions', cmp: 'max', unit: '' },
};

function readBudgets(siteDir) {
  const b = readJson(path.join(siteDir, 'budgets.json'));
  return b && typeof b === 'object' ? b : {};
}

function writeBudgets(siteDir, input) {
  const clean = {};
  for (const key of Object.keys(LIMITS)) {
    const v = input[key];
    if (v === '' || v === null || v === undefined) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${LIMITS[key].label}: enter a number of 0 or more`);
    clean[key] = n;
  }
  fs.mkdirSync(siteDir, { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'budgets.json'), JSON.stringify(clean, null, 2));
  return clean;
}

/**
 * @param {string} runDir
 * @param {object} budgets
 * @param {{score:number|null, issues:object}} facts  score from scoreRun, issues from buildIssues
 */
function evaluateBudgets(runDir, budgets, facts) {
  const checks = [];
  const add = (key, actual) => {
    if (!(key in budgets)) return;
    const limit = budgets[key];
    const def = LIMITS[key];
    if (actual === null || actual === undefined || Number.isNaN(actual)) {
      // "Not set" and "not measured" are different: a budget the site asked
      // for but this run did not measure has not been met. The one honest
      // exception is maxNewIssues on a first run: there is nothing to compare.
      const firstRun = key === 'maxNewIssues' && !issues.previousRunId;
      checks.push({
        key, label: def.label, limit, actual: null, passed: !!firstRun,
        note: firstRun ? 'first run: no earlier run to compare' : 'not measured in this run',
      });
      return;
    }
    const passed = def.cmp === 'min' ? actual >= limit : actual <= limit;
    checks.push({ key, label: def.label, limit, actual: Math.round(actual * 1000) / 1000, unit: def.unit, passed });
  };
  const issues = facts.issues || { issues: [], counts: {} };
  // "Check by hand" accessibility items are questions, not failures.
  const active = issues.issues.filter((i) => !String(i.ruleId || '').startsWith('review:') && (!i.triage || (i.triage.state !== 'ignored' && i.triage.state !== 'accepted')));
  add('minScore', facts.score);
  add('maxNewIssues', issues.previousRunId ? active.filter((i) => i.status === 'new' || i.status === 'regressed').length : null);
  add('maxCritical', active.filter((i) => i.severity === 'critical').length);
  add('maxSeriousA11y', active.filter((i) => i.engine === 'a11y' && (i.severity === 'critical' || i.severity === 'major')).length);
  const audit = readJson(path.join(runDir, 'audit-results.json'));
  const metric = (k) => {
    const vals = ((audit && audit.results) || []).map((r) => r.metrics && r.metrics[k]).filter((v) => typeof v === 'number');
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  add('maxLcpMs', metric('largestContentfulPaintMs'));
  add('maxCls', metric('cumulativeLayoutShift'));
  const visual = issues.findings ? issues.findings.filter((f) => f.engine === 'visual') : [];
  // Regions that are only masked or pushed by a layout shift do not count.
  const real = (f) => {
    const regions = (f.regions || []).length || 1;
    const explained = (f.causes || []).filter((c) => c.kind === 'shifted' || c.kind === 'masked' || c.kind === 'flaky').length;
    return Math.max(1, regions - explained);
  };
  add('maxVisualRegions', facts.visualRan ? visual.reduce((n, f) => n + real(f), 0) : null);
  return { evaluatedAt: new Date().toISOString(), budgets, passed: checks.every((c) => c.passed), checks };
}

/**
 * A verdict for a run that failed or was stopped before budgets could be
 * judged. It is written on purpose: a run that produced no evidence must not
 * look like a run that met its budgets.
 */
function unevaluatedVerdict(budgets, reason) {
  const checks = Object.keys(LIMITS)
    .filter((key) => key in budgets)
    .map((key) => ({
      key, label: LIMITS[key].label, limit: budgets[key], actual: null,
      unit: LIMITS[key].unit, passed: false, note: reason,
    }));
  return { evaluatedAt: new Date().toISOString(), budgets, passed: false, reason, checks };
}

module.exports = { readBudgets, writeBudgets, evaluateBudgets, unevaluatedVerdict, LIMITS };
