"use strict";
// Deterministic WCAG and severity mapping for axe-core results. These are pure
// functions so findings can be re-derived, grouped and compared across runs
// without launching a browser.

// axe-core conformance tags: version + level.
const LEVEL_TAGS = {
  wcag2a: { version: "2.0", level: "A" },
  wcag2aa: { version: "2.0", level: "AA" },
  wcag2aaa: { version: "2.0", level: "AAA" },
  wcag21a: { version: "2.1", level: "A" },
  wcag21aa: { version: "2.1", level: "AA" },
  wcag21aaa: { version: "2.1", level: "AAA" },
  wcag22a: { version: "2.2", level: "A" },
  wcag22aa: { version: "2.2", level: "AA" },
  wcag22aaa: { version: "2.2", level: "AAA" },
};
const SEVERITY_ORDER = ["critical", "serious", "moderate", "minor", "unknown"];

// axe tags such as `wcag111` or `wcag1412` encode a success criterion with the
// dots removed: the principle digit, one guideline digit, then the criterion.
function criterion(tag) {
  const match = /^wcag(\d)(\d)(\d+)$/.exec(tag);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

function numericParts(value) {
  return String(value)
    .split(".")
    .map((part) => Number(part) || 0);
}

function compareCriteria(a, b) {
  const left = numericParts(a);
  const right = numericParts(b);
  for (let index = 0; index < 3; index += 1) {
    const difference = left[index] - right[index];
    if (difference) return difference;
  }
  return 0;
}

function severityRank(severity) {
  const index = SEVERITY_ORDER.indexOf(severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
}

// Translate axe rule tags into WCAG success criteria, the strictest stated
// conformance level and the standards versions referenced.
function describe(tags) {
  const list = Array.isArray(tags) ? tags : [];
  const criteria = [];
  const versions = new Set();
  let level = null;
  for (const tag of list) {
    const value = criterion(tag);
    if (value && !criteria.includes(value)) criteria.push(value);
    const meta = LEVEL_TAGS[tag];
    if (meta) {
      versions.add(meta.version);
      if (!level || meta.level.length > level.length) level = meta.level;
    }
  }
  criteria.sort(compareCriteria);
  return { criteria, level, versions: [...versions].sort() };
}

// Aggregate flat findings into reviewable counts. Values the engine did not
// classify stay `unknown` instead of being given an implied severity.
function summarize(findings) {
  const bySeverity = {};
  for (const name of SEVERITY_ORDER) bySeverity[name] = 0;
  const byLevel = { A: 0, AA: 0, AAA: 0, unknown: 0 };
  const criteria = new Set();
  const rules = new Map();
  for (const finding of findings) {
    const severity = SEVERITY_ORDER.includes(finding.severity)
      ? finding.severity
      : "unknown";
    bySeverity[severity] += 1;
    const level = ["A", "AA", "AAA"].includes(finding.wcag?.level)
      ? finding.wcag.level
      : "unknown";
    byLevel[level] += 1;
    for (const value of finding.wcag?.criteria || []) criteria.add(value);
    const key = finding.ruleId || finding.title;
    if (!rules.has(key))
      rules.set(key, {
        ruleId: finding.ruleId || null,
        title: finding.title,
        severity: finding.severity,
        count: 0,
      });
    rules.get(key).count += 1;
  }
  return {
    total: findings.length,
    bySeverity,
    byLevel,
    criteria: [...criteria].sort(compareCriteria),
    rules: [...rules.values()].sort(
      (a, b) =>
        severityRank(a.severity) - severityRank(b.severity) ||
        b.count - a.count ||
        String(a.title).localeCompare(String(b.title)),
    ),
  };
}

// Collapse repeated findings into one reviewable row per fingerprint, keeping
// the occurrence and open/resolved history across runs.
function groupIssues(issues) {
  const groups = new Map();
  for (const issue of issues) {
    const key = issue.fingerprint || issue.id;
    if (!groups.has(key))
      groups.set(key, {
        fingerprint: key,
        ruleId: issue.ruleId || null,
        title: issue.title,
        description: issue.description || "",
        severity: issue.severity,
        wcag: issue.wcag || { criteria: [], level: null, versions: [] },
        helpUrl: issue.helpUrl || null,
        selectors: [],
        issueIds: [],
        runIds: [],
        occurrenceCount: 0,
        openCount: 0,
        resolvedCount: 0,
        firstSeen: issue.createdAt || null,
        lastSeen: issue.createdAt || null,
      });
    const group = groups.get(key);
    group.occurrenceCount += 1;
    if (issue.status === "resolved") group.resolvedCount += 1;
    else group.openCount += 1;
    if (issue.selector && !group.selectors.includes(issue.selector))
      group.selectors.push(issue.selector);
    if (issue.id && !group.issueIds.includes(issue.id))
      group.issueIds.push(issue.id);
    if (issue.runId && !group.runIds.includes(issue.runId))
      group.runIds.push(issue.runId);
    if (!group.description && issue.description)
      group.description = issue.description;
    if (issue.createdAt) {
      if (!group.firstSeen || issue.createdAt < group.firstSeen)
        group.firstSeen = issue.createdAt;
      if (!group.lastSeen || issue.createdAt > group.lastSeen)
        group.lastSeen = issue.createdAt;
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      b.openCount - a.openCount ||
      b.occurrenceCount - a.occurrenceCount ||
      String(a.title).localeCompare(String(b.title)),
  );
}

module.exports = {
  describe,
  summarize,
  groupIssues,
  criterion,
  compareCriteria,
  severityRank,
  SEVERITY_ORDER,
};
