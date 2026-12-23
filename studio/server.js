"use strict";

const path = require("path");

const http = require("http");
const fs = require("fs");
const { spawn, execFile } = require("child_process");
const logger = require("../utils/logger");
const { cleanupBrowserArtifacts } = require("../utils/browser-cleanup");
const {
  generateRuntimeConfigs,
  groupSitesFromUrls,
  parseUrls,
  resolveTestUrl,
  detectReferenceConfigId,
  sanitizeFormDataUrls,
  ENGINE_ARGS,
  browserExecutable,
  CHROME_CANDIDATES,
  firstExistingPath,
} = require("./config-generator");
const {
  establishSessions,
} = require("../engines/visual/runtime/session-login");
const { TEMPLATES, GATE_PRESETS, GATE_COMPONENTS } = require("./templates");
const { fetchSitemap, parseSitemapXml } = require("../engines/link/sitemap");
const {
  PROJECT_ROOT,
  BACKSTOP_DATA,
  PROJECTS_DIR,
} = require("../src/utils/project-paths");

const PORT = Number(process.env.STUDIO_PORT) || 7891;
const { SAVED_CONFIGS_DIR } = require("../src/utils/project-paths");

const CATALOG_PATH = path.join(__dirname, "site-catalog.json");
let _catalogCache = null;

const DEFAULT_CATALOG_ENTRY = {
  cookie: "#onetrust-accept-btn-handler",
  gateType: "cookie-only",
  __default: true,
};

function normalizeCatalog(raw) {
  const providers = raw.providers || {};
  const rawSites = raw.sites || {};
  const sites = {};
  const index = [];

  for (const [host, entry] of Object.entries(rawSites)) {
    const norm = normalizeSiteEntry(host, entry, providers);
    sites[host] = norm;
    index.push({
      host,
      registrableDomain: host.split(".").slice(-2).join("."),
      template: norm.template || "custom",
      confidence: "high",
      innerLoginGate: norm.innerLoginGate
        ? { present: norm.innerLoginGate.present }
        : undefined,
      gateType: entry.gateType,
    });
  }

  return {
    version: raw.version || 1,
    sites,
    index,
    loginProviders: providers,
    summary: { totalSites: index.length },
  };
}

function normalizeSiteEntry(host, entry, providers) {
  const gateType = entry.gateType || "cookie-only";
  const sel = entry.selectors || {};
  const cookieSel = entry.cookie || "#onetrust-accept-btn-handler";

  const hg = {};
  const rec = { host, gateType, __raw: entry };

  // Cookie banners are common enough to make a useful default.
  if (cookieSel) {
    hg.cookie = { present: true, acceptSelector: cookieSel };
  }

  switch (gateType) {
    case "cookie-only":
      break;

    case "gate-popup": {
      const affirm =
        sel.confirm || sel.accept || "button.ui-button.ui-corner-all.ui-widget";
      hg.gateConfirm = { present: true, affirmSelector: affirm };
      rec.template = "access-gate";
      break;
    }

    case "dismiss-popup": {
      hg.gateConfirm = {
        present: true,
        affirmSelector: sel.close || "a.close-popup",
      };
      rec.template = "cookie-banner";
      break;
    }

    case "self-auth-form": {
      const form = {};
      if (sel.role) form.role = { selector: sel.role };
      if (sel.region) form.region = { selector: sel.region };
      if (sel.submit) form.submitSelector = sel.submit;
      if (Object.keys(form).length) hg.form = form;
      rec.template = "access-gate";
      break;
    }

    case "gate-form": {
      const form = {};
      if (sel.openTrigger) form.openTrigger = sel.openTrigger;
      if (sel.role) form.role = { selector: sel.role };
      if (sel.region) form.region = { selector: sel.region };
      if (sel.license) form.license = { selector: sel.license };
      if (sel.submit) form.submitSelector = sel.submit;
      if (Object.keys(form).length) hg.form = form;
      rec.template = "access-gate";
      break;
    }

    case "country-form": {
      const form = {};
      if (sel.country) form.country = { selector: sel.country };
      if (sel.submit) form.submitSelector = sel.submit;
      if (Object.keys(form).length) hg.form = form;
      rec.template = "custom";
      break;
    }

    case "password-wall": {
      rec.innerLoginGate = {
        present: true,
        type: "password-login",
        passFieldSelector: sel.password || "",
        signInSelector: sel.submit || "",
        requiresCredentials: true,
      };
      rec.template = "custom";
      break;
    }

    case "sso-login": {
      hg.cookie = { present: true, acceptSelector: cookieSel };
      rec.innerLoginGate = {
        present: true,
        type: "sso-login",
        signInSelector: sel.signIn || "",
        requiresCredentials: !!entry.requiresCredentials,
      };
      rec.template = "custom";
      break;
    }

    case "external-sso": {
      rec.innerLoginGate = {
        present: true,
        type: "external-sso",
        provider: entry.provider || "sso-provider",
        gatedPaths: ["/"],
      };
      if (entry.provider && providers[entry.provider]) {
        const p = providers[entry.provider];
        rec.innerLoginGate.signInSelector = p.signIn || "";
        rec.innerLoginGate.userFieldSelector = p.username || "";
        rec.innerLoginGate.passFieldSelector = p.password || "";
        rec.innerLoginGate.submitSelector = p.submit || "";
        rec.innerLoginGate.rememberMeSelector = p.rememberMe || "";
      }
      rec.innerLoginGate.requiresCredentials = true;
      rec.template = "access-gate";
      rec.accessModel = "login-portal";
      break;
    }

    case "external-sso-redirect": {
      rec.innerLoginGate = {
        present: true,
        type: "external-sso-redirect",
        requiresCredentials: true,
      };
      rec.template = "custom";
      break;
    }
  }

  rec.homepageGates = hg;
  rec.confidence = "high";
  rec.stabilizerPace = "standard";

  return rec;
}

function loadCatalog() {
  if (_catalogCache) return _catalogCache;
  try {
    const raw = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
    _catalogCache = normalizeCatalog(raw);
  } catch (_) {
    _catalogCache = {
      version: 1,
      sites: {},
      index: [],
      loginProviders: {},
      summary: { totalSites: 0 },
    };
  }
  return _catalogCache;
}

const runState = {
  state: "idle",
  error: null,
  reportPath: null,
  linkReportPath: null,
  auditReportPath: null,
  consoleReportPath: null,
  consoleExcelPath: null,
  imageReportPath: null,
  layoutReportPath: null,
  healthReportPath: null,
  findings: {},
  stage: "",
  plan: null,
  targets: {},
  runBase: "",
  score: null,
  cancelRequested: false,
};

const { buildFindings, scoreRun, buildGraph, readPlan } = require("../engines/report/insights");
const { sealRun, verifyRun } = require("../engines/report/evidence");
const { buildIssues, setTriage } = require("../engines/report/issues");
const { pageReplay } = require("../engines/report/page-replay");
const { siteTimeline } = require("../engines/report/timeline");
const { readBudgets, writeBudgets, evaluateBudgets, unevaluatedVerdict } = require("../engines/report/budgets");
const { createMonitors } = require("./monitors");
const { evidencePack } = require("../engines/report/evidence-pack");

// Finished runs never change: remember what was computed from them.
const { createRunCache, runSignature, historySignature, stamp } = require("./run-cache");
const runCache = createRunCache();
const runSummaries = new Map(); // runDir -> { signature, entry }

// Older runs predate the stored score; compute it once and remember it.
const scoreCache = new Map();
function runScore(runDir, summary) {
  if (typeof summary.score === "number" || summary.score === null && summary.engineScores) return { score: summary.score, engines: summary.engineScores || {} };
  const key = runDir + "@" + (summary.finishedAt || "");
  if (!scoreCache.has(key)) {
    try {
      const s = scoreRun(runDir);
      scoreCache.set(key, { score: s.score, engines: s.engines });
    } catch (_) {
      scoreCache.set(key, { score: null, engines: {} });
    }
  }
  return scoreCache.get(key);
}

/** Every finished run, newest first, with its score. */
function listRuns() {
  const runs = [];
  if (!fs.existsSync(PROJECTS_DIR)) return runs;
  for (const project of fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const runsDir = path.join(PROJECTS_DIR, project.name, "runs");
    if (!fs.existsSync(runsDir)) continue;
    for (const run of fs.readdirSync(runsDir, { withFileTypes: true })) {
      if (!run.isDirectory()) continue;
      const runDir = path.join(runsDir, run.name);
      const signature = stamp(path.join(runDir, "run-summary.json"));
      const known = runSummaries.get(runDir);
      if (known && known.signature === signature) { runs.push(known.entry); continue; }
      const summary = readJsonSafe(path.join(runDir, "run-summary.json"));
      if (!summary || !summary.finishedAt) continue;
      const quality = runScore(runDir, summary);
      if (!summary.pages) {
        try {
          const plan = readPlan(runDir);
          summary.pages = plan.pages.length;
          summary.viewports = plan.viewports.map((v) => v.label);
        } catch (_) {}
      }
      const entry = {
        slug: project.name,
        runId: summary.runId || run.name,
        siteName: summary.siteName || project.name,
        action: summary.action,
        outcome: summary.outcome,
        error: summary.error || null,
        finishedAt: summary.finishedAt,
        startedAt: summary.startedAt,
        durationMs: summary.durationMs || 0,
        checks: summary.checks || null,
        findings: summary.findings || {},
        pages: summary.pages || 0,
        viewports: summary.viewports || [],
        score: quality.score,
        engineScores: quality.engines,
        reports: summary.reports || {},
      };
      runSummaries.set(runDir, { signature, entry });
      runs.push(entry);
    }
  }
  return runs.sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));
}

/** Validate a run request; returns an error message or null. */
function validateRun(formData) {
  if (runState.state === "running") return "A run is already in progress.";
  const urls = parseUrls((formData && formData.urlsRaw) || "");
  const bad = (value) => {
    try {
      const u = new URL(value);
      return !["http:", "https:"].includes(u.protocol) || !u.hostname;
    } catch {
      return true;
    }
  };
  if (!urls.length || urls.some(bad)) return "Add at least one valid http(s) website URL.";
  if (!["test", "reference", "reference-and-test", "links-only", "audit-only", "health-only"].includes(formData.action)) return "Choose a supported check action.";
  if (
    formData.action !== "reference" &&
    !["links-only", "audit-only", "health-only"].includes(formData.action) &&
    !["checkVisual", "checkLinks", "checkImages", "checkConsole", "checkLayout", "checkHealth", "checkA11y", "runAudit"].some((key) => formData[key] === true)
  ) return "Select at least one check.";
  return null;
}

/** Start a run (dashboard or monitor); returns an error message or null. */
function startRun(formData) {
  const error = validateRun(formData);
  if (error) return error;
  // On a shared server a request is not trusted the way your own is.
  const refused = process.env.QL_SERVER === "1" ? serverRunPolicy(formData) : null;
  if (refused) return refused;
  runState.state = "running"; // Reserve before yielding to another request.
  runState.findings = {};
  setImmediate(() => runPipeline(formData));
  return null;
}

const monitors = createMonitors({
  dataDir: BACKSTOP_DATA,
  // Saved setups store the New scan form under formData.
  loadSetup: (slug) => {
    const saved = readJsonSafe(path.join(SAVED_CONFIGS_DIR, `${slug}.json`));
    return saved ? (saved.formData || saved) : null;
  },
  startRun,
  isBusy: () => runState.state === "running",
  issuesFor: (runDir) => buildIssues(runDir, toServeUrl(runDir)),
  onAlert: (alert) => sseSend("monitor-alert", alert),
  log: logger,
});

/**
 * Reads each website's latest run right after start, one at a time and only
 * while nothing else is waiting, so the first Overview is already warm.
 */
function prewarm() {
  let latest = [];
  try {
    const seen = new Set();
    latest = listRuns().filter((r) => !seen.has(r.slug) && seen.add(r.slug)).slice(0, 40);
  } catch (_) { return; }
  const next = () => {
    const r = latest.shift();
    if (!r) return;
    try { issuesJson(path.join(PROJECTS_DIR, r.slug, "runs", r.runId)); } catch (_) { /* unreadable run: the screen will say so */ }
    setTimeout(next, 25).unref();
  };
  setTimeout(next, 25).unref();
}

/** A run's issues with their history, serialised. */
function issuesJson(runDir) {
  return runCache.json("issues", runDir, historySignature(runDir), () => buildIssues(runDir, toServeUrl(runDir)));
}

function runDetail(slug, runId, runDir, serveBase) {
  const summary = readJsonSafe(path.join(runDir, "run-summary.json")) || {};
  const plan = readPlan(runDir);
  const quality = scoreRun(runDir);
  const health = readJsonSafe(path.join(runDir, "health-results.json"));
  const audit = readJsonSafe(path.join(runDir, "audit-results.json"));
  const { thumbName } = require("../engines/report/insights");
  const thumbs = [];
  for (const page of plan.pages || [])
    for (const viewport of plan.viewports || []) {
      const name = thumbName(page.label, viewport.label);
      const healthCheck = ((health && health.pages) || [])
        .find((p) => p.pageLabel === page.label)?.checks?.find((c) => c.viewport === viewport.label);
      thumbs.push({
        label: page.label,
        url: page.url,
        viewport: viewport.label,
        thumb: fs.existsSync(path.join(runDir, "scan-thumbs", name)) ? `${serveBase}/scan-thumbs/${encodeURIComponent(name)}` : null,
        verdict: healthCheck ? healthCheck.verdict : null,
        loadMs: healthCheck ? healthCheck.loadMs : null,
      });
    }
  return {
    slug,
    runId,
    siteName: summary.siteName || slug,
    action: summary.action,
    outcome: summary.outcome || "unknown",
    error: summary.error || null,
    startedAt: summary.startedAt,
    finishedAt: summary.finishedAt,
    durationMs: summary.durationMs || 0,
    checks: summary.checks || plan.checks || {},
    budget: readJsonSafe(path.join(runDir, "budget-results.json")),
    evidenceChain: (readJsonSafe(path.join(runDir, "evidence.json")) || {}).chain || null,
    findings: summary.findings || {},
    incompleteChecks: summary.incompleteChecks || {},
    reports: summary.reports || {},
    plan,
    thumbs,
    score: quality.score,
    grade: quality.grade,
    engineScores: quality.engines,
    vitals: ((audit && audit.results) || []).filter((r) => r.metrics).map((r) => ({ url: r.url, scores: r.scores, metrics: r.metrics })),
  };
}
let activeChild = null;
const sseClients = new Set();

const LOGS_DIR = path.join(BACKSTOP_DATA, "logs");
let currentLogStream = null;
let currentLogPath = null;

function startRunLog(action, slug) {
  try {
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    const d = new Date(),
      p = (n) => String(n).padStart(2, "0");
    const name = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${slug ? slug + "-" : ""}${action || "run"}.log`;
    currentLogPath = path.join(LOGS_DIR, name);
    currentLogStream = fs.createWriteStream(currentLogPath, {
      flags: "a",
      encoding: "utf8",
    });
    currentLogStream.write(
      `# QualityLens run log - ${d.toISOString()} - config=${slug || "-"} action=${action}\n`,
    );
    pruneOldLogs(20);
  } catch (_) {
    currentLogStream = null;
    currentLogPath = null;
  }
}

function writeRunLog(line) {
  if (!currentLogStream) return;
  const d = new Date(),
    p = (n) => String(n).padStart(2, "0");
  try {
    currentLogStream.write(
      `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${line}\n`,
    );
  } catch (_) {
    /* ignore */
  }
}

function endRunLog() {
  if (!currentLogStream) return;
  try {
    currentLogStream.end();
  } catch (_) {
    /* ignore */
  }
  currentLogStream = null;
}

function pruneOldLogs(keep) {
  let files = [];
  try {
    files = fs
      .readdirSync(LOGS_DIR)
      .filter((f) => f.endsWith(".log"))
      .map((f) => ({ f, t: fs.statSync(path.join(LOGS_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
  } catch (_) {
    return;
  }
  files.slice(keep).forEach(({ f }) => {
    try {
      fs.unlinkSync(path.join(LOGS_DIR, f));
    } catch (_) {}
  });
}

function sseSend(event, data) {
  if (event === "log" && data && typeof data.line === "string")
    writeRunLog(data.line);
  else if (event === "error" && data && data.message)
    writeRunLog(`ERROR: ${data.message}`);
  else if (event === "complete") writeRunLog("COMPLETE");
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

const NOISE_RE =
  /(Browser Console Log|BackstopTools have been installed|Hosted Tag Version|x Close Browser|DeprecationWarning|deprecated)/i;
const BENIGN_EPERM_RE =
  /EPERM[^\n]*(CrashpadMetrics-active\.pma|puppeteer_dev_chrome_profile)/i;
const ACTIONABLE_ERROR_RE =
  /(Failed to launch the browser process|Timed out after \d+ ms while waiting for the WS endpoint|Target closed|Protocol error|Navigation timeout|TimeoutError|net::ERR_[A-Z_]+|Could not find (?:Chrome|a suitable browser)|spawn \S+ ENOENT|EPERM|EBUSY|ENOSPC|EMFILE|ECONNRESET|socket hang up)/i;
const RETRYABLE_ERROR_RE =
  /(Failed to launch the browser process|Timed out after \d+ ms while waiting for the WS endpoint|Target closed|Protocol error|EPERM|EBUSY|EMFILE|ECONNRESET|socket hang up|spawn \S+ ENOENT|Navigation timeout of \d+ ms exceeded|net::ERR_TIMED_OUT|net::ERR_CONNECTION_RESET|net::ERR_CONNECTION_REFUSED|net::ERR_NETWORK_CHANGED)/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEBUG = process.env.DEBUG === "true" || process.env.VQA_DEBUG === "true";

function countPngs(dir) {
  let n = 0;
  const walk = (d) => {
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.toLowerCase().endsWith(".png")) n += 1;
    }
  };
  walk(dir);
  return n;
}

function bsMakeSafe(str) {
  return String(str).replace(/[ /]/g, "_");
}
function bsSelectorName(sel) {
  return String(sel).replace(/[^a-z0-9_-]/gi, "");
}
function bsStrip(name) {
  return name.replace(/[^a-z0-9_-]/gi, "");
}

function expectedReferenceFiles(cfg, scenario) {
  const configId = cfg.id || "backstop_default";
  const labelSafe = bsMakeSafe(scenario.label);
  const selectors =
    Array.isArray(scenario.selectors) && scenario.selectors.length
      ? scenario.selectors
      : ["document"];
  const viewports =
    Array.isArray(scenario.viewports) && scenario.viewports.length
      ? scenario.viewports
      : Array.isArray(cfg.viewports)
        ? cfg.viewports
        : [];
  const files = [];
  viewports.forEach((vp, vIndex) => {
    const vpLabel = bsMakeSafe(vp.label != null ? vp.label : vp.name || "");
    selectors.forEach((sel, selectorIndex) => {
      const selLabel = sel === "document" ? "document" : bsSelectorName(sel);
      files.push(
        bsStrip(
          `${configId}_${labelSafe}_${selectorIndex}_${selLabel}_${vIndex}_${vpLabel}`,
        ) + ".png",
      );
    });
  });
  return files;
}

function scenarioFullyCaptured(cfg, scenario, refDirAbs) {
  const files = expectedReferenceFiles(cfg, scenario);
  if (!files.length) return false;
  for (const f of files) {
    let st;
    try {
      st = fs.statSync(path.join(refDirAbs, f));
    } catch (_) {
      return false;
    }
    if (!st.isFile() || st.size <= 0) return false;
  }
  return true;
}

function logLine(line) {
  // Child processes colour their output for terminals; the dashboard shows text.
  const trimmed = line.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+$/, "");
  if (!trimmed) return;
  if (trimmed.startsWith("@@progress ")) {
    try {
      sseSend("progress", JSON.parse(trimmed.slice(11)));
    } catch (_) {}
    return;
  }
  if (trimmed.startsWith("@@target ")) {
    try {
      const target = JSON.parse(trimmed.slice(9));
      if (target.thumb && runState.runBase)
        target.thumb = `${runState.runBase}/${target.thumb}`;
      const key = `${target.label}\n${target.viewport}`;
      runState.targets[key] = { ...(runState.targets[key] || {}), ...target };
      sseSend("target", runState.targets[key]);
    } catch (_) {}
    return;
  }
  if (!DEBUG && NOISE_RE.test(trimmed)) return;
  if (!DEBUG && BENIGN_EPERM_RE.test(trimmed)) return;
  sseSend("log", { line: trimmed });
}

function forceRemoveDir(dir) {
  if (!fs.existsSync(dir)) return;
  const clearReadOnly = (target) => {
    let stat;
    try {
      stat = fs.lstatSync(target);
    } catch (_) {
      return;
    }
    try {
      fs.chmodSync(target, 0o666);
    } catch (_) {}
    if (stat.isDirectory()) {
      let children = [];
      try {
        children = fs.readdirSync(target);
      } catch (_) {
        children = [];
      }
      children.forEach((c) => clearReadOnly(path.join(target, c)));
    }
  };
  clearReadOnly(dir);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (e) {
    logger.warn(`Could not fully remove ${dir}: ${e.message}`);
  }
}

function clearReadOnlyFlags(dir) {
  if (!fs.existsSync(dir)) return;
  const walk = (target) => {
    let stat;
    try {
      stat = fs.lstatSync(target);
    } catch (_) {
      return;
    }
    try {
      fs.chmodSync(target, 0o666);
    } catch (_) {}
    if (stat.isDirectory()) {
      let children = [];
      try {
        children = fs.readdirSync(target);
      } catch (_) {
        children = [];
      }
      children.forEach((c) => walk(path.join(target, c)));
    }
  };
  walk(dir);
}

function safeCopyDir(src, dst) {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dst, { recursive: true });
  let copied = 0;
  const walk = (from, to) => {
    let entries = [];
    try {
      entries = fs.readdirSync(from, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of entries) {
      const fromPath = path.join(from, e.name),
        toPath = path.join(to, e.name);
      if (e.isDirectory()) {
        fs.mkdirSync(toPath, { recursive: true });
        walk(fromPath, toPath);
      } else {
        try {
          if (fs.existsSync(toPath)) {
            try {
              fs.chmodSync(toPath, 0o666);
            } catch (_) {}
          }
          fs.copyFileSync(fromPath, toPath);
          copied += 1;
        } catch (_) {}
      }
    }
  };
  walk(src, dst);
  return copied;
}

function resolveBackstopBin() {
  if (process.env.QUALITYLENS_BACKSTOP_CLI)
    return {
      cmd: process.execPath,
      prefixArgs: [path.resolve(process.env.QUALITYLENS_BACKSTOP_CLI)],
    };
  const forkCli = path.join(
    PROJECT_ROOT,
    "forks",
    "backstopjs",
    "cli",
    "index.js",
  );
  if (fs.existsSync(forkCli))
    return { cmd: process.execPath, prefixArgs: [forkCli] };
  // Installed copies (the desktop app) carry the fork as node_modules/backstopjs
  // and have no npm/npx, so run its CLI with this same Node.
  try {
    return { cmd: process.execPath, prefixArgs: [require.resolve("backstopjs/cli/index.js")] };
  } catch (_) { /* not installed as a package */ }
  const binName = process.platform === "win32" ? "backstop.cmd" : "backstop";
  const localBin = path.join(PROJECT_ROOT, "node_modules", ".bin", binName);
  if (fs.existsSync(localBin)) return { cmd: localBin, prefixArgs: [] };
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  return { cmd: npx, prefixArgs: ["backstop"] };
}

function spawnStreaming(cmd, args, cwd, extraEnv, opts = {}) {
  return new Promise((resolve) => {
    if (runState.cancelRequested) {
      resolve({ code: 1, lastError: "", cancelled: true });
      return;
    }
    // A shell is needed only to launch .cmd/.bat shims on Windows; the visual
    // engine normally runs through node.exe directly, where a shell would let
    // characters such as & in the install path break or inject into the command.
    const useShell = !!opts.shell && process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
    logger.debug(`spawn: ${cmd} ${args.join(" ")} (shell=${useShell})`);

    let child;
    if (useShell) {
      // Concatenate command and arguments into a single string to avoid DEP0190 warning on Windows
      const commandString = `"${cmd}" ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}`;
      child = spawn(commandString, [], {
        cwd: cwd || PROJECT_ROOT,
        env: { ...process.env, ...extraEnv },
        shell: true,
        windowsHide: true,
      });
    } else {
      child = spawn(cmd, args, {
        cwd: cwd || PROJECT_ROOT,
        env: { ...process.env, ...extraEnv },
        shell: false,
        windowsHide: true,
      });
    }
    activeChild = child;

    let stdoutBuf = "",
      stderrBuf = "",
      lastError = "";
    const noteError = (line) => {
      if (ACTIONABLE_ERROR_RE.test(line) && !BENIGN_EPERM_RE.test(line))
        lastError = line.trim().slice(0, 300);
    };

    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString();
      let nl;
      while ((nl = stdoutBuf.indexOf("\n")) >= 0) {
        const line = stdoutBuf.slice(0, nl);
        noteError(line);
        logLine(line);
        stdoutBuf = stdoutBuf.slice(nl + 1);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString();
      let nl;
      while ((nl = stderrBuf.indexOf("\n")) >= 0) {
        const line = stderrBuf.slice(0, nl);
        noteError(line);
        logLine(line);
        stderrBuf = stderrBuf.slice(nl + 1);
      }
    });

    child.on("close", (code) => {
      if (activeChild === child) activeChild = null;
      if (stdoutBuf) {
        noteError(stdoutBuf);
        logLine(stdoutBuf);
      }
      if (stderrBuf) {
        noteError(stderrBuf);
        logLine(stderrBuf);
      }
      resolve({ code: code == null ? 1 : code, lastError });
    });
    child.on("error", (err) => {
      if (activeChild === child) activeChild = null;
      noteError(err.message);
      logLine(`Process error: ${err.message}`);
      resolve({ code: 1, lastError: lastError || err.message });
    });
  });
}

function killActiveChild() {
  const child = activeChild;
  if (!child || child.killed) return;
  try {
    if (process.platform === "win32" && child.pid)
      execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], () => {});
    else child.kill("SIGTERM");
  } catch (_) {}
}

/** This run's BackstopJS config, from the run folder handed to children. */
function backstopConfigFor(env) {
  return path.join((env && env.QL_RUNTIME_DIR) || PROJECT_ROOT, "runtime-backstop.json");
}

async function runBackstop(action, shieldEnv, extraArgs = []) {
  try {
    await cleanupBrowserArtifacts();
  } catch (_) {}
  const { cmd, prefixArgs } = resolveBackstopBin();
  const args = [
    ...prefixArgs,
    action,
    "--config",
    backstopConfigFor(shieldEnv),
    ...extraArgs,
  ];
  // The visual comparator uses the Rust engine when it is built (QL_NATIVE=off disables it).
  let nativeEnv = {};
  try {
    const bin = require("../engines/native/qlens").nativeBinary();
    if (bin) nativeEnv = { QL_NATIVE_BIN: bin };
  } catch (e) {
    sseSend("log", { line: `[QA] ⚠ ${e.message}` });
  }
  return spawnStreaming(cmd, args, PROJECT_ROOT, { ...shieldEnv, ...nativeEnv }, { shell: true });
}

function runCli(subcommand, shieldEnv) {
  const args = ["cli.js", subcommand, "--no-open"];
  return spawnStreaming(process.execPath, args, PROJECT_ROOT, shieldEnv, {
    shell: false,
  });
}

const MAX_RETRYABLE_ATTEMPTS = (() => {
  const n = parseInt(process.env.VQA_MAX_RETRIES || "", 10);
  if (Number.isFinite(n) && n >= 0) return Math.min(n, 10);
  return 4;
})();

const CHUNK_SIZE = (() => {
  const n = parseInt(process.env.VQA_CHUNK_SIZE || "", 10);
  if (Number.isFinite(n) && n >= 1) return Math.min(n, 200);
  return 20;
})();

function chunkArray(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function makeRunId() {
  const d = new Date(),
    p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// "https://www.shop.example.com/a" -> "shop.example.com": the name a person
// would give a scan of that website.
// How progress messages name the checks: words a site owner reads, not ids.
const CHECK_WORDS = { links: "links", images: "images", console: "browser errors", layout: "layout", health: "page health", a11y: "accessibility" };
function listInWords(items) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function siteNameFromUrls(raw) {
  const first = parseUrls(raw || "")[0];
  if (!first) return "";
  try { return new URL(first).hostname.replace(/^www\./i, ""); } catch { return ""; }
}

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Private/loopback/link-local crawl seeds need an explicit opt-in. */
function isPrivateHost(host) {
  let h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
  // IPv4-mapped IPv6 (::ffff:127.0.0.1, or ::ffff:7f00:1 as URL() writes it).
  const mapped = /^::ffff:(?:([\d.]+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(h);
  if (mapped) {
    h = mapped[1] || [parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255, parseInt(mapped[3], 16) >> 8, parseInt(mapped[3], 16) & 255].join(".");
  }
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "::1" ||
    h === "::" ||
    /^(0|127|10|192\.168|169\.254)\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(h) ||
    /^(fc|fd|fe[89ab])/.test(h)
  );
}

/** True when the name itself, or any address it resolves to, is private. */
async function resolvesPrivate(host) {
  if (isPrivateHost(host)) return true;
  try {
    const addrs = await require("dns").promises.lookup(String(host).replace(/^\[|\]$/g, ""), { all: true });
    return addrs.some((a) => isPrivateHost(a.address));
  } catch (_) {
    return false; // unresolvable: the crawl itself will report the failure
  }
}

function toServeUrl(absPath) {
  if (!absPath) return null;
  // Result files are served from BACKSTOP_DATA wherever it physically lives.
  const relData = path.relative(BACKSTOP_DATA, absPath);
  if (relData && relData !== ".." && !relData.startsWith(".." + path.sep) && !path.isAbsolute(relData)) {
    return "/backstop_data/" + relData.split(path.sep).join("/");
  }
  return "/" + path.relative(PROJECT_ROOT, absPath).split(path.sep).join("/");
}

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return null;
  }
}

function reportNote(kind, OUT) {
  try {
    if (kind === "qa") {
      const rj = readJsonSafe(path.join(OUT.testDir, OUT.runId, "report.json"));
      const fails =
        rj && Array.isArray(rj.tests)
          ? rj.tests.filter((t) => t.status === "fail").length
          : 0;
      return fails ? `${fails} diff${fails === 1 ? "" : "s"}` : "";
    }
    if (kind === "link") {
      const s =
        (readJsonSafe(path.join(OUT.runDir, "link-results.json")) || {})
          .summary || {};
      const issues = (s.broken || 0) + (s["env-leak"] || 0);
      return issues ? `${issues} issue${issues === 1 ? "" : "s"}` : "";
    }
    if (kind === "console" || kind === "consoleExcel") {
      const j = readJsonSafe(path.join(OUT.runDir, "console-results.json"));
      const n = j ? j.totalErrors || 0 : 0;
      return n ? `${n} error${n === 1 ? "" : "s"}` : "";
    }
    if (kind === "audit") {
      const a =
        (readJsonSafe(path.join(OUT.runDir, "audit-results.json")) || {})
          .summary || {};
      const parts = [];
      if (a.failedPages) parts.push(`${a.failedPages} not audited`);
      if (a.accessibilityIssuePages)
        parts.push(`${a.accessibilityIssuePages} page(s) with accessibility issues`);
      return parts.join(", ");
    }
    if (kind === "a11y") {
      const a =
        (readJsonSafe(path.join(OUT.runDir, "a11y-results.json")) || {})
          .summary || {};
      return a.rules ? `${a.rules} WCAG rule${a.rules === 1 ? "" : "s"} failing` : "";
    }
    if (kind === "health") {
      const h =
        (readJsonSafe(path.join(OUT.runDir, "health-results.json")) || {})
          .summary || {};
      const parts = [];
      if (h.down) parts.push(`${h.down} down`);
      if (h["needs-review"]) parts.push(`${h["needs-review"]} need review`);
      return parts.join(", ");
    }
    if (kind === "layout") {
      const n = collectFindings(OUT).layout;
      return n ? `${n} issue${n === 1 ? "" : "s"}` : "";
    }
    if (kind === "image") {
      const s =
        (readJsonSafe(path.join(OUT.runDir, "image-results.json")) || {})
          .summary || {};
      const broken = s.broken || 0;
      return broken ? `${broken} broken image${broken === 1 ? "" : "s"}` : "";
    }
  } catch (_) {}
  return "";
}

function emitReportReady(kind, absPath, note) {
  if (!absPath || !fs.existsSync(absPath)) return;
  sseSend("report-ready", { kind, url: toServeUrl(absPath), note: note || "" });
}

function keepRuns() {
  const n = parseInt(process.env.QA_KEEP_RUNS || "", 10);
  return Number.isFinite(n) && n > 0 ? n : 10;
}

function pruneOldRuns(configDir, keepN) {
  if (!configDir) return;
  const runsDir = path.join(configDir, "runs");
  let names = [];
  try {
    names = fs
      .readdirSync(runsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch (_) {
    return;
  }
  if (names.length <= keepN) return;
  names.sort();
  const remove = names.slice(0, names.length - keepN);
  remove.forEach((name) => {
    try {
      forceRemoveDir(path.join(runsDir, name));
    } catch (_) {}
  });
  if (remove.length)
    sseSend("log", {
      line: `[QA] Retention: removed ${remove.length} old run(s) for this config, keeping the latest ${keepN}.`,
    });
}

async function runBackstopStage(action, shieldEnv, extraArgs = [], tune = null) {
  const maxRetries =
    tune && tune.maxRetries != null ? tune.maxRetries : MAX_RETRYABLE_ATTEMPTS;
  let result = await runBackstop(action, shieldEnv, extraArgs);
  let attempt = 0;
  while (
    result.code !== 0 &&
    result.lastError &&
    RETRYABLE_ERROR_RE.test(result.lastError) &&
    attempt < maxRetries && !runState.cancelRequested
  ) {
    attempt += 1;
    const resuming = extraArgs.includes("-i") || extraArgs.includes("--i");
    sseSend("log", {
      line: `[QA] Transient failure detected (${result.lastError.slice(0, 120)}). Cleaning up and ${resuming ? "RESUMING (already-captured images are kept)" : "retrying"} — attempt ${attempt} of ${maxRetries}...`,
    });
    await sleep(2000 + attempt * 1500);
    result = await runBackstop(action, shieldEnv, extraArgs);
  }
  result.attempts = attempt + 1;
  return result;
}

function failureHint(lastError) {
  if (!lastError) return "";
  if (/EPERM|EBUSY|rmdir|unlink|ENOSPC/i.test(lastError))
    return " This looks like a file lock. Pause file syncing or antivirus scanning, then run again.";
  if (
    /Failed to launch the browser process|Target closed|Protocol error|spawn \S+ ENOENT/i.test(
      lastError,
    )
  )
    return " The headless browser could not start. Close other Chrome windows and run again; if it persists, reinstall dependencies (npm install).";
  if (/Navigation timeout|TimeoutError|net::ERR_[A-Z_]+/i.test(lastError))
    return " A page failed to load in time. Check the URL/network or raise the timeout, then run again.";
  return "";
}

function describeFailure(stage, lastError) {
  const cause = lastError
    ? `: ${lastError}`
    : " (non-zero exit — see the log above for details)";
  return `${stage} failed${cause}.${failureHint(lastError)}`;
}

async function captureReferenceResume(refDir, shieldEnv, beforeCount) {
  const cfgPath = backstopConfigFor(shieldEnv);
  const fullCfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const allScenarios = Array.isArray(fullCfg.scenarios)
    ? fullCfg.scenarios
    : [];
  const totalScenarios = allScenarios.length;
  const pendingScenarios = () =>
    allScenarios.filter((s) => !scenarioFullyCaptured(fullCfg, s, refDir));

  const initialPending = pendingScenarios();
  const alreadyDone = totalScenarios - initialPending.length;
  if (initialPending.length === 0) {
    sseSend("log", {
      line: `[QA] All ${totalScenarios} scenario(s) already captured — nothing to do (resume).`,
    });
    return;
  }
  if (alreadyDone > 0) {
    sseSend("log", {
      line: `[QA] Resume: ${alreadyDone}/${totalScenarios} scenario(s) already on disk; capturing the remaining ${initialPending.length} in chunks of up to ${CHUNK_SIZE} (already-captured images are kept).`,
    });
  } else {
    sseSend("log", {
      line: `[QA] Capturing ${totalScenarios} reference scenario(s) in chunks of up to ${CHUNK_SIZE} (resume-safe: progress is kept if interrupted)...`,
    });
  }

  const maxPasses = MAX_RETRYABLE_ATTEMPTS + 1;
  let lastError = "",
    lastNonZero = false;
  try {
    for (let pass = 1; pass <= maxPasses; pass += 1) {
      if (runState.cancelRequested) break;
      const pending = pendingScenarios();
      if (pending.length === 0) break;
      if (pass > 1)
        sseSend("log", {
          line: `[QA] Resume pass ${pass}: ${pending.length} scenario(s) still to capture...`,
        });

      const slices = chunkArray(pending, CHUNK_SIZE);
      const remainBefore = pending.length;
      lastError = "";
      lastNonZero = false;

      for (let i = 0; i < slices.length; i += 1) {
        if (runState.cancelRequested) break;
        const sliceMissing = slices[i].filter(
          (s) => !scenarioFullyCaptured(fullCfg, s, refDir),
        );
        if (!sliceMissing.length) continue;

        const chunkCfg = { ...fullCfg, scenarios: sliceMissing };
        fs.writeFileSync(cfgPath, JSON.stringify(chunkCfg, null, 2), "utf8");
        clearReadOnlyFlags(refDir);

        sseSend("log", {
          line: `[QA] Reference chunk ${i + 1}/${slices.length}: ${sliceMissing.length} scenario(s)...`,
        });
        sseSend("progress", {
          phase: "reference",
          current: i + 1,
          total: slices.length,
        });
        const r = await runBackstopStage("reference", shieldEnv, ["-i"]);
        if (r.code !== 0) {
          lastNonZero = true;
          lastError = r.lastError || lastError;
          sseSend("log", {
            line: `[QA] ⚠ Reference chunk ${i + 1} did not fully complete (${(r.lastError || "unknown").slice(0, 120)}). Continuing with the remaining chunks.`,
          });
        }
      }

      const remainAfter = pendingScenarios().length;
      const capturedThisPass = remainBefore - remainAfter;
      if (remainAfter === 0) {
        sseSend("log", {
          line: `[QA] Resume complete: all ${totalScenarios} scenario(s) captured.`,
        });
        break;
      }
      if (!lastNonZero) {
        sseSend("log", {
          line: `[QA] Resume: ${remainAfter} scenario(s) could not be captured after a clean pass (they likely error on load). Captured ${capturedThisPass} this pass; stopping.`,
        });
        break;
      }
      const retryable = lastError && RETRYABLE_ERROR_RE.test(lastError);
      if (!retryable) break;
      if (capturedThisPass <= 0 && pass >= 2) {
        sseSend("log", {
          line: `[QA] Resume: no progress on pass ${pass} (${remainAfter} still missing). Stopping to avoid a loop.`,
        });
        break;
      }
      if (pass < maxPasses) {
        sseSend("log", {
          line: `[QA] Transient failure (${lastError.slice(0, 120)}). Captured ${Math.max(capturedThisPass, 0)} this pass, ${remainAfter} left. Cleaning up and resuming — pass ${pass + 1} of ${maxPasses}...`,
        });
        await sleep(2000 + pass * 1500);
      }
    }
  } finally {
    fs.writeFileSync(cfgPath, JSON.stringify(fullCfg, null, 2), "utf8");
  }

  const stillMissing = pendingScenarios().length;
  const afterCount = countPngs(refDir);
  if (stillMissing > 0 && lastNonZero)
    throw new Error(describeFailure("Reference capture", lastError));
  if (afterCount > beforeCount) {
    sseSend("log", {
      line: `[QA] Reference images: ${beforeCount} → ${afterCount} (resume captured ${afterCount - beforeCount} missing; nothing deleted).`,
    });
  } else {
    sseSend("log", {
      line: `[QA] Reference captured: ${afterCount} image(s) (resume; nothing deleted).`,
    });
  }
}

/**
 * Flake check: re-capture each failing page once and compare the retry with
 * the first capture. Regions that differ between two captures moments apart
 * are unstable (clocks, carousels, ads), not regressions; the finding says
 * so and suggests a mask. Results: <run>/flake-check.json. The retry images
 * are compared and then deleted.
 */
async function flakeCheck(shieldEnv, OUT, tune) {
  const testRun = path.join(OUT.testDir, OUT.runId);
  const report = readJsonSafe(path.join(testRun, "report.json"));
  const manifest = readJsonSafe(path.join(testRun, "qualitylens-review.json"));
  if (!report || !manifest) return;
  const failing = (report.tests || []).filter((t) => t.status === "fail" && t.pair);
  if (!failing.length || failing.length > 20) {
    if (failing.length > 20) sseSend("log", { line: `[QA] Flake check skipped: ${failing.length} changed screenshots (limit 20).` });
    return;
  }
  const byHash = new Map((manifest.images || []).map((i) => [i.testHash, i.fileName]));
  const files = failing.map((t) => byHash.get(path.basename(String(t.pair.test || "").replace(/\\/g, "/"), ".png"))).filter(Boolean);
  const labels = new Set(failing.map((t) => t.pair.label));
  const cfgPath = backstopConfigFor(shieldEnv);
  const fullCfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const retryRoot = path.join(OUT.runDir, ".flake-retry");
  const retryId = `${OUT.runId}r`;
  const rel = (p) => path.relative(PROJECT_ROOT, p);
  sseSend("log", { line: `[QA] Flake check: re-capturing ${labels.size} page(s) once to separate unstable areas from real changes…` });
  try {
    fs.writeFileSync(cfgPath, JSON.stringify({
      ...fullCfg,
      dynamicTestId: retryId,
      scenarios: fullCfg.scenarios.filter((sc) => labels.has(sc.label)),
      paths: { ...fullCfg.paths, bitmaps_test: rel(path.join(retryRoot, "bitmaps_test")), html_report: rel(path.join(retryRoot, "html")), ci_report: rel(path.join(retryRoot, "ci")) },
    }, null, 2), "utf8");
    // The retry must not overwrite the run's element maps.
    await runBackstopStage("test", { ...shieldEnv, QL_ELEMENT_MAP_DIR: path.join(retryRoot, "maps") }, [], tune);
  } finally {
    fs.writeFileSync(cfgPath, JSON.stringify(fullCfg, null, 2), "utf8");
  }
  if (runState.cancelRequested) throw new RunCancelled();
  const retryDir = path.join(retryRoot, "bitmaps_test", retryId);
  // Keep a record of pairs we could not re-capture: an unchecked pair must
  // never be read as "stable, therefore a real regression".
  const pairs = files.map((f) =>
    fs.existsSync(path.join(retryDir, f))
      ? { fileName: f, reference: path.join(testRun, f), test: path.join(retryDir, f) }
      : { fileName: f, missing: true },
  );
  const comparable = pairs.filter((p) => !p.missing);
  const results = pairs.filter((p) => p.missing).map((p) => ({ fileName: p.fileName, stable: null, reason: "retry capture missing" }));
  const options = { mode: "pixel", maxMismatch: 0, minTileSSIM: -1, heatmap: false };
  const { nativeBinary, runNative } = require("../engines/native/qlens");
  if (nativeBinary() && comparable.length) {
    const input = path.join(retryRoot, "pairs.json");
    fs.writeFileSync(input, JSON.stringify(comparable.map((p) => ({ reference: p.reference, test: p.test, options }))));
    const { result } = await runNative(["diff-batch", input], { timeoutMs: 300000 });
    (result.results || []).forEach((r, i) => results.push({ fileName: comparable[i].fileName, regions: (r.diff && r.diff.regions) || [], changedPixels: (r.diff && r.diff.changedPixels) || 0 }));
  } else {
    const { comparePixels, decode } = (() => { try { return require("backstopjs/core/qualitylens/compare"); } catch (_) { return {}; } })();
    for (const p of comparable) {
      try {
        const d = comparePixels && decode ? comparePixels(decode(p.reference), decode(p.test), options) : null;
        const diff = d && (d.diff || d);
        results.push({ fileName: p.fileName, regions: [], changedPixels: diff ? diff.changedPixels || 0 : 0 });
      } catch (_) { /* unreadable pair */ }
    }
  }
  const out = {
    checkedAt: new Date().toISOString(),
    pairs: results.map((r) => ({ ...r, stable: r.stable === undefined ? r.changedPixels === 0 : r.stable })),
  };
  fs.writeFileSync(path.join(OUT.runDir, "flake-check.json"), JSON.stringify(out, null, 2));
  fs.rmSync(retryRoot, { recursive: true, force: true });
  const unstable = out.pairs.filter((p) => p.stable === false).length;
  sseSend("log", { line: `[QA] Flake check: ${unstable} of ${out.pairs.length} changed screenshot(s) also change between two captures of the same page.` });
}

async function captureTestChunked(shieldEnv, testDir, runId, tune = null) {
  const chunkSize = (tune && tune.chunkSize) || CHUNK_SIZE;
  const cfgPath = backstopConfigFor(shieldEnv);
  const fullCfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const allScenarios = Array.isArray(fullCfg.scenarios)
    ? fullCfg.scenarios
    : [];
  const slices = chunkArray(allScenarios, chunkSize);
  const reportJsonPath = path.join(
    testDir || path.join(BACKSTOP_DATA, "bitmaps_test"),
    runId,
    "report.json",
  );

  let failedChunks = 0;
  sseSend("log", {
    line: `[QA] Running visual comparison in ${slices.length} chunk(s) of up to ${chunkSize} scenario(s) (shared run id ${runId} — chunks merge into one report)...`,
  });

  try {
    for (let i = 0; i < slices.length; i += 1) {
      if (runState.cancelRequested) break;
      const slice = slices[i];
      const chunkCfg = { ...fullCfg, dynamicTestId: runId, scenarios: slice };
      fs.writeFileSync(cfgPath, JSON.stringify(chunkCfg, null, 2), "utf8");

      sseSend("log", {
        line: `[QA] Chunk ${i + 1}/${slices.length}: ${slice.length} scenario(s)...`,
      });
      sseSend("progress", {
        phase: "compare",
        current: i + 1,
        total: slices.length,
      });
      const { code, lastError } = await runBackstopStage(
        "test",
        shieldEnv,
        [],
        tune,
      );
      if (code !== 0 && lastError && RETRYABLE_ERROR_RE.test(lastError)) {
        failedChunks += 1;
        sseSend("log", {
          line: `[QA] ⚠ Chunk ${i + 1} failed after retries (${lastError.slice(0, 120)}). Continuing with remaining chunks.`,
        });
      }
    }
  } finally {
    fs.writeFileSync(cfgPath, JSON.stringify(fullCfg, null, 2), "utf8");
  }

  if (runState.cancelRequested) throw new RunCancelled();
  if (!fs.existsSync(reportJsonPath))
    throw new Error(
      describeFailure(
        "Visual comparison",
        `no merged report.json produced at ${path.relative(PROJECT_ROOT, reportJsonPath)} (all ${slices.length} chunk(s) failed to capture).`,
      ),
    );
  if (failedChunks > 0)
    sseSend("log", {
      line: `[QA] ${failedChunks} of ${slices.length} chunk(s) did not complete — the report covers the chunks that did.`,
    });
  return { runId, reportJsonPath, chunks: slices.length, failedChunks };
}

function stripPasswords(formData) {
  const clone = JSON.parse(JSON.stringify(formData || {}));
  if (clone.shieldAuth) clone.shieldAuth.password = "";
  if (clone.referenceShieldAuth) clone.referenceShieldAuth.password = "";
  if (clone.innerLoginCreds) delete clone.innerLoginCreds;
  // Site headers often carry an allowlist secret: kept for this run only.
  if (clone.siteHeaders) delete clone.siteHeaders;
  if (Array.isArray(clone.siteGroups)) {
    clone.siteGroups.forEach((g) => {
      if (g && g.login) {
        delete g.login.username;
        delete g.login.password;
      }
    });
  }
  return clone;
}

async function establishLoginSessions(formData) {
  const cookiePath = path.join(BACKSTOP_DATA, "cookies.json");
  const clearCookies = () => {
    try {
      fs.writeFileSync(cookiePath, "[]", { encoding: "utf8", mode: 0o600 });
    } catch (_) {}
  };
  const groups = Array.isArray(formData.siteGroups) ? formData.siteGroups : [];
  const creds =
    formData.innerLoginCreds && typeof formData.innerLoginCreds === "object"
      ? formData.innerLoginCreds
      : {};

  const liveUrls = parseUrls(formData.urlsRaw);
  const compareMode = formData.compareMode || "baseline";
  const pairMode =
    compareMode === "cross-env" &&
    formData.crossEnvPairMode === "different-sites";
  let testUrls = [];
  if (pairMode) testUrls = parseUrls(formData.testUrlsRaw);
  else if (compareMode === "cross-env")
    testUrls = liveUrls.map((u) =>
      resolveTestUrl(u, formData.siteGroups, formData.testBaseUrl),
    );
  const allUrls = liveUrls.concat(testUrls).filter(Boolean);

  const bareHost = (h) =>
    String(h || "")
      .toLowerCase()
      .replace(/^www\./, "");
  const logins = [];
  for (const g of groups) {
    const L = g && g.login;
    if (!L || !L.enabled) continue;
    const cred = creds[g.key];
    if (!cred || !cred.username) continue;
    const hosts = (g.hosts || []).map(bareHost).filter(Boolean);
    if (!hosts.length) continue;

    const origins = new Map();
    for (const url of allUrls) {
      let u;
      try {
        u = new URL(url);
      } catch (_) {
        continue;
      }
      const h = bareHost(u.hostname);
      if (!hosts.some((gh) => h === gh || h.endsWith("." + gh))) continue;
      if (!origins.has(u.origin)) origins.set(u.origin, url);
    }
    for (const [origin, verifyUrl] of origins) {
      const startPath = L.loginStartPath || "";
      logins.push({
        credentialKey: g.key || "",
        appOrigin: origin,
        loginStartUrl: startPath ? origin + startPath : verifyUrl || origin,
        verifyUrl,
        signInSelector: L.signInSelector || "",
        userSelector: L.userSelector || "",
        passSelector: L.passSelector || "",
        submitSelector: L.submitSelector || "",
        rememberMeSelector: L.rememberMeSelector || "",
        loginType: L.type || "",
        user: cred.username,
        pass: cred.password || "",
        formTimeoutMs: 30000,
        navTimeoutMs: 60000,
      });
    }
  }

  if (!logins.length) {
    clearCookies();
    return;
  }

  sseSend("log", {
    line: `[QA] Inner login: establishing a session for ${logins.length} origin(s) before capture — logs in ONCE, then every gated page is captured with that session...`,
  });
  const executablePath = browserExecutable({});
  try {
    const { results, cookieCount } = await establishSessions({
      logins,
      cookiePath,
      executablePath,
      engineArgs: ENGINE_ARGS.slice(),
      log: (m) => sseSend("log", { line: m }),
    });
    for (const r of results) {
      if (r.ok)
        sseSend("log", {
          line: `[QA] ✓ Inner login OK (${r.key}) — session captured; gated pages will render authenticated.`,
        });
      else
        sseSend("log", {
          line: `[QA] ⚠ Inner login FAILED (${r.key}): ${r.reason || "unknown"}. Gated pages will show the access-denied/login screen — check the credentials and the login field selectors.`,
        });
    }
    if (!cookieCount)
      sseSend("log", {
        line: "[QA] ⚠ No session cookies captured — gated pages will not be authenticated this run.",
      });
  } catch (e) {
    clearCookies();
    sseSend("log", {
      line: `[QA] ⚠ Inner-login step error: ${e && e.message ? e.message : e}. Proceeding without a session.`,
    });
  }
}

class RunCancelled extends Error {
  constructor() {
    super("Run stopped.");
    this.cancelled = true;
  }
}

/** Throw between stages so Stop ends the whole run, not just one child. */
function assertNotCancelled() {
  if (runState.cancelRequested) throw new RunCancelled();
}

/** The checks a request actually asks for, after the action is applied. */
function resolveChecks(formData) {
  const action = formData.action || "test";
  const only = (flag) => ({
    visual: false,
    links: flag === "links",
    images: false,
    console: false,
    layout: false,
    health: flag === "health",
    a11y: false,
    audit: flag === "audit",
  });
  if (action === "links-only") return only("links");
  if (action === "audit-only") return only("audit");
  if (action === "health-only") return only("health");
  if (action === "reference") return only("none");
  return {
    visual: formData.checkVisual === true,
    links: formData.checkLinks === true,
    images: formData.checkImages === true,
    console: formData.checkConsole === true,
    layout: formData.checkLayout === true,
    health: formData.checkHealth === true,
    a11y: formData.checkA11y === true,
    audit: formData.runAudit === true,
  };
}

const REPORT_KEYS = {
  qa: "reportPath",
  link: "linkReportPath",
  image: "imageReportPath",
  console: "consoleReportPath",
  consoleExcel: "consoleExcelPath",
  layout: "layoutReportPath",
  health: "healthReportPath",
  a11y: "a11yReportPath",
  audit: "auditReportPath",
};

function resetRunReports() {
  for (const key of Object.values(REPORT_KEYS)) runState[key] = null;
}

function currentReportUrls() {
  const reports = {};
  for (const [kind, key] of Object.entries(REPORT_KEYS)) {
    if (runState[key] && fs.existsSync(runState[key]))
      reports[kind] = toServeUrl(runState[key]);
  }
  return reports;
}

async function runPipeline(formData) {
  // URL userinfo is a credential: remove it before any config, plan, setup or
  // report is written. Passwords belong only in the per-run environment.
  formData = sanitizeFormDataUrls(formData);
  runState.state = "running";
  runState.error = null;
  runState.findings = {};
  runState.stage = "";
  runState.partialChunks = 0;
  runState.cancelRequested = false;
  runState.plan = null;
  runState.targets = {};
  runState.runBase = "";
  runState.score = null;
  resetRunReports();

  const action = formData.action || "test";
  const runStartedAt = Date.now();
  const runId = makeRunId();
  const fromSavedConfig = !!formData.configSlug;
  // An unnamed scan is named after its website, so it reads as that site in
  // every list and its folder is findable; "adhoc" stays a last resort.
  if (!fromSavedConfig && !String(formData.siteName || "").trim())
    formData.siteName = siteNameFromUrls(formData.urlsRaw) || "";
  let slug = slugify(formData.configSlug || formData.siteName || "") || "adhoc";
  if (
    !fromSavedConfig &&
    slug !== "adhoc" &&
    fs.existsSync(path.join(SAVED_CONFIGS_DIR, slug + ".json"))
  )
    slug = slug + "-adhoc";
  formData._runId = runId;
  formData.configSlug = slug;
  if (!formData.siteName) formData.siteName = slug;

  const checks = resolveChecks(formData);
  // The generator reads the same flags, so both sides agree on what runs.
  formData.checkVisual = checks.visual;
  formData.checkLinks = checks.links;
  formData.checkImages = checks.images;
  formData.checkConsole = checks.console;
  formData.checkLayout = checks.layout;
  formData.checkHealth = checks.health;
  formData.checkA11y = checks.a11y;
  formData.runAudit = checks.audit;
  const scanChecks = ["links", "images", "console", "layout", "health", "a11y"].filter(
    (name) => checks[name],
  );

  const stage = (pct, id, label) => {
    runState.stage = id;
    sseSend("progress", { pct, stage: id, label });
  };

  let OUT = null;
  let failure = null;
  startRunLog(action, slug);
  try {
    const generated = generateRuntimeConfigs(formData, PROJECT_ROOT);
    if (!generated.scenarios || !generated.scenarios.length)
      throw new Error(
        "No valid URLs to run — add at least one http(s) URL and try again.",
      );

    // Absolute paths, straight from the single source of truth.
    const o = generated.runtimeConfig.output || {};
    const abs = (rel) => (rel ? path.join(PROJECT_ROOT, rel) : null);
    OUT = {
      slug: generated.runtimeConfig.siteSlug || slug,
      runId,
      configDir: o.base || null,
      runDir: o.run || null,
      referenceDir: abs(generated.referenceDir),
      testDir: o.bitmapsTest || null,
      htmlReportDir: o.htmlReportDir || null,
      linkReport: o.linkReport || null,
      imageReport: o.imageReport || null,
      consoleReport: o.consoleReport || null,
      consoleExcel: o.consoleExcel || null,
      layoutReport: o.layoutReport || null,
      healthReport: o.healthReport || null,
      a11yReport: o.a11yReport || null,
      auditReport: o.auditReport || null,
    };
    if (OUT.runDir) fs.mkdirSync(OUT.runDir, { recursive: true });

    // The plan drives the live matrix: every page × screen the run will check.
    const planScan = generated.runtimeConfig.scan || {};
    runState.runBase = toServeUrl(OUT.runDir) || "";
    runState.plan = {
      slug: OUT.slug,
      runId,
      siteName: formData.siteName,
      action,
      startedAt: new Date(runStartedAt).toISOString(),
      checks: { ...checks },
      pages: (planScan.pages || []).map((p) => ({ label: p.label, url: p.url })),
      viewports: (planScan.viewports || []).map((v) => ({ label: v.label, width: v.width, height: v.height })),
    };
    for (const page of runState.plan.pages)
      for (const viewport of runState.plan.viewports)
        runState.targets[`${page.label}\n${viewport.label}`] = { label: page.label, viewport: viewport.label, state: "queued" };
    try {
      fs.writeFileSync(path.join(OUT.runDir, "run-plan.json"), JSON.stringify(runState.plan, null, 2), "utf8");
    } catch (_) {}
    sseSend("plan", { ...runState.plan, targets: Object.values(runState.targets) });

    try {
      if (OUT.configDir) {
        fs.mkdirSync(OUT.configDir, { recursive: true });
        fs.writeFileSync(
          path.join(OUT.configDir, "config.json"),
          JSON.stringify(
            {
              slug: OUT.slug,
              name: formData.siteName || OUT.slug,
              lastRunId: runId,
              lastRunAt: new Date().toISOString(),
              form: stripPasswords(formData),
            },
            null,
            2,
          ),
          "utf8",
        );
      }
    } catch (_) {}

    const scan = generated.runtimeConfig.scan || {};
    sseSend("log", {
      line: `[QA] ${(scan.pages || []).length} page(s) × ${(scan.viewports || []).length} screen size(s). Checks: ${
        Object.entries(checks)
          .filter(([, on]) => on)
          .map(([name]) => name)
          .join(", ") || (action === "reference" ? "baseline capture" : "none")
      }.`,
    });
    if (OUT.runDir)
      sseSend("log", {
        line: `[QA] Output → ${path.relative(PROJECT_ROOT, OUT.runDir)}`,
      });

    // ── Credentials and tunables: memory and child environment only ─────────
    // Every child process reads this run's own configuration.
    const shieldEnv = { QL_RUNTIME_DIR: generated.runtimeDir };
    if (formData.shieldAuth && formData.shieldAuth.username) {
      shieldEnv.SHIELD_USER = formData.shieldAuth.username;
      shieldEnv.SHIELD_PASS = formData.shieldAuth.password || "";
    }
    if (formData.referenceShieldAuth && formData.referenceShieldAuth.username) {
      shieldEnv.SHIELD_REF_USER = formData.referenceShieldAuth.username;
      shieldEnv.SHIELD_REF_PASS = formData.referenceShieldAuth.password || "";
    }
    if (
      formData.innerLoginCreds &&
      typeof formData.innerLoginCreds === "object"
    ) {
      for (const [k, cred] of Object.entries(formData.innerLoginCreds)) {
        if (!cred || !cred.username) continue;
        const norm =
          "INNER_LOGIN__" +
          String(k)
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, "_");
        shieldEnv[norm + "__USER"] = cred.username;
        shieldEnv[norm + "__PASS"] = cred.password || "";
      }
    }

    // Site headers (an allowlist token for a CDN or bot manager): only to the
    // hosts of the pages this run checks, never to third parties.
    if (Array.isArray(formData.siteHeaders) && formData.siteHeaders.length) {
      const headers = {};
      for (const h of formData.siteHeaders) {
        if (h && typeof h.name === "string" && h.name.trim() && typeof h.value === "string") headers[h.name.trim()] = h.value;
      }
      const hosts = new Set();
      for (const page of [...(scan.pages || []), ...((generated.runtimeConfig.visual && generated.runtimeConfig.visual.pages) || [])]) {
        for (const u of [page && page.url, page && page.referenceUrl]) {
          try { if (u) hosts.add(new URL(u).hostname.toLowerCase()); } catch (_) {}
        }
      }
      for (const u of [...parseUrls(formData.urlsRaw || ""), formData.testBaseUrl]) {
        try { if (u) hosts.add(new URL(u).hostname.toLowerCase()); } catch (_) {}
      }
      for (const g of Array.isArray(formData.siteGroups) ? formData.siteGroups : []) {
        for (const h of (g && g.hosts) || []) if (typeof h === "string" && /^[a-z0-9.-]+$/i.test(h)) hosts.add(h.toLowerCase());
      }
      if (Object.keys(headers).length && hosts.size) {
        shieldEnv.QL_SITE_HEADERS = JSON.stringify({ headers, hosts: [...hosts] });
        sseSend("log", { line: `[QA] ${Object.keys(headers).length} site header(s) will be sent to ${[...hosts].join(", ")} only.` });
      }
    }

    const adv = formData.advancedSettings || {};
    const tune = resolveRunTuning(adv);
    if (adv.gateProbeMs) shieldEnv.VQA_GATE_PROBE_MS = String(adv.gateProbeMs);
    if (adv.gateNavTimeoutMs)
      shieldEnv.VQA_GATE_NAV_TIMEOUT_MS = String(adv.gateNavTimeoutMs);
    if (adv.stabilityTimeoutMs)
      shieldEnv.VISUAL_STABILITY_TIMEOUT_MS = String(adv.stabilityTimeoutMs);
    if (adv.lazyLoadTimeoutMs)
      shieldEnv.VQA_LAZYLOAD_TIMEOUT_MS = String(adv.lazyLoadTimeoutMs);
    if (adv.fontTimeoutMs)
      shieldEnv.VQA_FONT_TIMEOUT_MS = String(adv.fontTimeoutMs);
    if (adv.auditRuns) shieldEnv.QA_AUDIT_RUNS = String(adv.auditRuns);
    if (adv.auditRetries != null && adv.auditRetries !== "")
      shieldEnv.QA_AUDIT_RETRIES = String(adv.auditRetries);

    const captureReference = async () => {
      const refDir = OUT.referenceDir;
      // The fork owns the transaction against the real baseline directory:
      // it stages the capture, archives the previous version and rolls back
      // on failure. An outer delete/copy would bypass all of that.
      sseSend("log", {
        line: "[QA] Capturing a versioned baseline (the previous one is archived, and kept if this fails)…",
      });
      const { code, lastError } = await runBackstopStage(
        "reference",
        shieldEnv,
        formData.resumeReference === true ? ["-i"] : [],
        tune,
      );
      assertNotCancelled();
      if (code !== 0)
        throw new Error(describeFailure("Baseline capture", lastError));
      if (countPngs(refDir) === 0)
        throw new Error("Baseline capture produced no images.");
      sseSend("log", {
        line: `[QA] Baseline saved: ${countPngs(refDir)} image(s).`,
      });
    };

    // A report step never aborts the run: the missing report is reported at
    // the end together with every other check.
    const reportStep = async (kind, subcommand, reportPath, messages) => {
      assertNotCancelled();
      // Lighthouse drives its own browser over a local port; on a server that
      // one connection must not go through the egress filter.
      const direct = kind === "audit" && process.env.QL_EGRESS_PROXY ? { NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" } : {};
      const { code } = await runCli(subcommand, { ...shieldEnv, ...direct });
      assertNotCancelled();
      if (reportPath && fs.existsSync(reportPath)) {
        runState[REPORT_KEYS[kind]] = reportPath;
        sseSend("log", { line: code === 0 ? messages.clean : messages.found });
        emitReportReady(kind, reportPath, reportNote(kind, OUT));
      } else {
        sseSend("log", { line: `[QA] ⚠ ${messages.missing}` });
      }
      return code;
    };

    // ── 1. Sessions ──────────────────────────────────────────────────────────
    if (action !== "audit-only" || hasLoginGroups(formData)) {
      stage(5, "auth", "Preparing sign-in sessions…");
      await establishLoginSessions(formData);
      assertNotCancelled();
    }

    // ── 2. Visual ────────────────────────────────────────────────────────────
    if (action === "reference") {
      stage(20, "visual", "Capturing the baseline screenshots…");
      await captureReference();
    } else if (checks.visual) {
      const referenceConfig = readJsonSafe(generated.backstopConfigPath);
      const crossEnv = formData.compareMode === "cross-env";
      const hasReference = countPngs(OUT.referenceDir) > 0;
      const completeReference =
        hasReference &&
        generated.scenarios.every((s) =>
          scenarioFullyCaptured(referenceConfig, s, OUT.referenceDir),
        );
      // A saved baseline must survive ordinary runs. Only an explicit baseline
      // capture, or a site-to-site comparison, replaces it.
      if (!crossEnv && hasReference && !completeReference)
        throw new Error(
          "The saved baseline does not cover these pages and screen sizes. Use “Replace saved screenshots” to update it on purpose, or restore the previous selection.",
        );
      if (!crossEnv && !hasReference && action === "test")
        throw new Error(
          "There is no saved baseline for this website yet. Choose “Compare — create baseline only if missing”, or capture a baseline first.",
        );
      if (crossEnv || !hasReference) {
        stage(15, "visual", crossEnv ? "Capturing the source website…" : "Capturing the first baseline…");
        await captureReference();
        assertNotCancelled();
      }
      stage(35, "visual", "Capturing and comparing screenshots…");
      const capture = await captureTestChunked(shieldEnv, OUT.testDir, OUT.runId, tune);
      runState.partialChunks = capture && capture.failedChunks ? capture.failedChunks : 0;
      if (runState.partialChunks) {
        const partialError = new Error(
          `Visual capture was incomplete: ${runState.partialChunks} of ${capture.chunks} chunk(s) did not complete. Pages in those chunks were not tested.`,
        );
        failure = failure || partialError;
        sseSend("log", { line: `[QA] ${partialError.message}` });
      }
      assertNotCancelled();
      if (!(formData.advancedSettings && formData.advancedSettings.flakeCheck === false)) {
        try {
          await flakeCheck(shieldEnv, OUT, tune);
        } catch (e) {
          if (e instanceof RunCancelled) throw e;
          logger.warn(`Flake check skipped: ${e.message}`);
        }
        assertNotCancelled();
      }
      runState.reportPath = path.join(OUT.htmlReportDir, "index.html");
      emitReportReady("qa", runState.reportPath, reportNote("qa", OUT));
    }

    // ── 3. Scan runner: one visit per page × screen for every other check ───
    if (scanChecks.length) {
      assertNotCancelled();
      stage(55, "scan", `Visiting each page to check ${listInWords(scanChecks.map((c) => CHECK_WORDS[c] || c))}…`);
      sseSend("log", {
        line: `[QA] Scanning ${(scan.pages || []).length * (scan.viewports || []).length} page × screen combination(s) in a real browser…`,
      });
      const { code, lastError } = await runCli("scan", shieldEnv);
      assertNotCancelled();
      if (code !== 0)
        sseSend("log", {
          line: `[QA] ⚠ The page scan did not complete cleanly${lastError ? ` (${lastError.slice(0, 160)})` : ""}. Reports cover the pages that were scanned.`,
        });

      if (checks.health) {
        stage(68, "health", "Grading page health…");
        await reportStep("health", "health", OUT.healthReport, {
          clean: "[QA] Health check complete — every page loaded.",
          found: "[QA] Health check complete — some pages are down (see the health report).",
          missing: "The health check produced no report.",
        });
      }
      if (checks.links) {
        stage(72, "links", "Validating links…");
        await reportStep("link", "links", OUT.linkReport, {
          clean: "[QA] Link check complete — no broken links or environment leaks.",
          found: "[QA] Link check complete — problems were found (see the link report).",
          missing: "The link check produced no report (no links were collected).",
        });
      }
      if (checks.images) {
        stage(80, "images", "Verifying images…");
        await reportStep("image", "images", OUT.imageReport, {
          clean: "[QA] Image check complete — every image loads.",
          found: "[QA] Image check complete — broken images were found (see the image report).",
          missing: "The image check produced no report.",
        });
      }
      if (checks.console) {
        stage(85, "console", "Collecting browser errors…");
        await reportStep("console", "console", OUT.consoleReport, {
          clean: "[QA] Browser error check complete — no blocking errors.",
          found: "[QA] Browser error check complete — errors were found (see the report).",
          missing: "The browser error check produced no report.",
        });
        if (OUT.consoleExcel && fs.existsSync(OUT.consoleExcel)) {
          runState.consoleExcelPath = OUT.consoleExcel;
          emitReportReady("consoleExcel", OUT.consoleExcel, "");
        }
      }
      if (checks.a11y) {
        stage(87, "a11y", "Mapping accessibility issues to WCAG…");
        await reportStep("a11y", "a11y", OUT.a11yReport, {
          clean: "[QA] Accessibility check complete — no serious WCAG failures.",
          found: "[QA] Accessibility check complete — WCAG failures were found (see the report).",
          missing: "The accessibility check produced no report.",
        });
      }
      if (checks.layout) {
        stage(88, "layout", "Building the layout report…");
        await reportStep("layout", "layout", OUT.layoutReport, {
          clean: "[QA] Layout check complete.",
          found: "[QA] Layout check complete.",
          missing: "The layout check produced no report.",
        });
      }
    }

    // ── 4. Lighthouse ────────────────────────────────────────────────────────
    if (checks.audit) {
      assertNotCancelled();
      stage(90, "audit", "Running Lighthouse…");
      sseSend("log", {
        line: "[QA] Running Lighthouse (a fresh browser per page — about a minute each)…",
      });
      await reportStep("audit", "audit", OUT.auditReport, {
        clean: "[QA] Audit complete.",
        found: "[QA] Audit complete — issues were found (see the audit report).",
        missing: "The audit produced no report (see the log above for the cause).",
      });
    }

    assertNotCancelled();

    // ── 5. Every selected check must have produced a report ─────────────────
    const required = [
      [checks.visual && action !== "reference", "reportPath", "Visual comparison"],
      [checks.links, "linkReportPath", "Links"],
      [checks.images, "imageReportPath", "Images"],
      [checks.console, "consoleReportPath", "Browser errors"],
      [checks.layout, "layoutReportPath", "Layout"],
      [checks.health, "healthReportPath", "Health"],
      [checks.a11y, "a11yReportPath", "Accessibility"],
      [checks.audit, "auditReportPath", "Lighthouse"],
    ];
    const missing = required
      .filter(
        ([selected, key]) =>
          selected && (!runState[key] || !fs.existsSync(runState[key])),
      )
      .map(([, , name]) => name);
    if (missing.length)
      throw new Error(
        `${missing.length === 1 ? "One check" : "Some checks"} could not run: ${missing.join(", ")}. ${whyIncomplete(OUT.runDir) || "The log of this run says why."}`,
      );
  } catch (err) {
    // Keep the first reason (for example an incomplete capture) rather than
    // replacing it with a later, less specific missing-report error.
    failure = failure || err;
  }

  // ── Outcome, summary and history: written for every run, failed or not ────
  const cancelled = runState.cancelRequested || (failure && failure.cancelled);
  const findings = OUT ? collectFindings(OUT) : {};
  const hasFindings = Object.values(findings).some((count) => count > 0);
  runState.findings = findings;
  let quality = null;
  try {
    if (OUT && OUT.runDir) quality = scoreRun(OUT.runDir);
  } catch (_) {}
  runState.score = quality;
  const outcome = cancelled
    ? "stopped"
    : failure
      ? "failed"
      : hasFindings
        ? "issues-found"
        : "completed";

  try {
    if (OUT && OUT.runDir && fs.existsSync(OUT.runDir)) {
      const reports = currentReportUrls();
      fs.writeFileSync(
        path.join(OUT.runDir, "run-summary.json"),
        JSON.stringify(
          {
            slug: OUT.slug,
            runId: OUT.runId,
            action,
            siteName: formData.siteName || "",
            startedAt: new Date(runStartedAt).toISOString(),
            finishedAt: new Date().toISOString(),
            durationMs: Date.now() - runStartedAt,
            outcome,
            error: failure && !cancelled ? failure.message : null,
            partialChunks: runState.partialChunks || 0,
            checks,
            findings,
            incompleteChecks: incompleteChecks(OUT.runDir),
            score: quality ? quality.score : null,
            engineScores: quality ? quality.engines : {},
            pages: runState.plan ? runState.plan.pages.length : 0,
            viewports: runState.plan ? runState.plan.viewports.map((v) => v.label) : [],
            reports: {
              comparison: reports.qa || null,
              link: reports.link || null,
              image: reports.image || null,
              console: reports.console || null,
              consoleExcel: reports.consoleExcel || null,
              layout: reports.layout || null,
              health: reports.health || null,
              a11y: reports.a11y || null,
              audit: reports.audit || null,
            },
          },
          null,
          2,
        ),
        "utf8",
      );
    }
  } catch (_) {}

  // Quality budgets: judged before sealing, so the verdict is evidence too.
  runState.budget = null;
  try {
    if (OUT && OUT.runDir && fs.existsSync(OUT.runDir)) {
      const siteDir = path.dirname(path.dirname(OUT.runDir));
      const budgets = readBudgets(siteDir);
      if (Object.keys(budgets).length) {
        // A failed or stopped run did not produce trustworthy evidence, so it
        // gets an explicit failing verdict rather than passing by omission.
        const verdict = (!cancelled && !failure)
          ? evaluateBudgets(OUT.runDir, budgets, { score: quality ? quality.score : null, issues: buildIssues(OUT.runDir, toServeUrl(OUT.runDir)), visualRan: !!checks.visual })
          : unevaluatedVerdict(budgets, cancelled ? "run was stopped before budgets could be judged" : "run failed before budgets could be judged");
        fs.writeFileSync(path.join(OUT.runDir, "budget-results.json"), JSON.stringify(verdict, null, 2));
        runState.budget = verdict;
        logger[verdict.passed ? "info" : "warn"](`Budgets ${verdict.passed ? "met" : "broken"}: ${verdict.checks.filter((c) => !c.passed).map((c) => c.label).join(", ") || verdict.reason || "all within limits"}`);
      }
    }
  } catch (e) {
    logger.warn(`Budgets were not evaluated: ${e.message}`);
  }

  // Seal the finished run: every file hashed and chained to the previous run,
  // so later edits to the evidence are visible (engines/report/evidence.js).
  runState.evidence = null;
  try {
    if (OUT && OUT.runDir && fs.existsSync(OUT.runDir)) {
      runState.evidence = await sealRun(OUT.runDir);
      logger.info(`Run sealed: ${runState.evidence.fileCount} files, chain ${String(runState.evidence.chain).slice(0, 12)}… (${runState.evidence.engine})`);
    }
  } catch (e) {
    logger.warn(`Run evidence was not sealed: ${e.message}`);
  }

  if (cancelled) {
    runState.state = "idle";
    sseSend("stopped", { message: "Run stopped. Reports finished before the stop are kept.", reports: currentReportUrls() });
    logger.warn("Pipeline stopped by user.");
  } else if (failure) {
    runState.state = "error";
    runState.error = failure.message;
    sseSend("error", { message: failure.message, reports: currentReportUrls() });
    logger.error(`Pipeline failed: ${failure.message}`);
  } else {
    runState.state = hasFindings ? "issues" : "success";
    const reports = currentReportUrls();
    sseSend("complete", {
      action,
      slug: OUT ? OUT.slug : "",
      runId,
      findings,
      hasFindings,
      score: quality,
      reports,
      reportUrl: reports.qa || null,
      linkReportUrl: reports.link || null,
      imageReportUrl: reports.image || null,
      auditReportUrl: reports.audit || null,
      consoleReportUrl: reports.console || null,
      consoleExcelUrl: reports.consoleExcel || null,
      layoutReportUrl: reports.layout || null,
      healthReportUrl: reports.health || null,
    });
    if (OUT) pruneOldRuns(OUT.configDir || null, keepRuns());
    logger.success("Pipeline complete.");
  }

  if (currentLogPath)
    sseSend("log", {
      line: `[QA] Full log saved to ${path.relative(PROJECT_ROOT, currentLogPath)}`,
    });
  endRunLog();
  // Session cookies captured for this run's sign-in are not kept at rest
  // (threat model: plaintext session cookies readable by any local process).
  try {
    fs.writeFileSync(path.join(BACKSTOP_DATA, "cookies.json"), "[]", { encoding: "utf8", mode: 0o600 });
  } catch (_) {}
  try {
    monitors.completed(formData, OUT && OUT.runDir, cancelled ? "stopped" : failure ? "failed" : outcome);
  } catch (e) {
    logger.warn(`Monitor bookkeeping failed: ${e.message}`);
  }
}

/** Finding counts per engine, read from each engine's own results file. */
function collectFindings(OUT) {
  const read = (name) => readJsonSafe(path.join(OUT.runDir || "", name)) || {};
  const visual = readJsonSafe(
    path.join(OUT.testDir || "", OUT.runId, "report.json"),
  );
  const links = read("link-results.json").summary || {};
  const images = read("image-results.json").summary || {};
  const consoleResults = read("console-results.json");
  const health = read("health-results.json").summary || {};
  const a11y = read("a11y-results.json").summary || {};
  const audit = read("audit-results.json").summary || {};
  let layout = 0;
  const layoutDir = path.join(OUT.runDir || "", "layout-data");
  if (fs.existsSync(layoutDir))
    for (const file of fs.readdirSync(layoutDir).filter((f) => f.endsWith(".json")))
      layout += ((readJsonSafe(path.join(layoutDir, file)) || {}).summary || {}).totalIssues || 0;
  return {
    visual:
      runState.reportPath && visual && Array.isArray(visual.tests)
        ? visual.tests.filter((t) => t.status === "fail").length
        : 0,
    links: (links.broken || 0) + (links["env-leak"] || 0),
    images: images.broken || 0,
    console: consoleResults.totalErrors || 0,
    layout,
    health: (health.down || 0) + (health.untested || 0) + (health["needs-review"] || 0),
    a11y: a11y.rules || 0,
    audit: (audit.accessibilityIssues || 0) + (audit.failedPages || 0),
  };
}

function hasLoginGroups(formData) {
  return (
    Array.isArray(formData.siteGroups) &&
    formData.siteGroups.some((g) => g && g.login && g.login.enabled)
  );
}

/** Per-run tuning. Read for every run, so dashboard settings take effect. */
function resolveRunTuning(adv = {}) {
  const pick = (value, env, fallback, min, max) => {
    for (const candidate of [value, process.env[env]]) {
      const n = parseInt(candidate, 10);
      if (Number.isFinite(n) && n >= min) return Math.min(n, max);
    }
    return fallback;
  };
  return {
    chunkSize: pick(adv.chunkSize, "VQA_CHUNK_SIZE", 20, 1, 200),
    maxRetries: pick(adv.maxRetryAttempts, "VQA_MAX_RETRIES", 4, 0, 10),
  };
}

function ensureSavedConfigsDir() {
  fs.mkdirSync(SAVED_CONFIGS_DIR, { recursive: true });
}

function listConfigs() {
  ensureSavedConfigsDir();
  return fs
    .readdirSync(SAVED_CONFIGS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        const d = JSON.parse(
          fs.readFileSync(path.join(SAVED_CONFIGS_DIR, f), "utf8"),
        );
        return { slug: f.replace(/\.json$/, ""), name: d.name || f };
      } catch (_) {
        return { slug: f.replace(/\.json$/, ""), name: f };
      }
    });
}

function sendJson(res, status, obj) {
  sendJsonText(res, status, JSON.stringify(obj));
}

/** Sends JSON that is already serialised (see run-cache.js). */
function sendJsonText(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * Approve some (or all) visual captures of a baseline-mode run as the new
 * reference. Returns { approved, files, version }.
 */
async function approveBaseline(runDir, runId, files, note) {
  const config = readJsonSafe(path.join(runDir, "runtime-backstop.json"));
  if (!config || !config.paths) throw new Error("This run has no stored configuration, so its baseline cannot be updated from here.");
  const reference = path.resolve(PROJECT_ROOT, config.paths.bitmaps_reference);
  if (reference.startsWith(path.resolve(runDir) + path.sep)) {
    throw new Error("This run compared two live sites; there is no stored baseline to update.");
  }
  const manifestPath = path.resolve(PROJECT_ROOT, config.paths.bitmaps_test, runId, "qualitylens-review.json");
  const manifest = readJsonSafe(manifestPath);
  if (!manifest || !Array.isArray(manifest.images)) throw new Error("This run has no visual captures to approve.");
  const approvable = manifest.images.filter((i) => !i.error && i.testHash && i.testHash !== i.referenceHash);
  const wanted = Array.isArray(files) && files.length ? new Set(files.map(String)) : new Set(approvable.map((i) => i.fileName));
  const images = approvable.filter((i) => wanted.has(i.fileName));
  if (!images.length) throw new Error("Nothing to approve: these captures already match the baseline.");
  const requestFile = path.join(require("os").tmpdir(), `ql-approval-${runId}-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(requestFile, JSON.stringify({ runId, files: images.map((i) => i.fileName), images, note: String(note || "Approved in QualityLens").slice(0, 2000) }));
  try {
    const { approve } = require("backstopjs/core/qualitylens/baselines");
    const result = await approve({
      projectPath: PROJECT_ROOT,
      bitmaps_reference: config.paths.bitmaps_reference,
      bitmaps_test: config.paths.bitmaps_test,
      args: { review: requestFile },
    });
    logger.info(`Baseline updated from run ${runId}: ${images.length} screenshot(s).`);
    // The approved captures' element maps become the baseline's maps too.
    try {
      const strip = (s) => String(s || "").replace(/[^a-z0-9_-]/gi, "");
      const testMaps = path.join(runDir, "element-maps", "test");
      const refMaps = path.join(path.dirname(reference), "element-maps", "reference");
      if (fs.existsSync(testMaps)) {
        fs.mkdirSync(refMaps, { recursive: true });
        for (const name of fs.readdirSync(testMaps)) {
          const map = readJsonSafe(path.join(testMaps, name));
          if (!map) continue;
          const hit = images.some((i) => i.fileName.includes(`_${strip(map.label)}_`) && i.fileName.endsWith(`_${strip(map.viewport)}.png`));
          if (hit) fs.copyFileSync(path.join(testMaps, name), path.join(refMaps, name));
        }
      }
    } catch (e) {
      logger.warn(`Element maps not carried over: ${e.message}`);
    }
    return { approved: images.length, files: images.map((i) => i.fileName), version: result && (result.id || result.version || null) };
  } finally {
    fs.rmSync(requestFile, { force: true });
  }
}

function readBody(req) {
  const MAX_BODY = 10 * 1024 * 1024;
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > MAX_BODY) {
        req.destroy();
        resolve({});
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (_) {
        resolve({});
      }
    });
  });
}

// Opens a folder in the system file manager. No shell: the path is one argument.
function openFolder(target) {
  const cmd = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  execFile(cmd, [target], () => {}); // explorer.exe exits 1 even when it opened the folder
}

// The folder for the whole results area, one site, or one run. Site and run
// come from the dashboard, so only plain names are accepted.
/**
 * Limits for a run on a QualityLens server. Returns why it is refused, or
 * null after taking out what only makes sense on your own computer. Reaching
 * private addresses is stopped by the egress proxy, not here.
 */
/** Checks that could not run on some pages: { a11y: { failed, total, reason } }. */
function incompleteChecks(runDir) {
  const scan = readJsonSafe(path.join(runDir, "scan-summary.json"));
  const results = (scan && scan.results) || [];
  const out = {};
  for (const r of results)
    for (const [check, reason] of Object.entries(r.failedChecks || {})) {
      out[check] = out[check] || { failed: 0, total: results.length, reason };
      out[check].failed += 1;
    }
  return out;
}

/** The first concrete reason a scan gave, for the run's error message. */
function whyIncomplete(runDir) {
  const scan = readJsonSafe(path.join(runDir, "scan-summary.json"));
  const results = (scan && scan.results) || [];
  const page = results.find((r) => r.error);
  if (page && !results.some((r) => r.ok)) return `No page could be opened (${page.error}).`;
  const [check] = Object.values(incompleteChecks(runDir));
  return check ? `${check.reason}.`.replace(/\.\.$/, ".") : "";
}

/**
 * On a server, ask the egress filter about each website before a scan starts,
 * so a refused address is explained on the form and not as a failed run.
 */
async function egressRefusal(formData, env = process.env) {
  if (!env.QL_EGRESS_PROXY) return null;
  const proxy = new URL(env.QL_EGRESS_PROXY);
  const targets = new Map();
  for (const raw of parseUrls((formData && formData.urlsRaw) || "")) {
    try { const u = new URL(raw); targets.set(`${u.hostname}:${u.port || (u.protocol === "http:" ? 80 : 443)}`, u.host); } catch (_) { /* validateRun reports it */ }
  }
  const ask = ([target, host]) => new Promise((resolve) => {
    const req = http.request({ host: proxy.hostname, port: proxy.port, method: "CONNECT", path: target, timeout: 6000 });
    // Unreachable or slow is the scan's business; only a refusal is ours.
    const done = (reason) => { req.destroy(); resolve(reason ? { host, reason } : null); };
    req.on("connect", (res) => done(res.headers["x-qualitylens-egress"] === "refused" ? res.headers["x-qualitylens-reason"] || "refused" : null));
    req.on("timeout", () => done(null));
    req.on("error", () => done(null));
    req.end();
  });
  const refused = (await Promise.all([...targets].slice(0, 20).map(ask))).find(Boolean);
  if (!refused) return null;
  if (/resolve/.test(refused.reason)) return `${refused.host} could not be found. Check the address for typing mistakes.`;
  return `This server cannot open ${refused.host}: ${refused.reason}. It checks public websites; an administrator can allow a private network (QL_ALLOW_NETWORKS) or port (QL_EGRESS_PORTS).`;
}

function serverRunPolicy(formData, env = process.env) {
  const max = Math.max(1, Number(env.QL_MAX_PAGES) || 200);
  const pages = parseUrls(formData.urlsRaw || "").length;
  if (pages > max) return `This server checks at most ${max} pages in one scan. You listed ${pages}.`;
  delete formData.browser;
  delete formData.edgePath;
  formData.concurrency = Math.min(3, Math.max(1, Number(formData.concurrency) || 3));
  if (formData.advancedSettings) formData.advancedSettings = { ...formData.advancedSettings, disableWebSecurity: false, auditRuns: Math.min(3, Number(formData.advancedSettings.auditRuns) || 1) };
  return null;
}

function resultsFolder(site, run) {
  const plain = (v) => typeof v === "string" && /^[A-Za-z0-9._-]{1,120}$/.test(v) && !/^\.+$/.test(v);
  if (site == null || site === "") return { path: PROJECTS_DIR, exists: fs.existsSync(PROJECTS_DIR) };
  if (!plain(site) || (run != null && run !== "" && !plain(run))) return null;
  const p = run ? path.join(PROJECTS_DIR, site, "runs", run) : path.join(PROJECTS_DIR, site);
  return { path: p, exists: fs.existsSync(p) };
}

function openInBrowser(target) {
  if (process.platform === "win32")
    execFile("cmd", ["/c", "start", '""', target], () => {});
  else if (process.platform === "darwin") execFile("open", [target], () => {});
  else execFile("xdg-open", [target], () => {});
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".csv": "text/csv; charset=utf-8",
};

function serveStaticUnder(rootDir, prefix, req, res, pathname) {
  const rel = decodeURIComponent(pathname.slice(prefix.length));
  const target = path.join(rootDir, rel);
  // Session cookies are written here during an authenticated run. They must
  // never be downloadable, even though the folder is served.
  if (path.basename(target).toLowerCase() === "cookies.json") {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const relative = path.relative(rootDir, target);
  if (
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative)
  ) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(target, (err, buf) => {
    if (err) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(buf);
  });
}

function serveBackstopData(req, res, pathname) {
  serveStaticUnder(BACKSTOP_DATA, "/backstop_data/", req, res, pathname);
}

async function handleRequest(req, res) {
  const localPort = req.socket?.localPort || PORT;
  const url = new URL(req.url, `http://127.0.0.1:${localPort}`);
  const pathname = url.pathname;
  const origins = [
    `http://127.0.0.1:${localPort}`,
    `http://localhost:${localPort}`,
  ];
  const allowedHosts = new Set([
    `127.0.0.1:${localPort}`,
    `localhost:${localPort}`,
  ]);
  if (
    !allowedHosts.has(req.headers.host) ||
    (req.headers.origin && !origins.includes(req.headers.origin)) ||
    req.headers["sec-fetch-site"] === "cross-site"
  ) {
    sendJson(res, 403, {
      error: "Open QualityLens directly on this computer.",
    });
    return;
  }

  // Run on its own (node cli.js engine) this is the engine API only; the
  // dashboard is served by platform-server (node cli.js studio).
  if (req.method === "GET" && pathname === "/") {
    sendJson(res, 200, { service: "qualitylens-engine", dashboard: "Run `node cli.js studio` for the dashboard." });
    return;
  }

  if (req.method === "GET" && pathname === "/api/templates") {
    sendJson(res, 200, TEMPLATES);
    return;
  }

  if (req.method === "GET" && pathname === "/api/baseline-status") {
    const cfgSlug = slugify(url.searchParams.get("config") || "");
    const saved = cfgSlug
      ? readJsonSafe(path.join(SAVED_CONFIGS_DIR, cfgSlug + ".json"))
      : null;
    const legacySlug = saved?.formData?.siteName
      ? saved.formData.siteName.toLowerCase().replace(/[^a-z0-9]+/g, "_")
      : cfgSlug.replace(/-/g, "_");
    const candidates = [legacySlug, cfgSlug.replace(/-/g, "_"), cfgSlug];
    const folder =
      candidates.find(
        (slug) =>
          slug &&
          fs.existsSync(
            path.join(PROJECTS_DIR, slug, "reference", "bitmaps_reference"),
          ),
      ) || legacySlug;
    const refDir = cfgSlug
      ? path.join(PROJECTS_DIR, folder, "reference", "bitmaps_reference")
      : path.join(BACKSTOP_DATA, "bitmaps_reference");
    const imageCount = countPngs(refDir);
    let configId = null;
    if (imageCount > 0) {
      try {
        const files = fs
          .readdirSync(refDir)
          .filter((f) => f.toLowerCase().endsWith(".png"));
        const sniffedLabels = files
          .slice(0, 50)
          .map((f) => {
            const m = f.replace(/\.png$/i, "").match(/^vqa_[^_]*_(.+?)_\d+_/);
            return m ? m[1] : null;
          })
          .filter(Boolean);
        configId = detectReferenceConfigId(refDir, sniffedLabels);
      } catch (_) {
        configId = null;
      }
    }
    sendJson(res, 200, { exists: imageCount > 0, imageCount, configId });
    return;
  }

  if (req.method === "GET" && pathname === "/api/gate-presets") {
    sendJson(res, 200, GATE_PRESETS);
    return;
  }
  if (req.method === "GET" && pathname === "/api/gate-components") {
    sendJson(res, 200, GATE_COMPONENTS);
    return;
  }
  if (req.method === "GET" && pathname === "/api/catalog") {
    sendJson(res, 200, loadCatalog());
    return;
  }

  if (req.method === "GET" && pathname === "/api/device-presets") {
    const { getAllDevicePresets } = require("../src/device-presets");
    sendJson(res, 200, { devices: getAllDevicePresets() });
    return;
  }

  if (req.method === "GET" && pathname === "/api/network-profiles") {
    const { NETWORK_PROFILES } = require("../src/network-profiles");
    sendJson(res, 200, { profiles: Object.values(NETWORK_PROFILES) });
    return;
  }

  if (req.method === "POST" && pathname === "/api/group-hosts") {
    const body = await readBody(req);
    const groups = groupSitesFromUrls(parseUrls(body.urlsRaw || ""));
    sendJson(res, 200, { groups });
    return;
  }

  // Which engines this installation runs (shown in Settings).
  // Where results live on this computer, and a way to open that folder, so a
  // person can find, send or back up the files a run wrote.
  if (req.method === "GET" && pathname === "/api/storage") {
    const folder = resultsFolder(url.searchParams.get("site"), url.searchParams.get("run"));
    sendJson(res, 200, {
      results: BACKSTOP_DATA,
      sites: PROJECTS_DIR,
      setups: SAVED_CONFIGS_DIR,
      folder: folder && folder.path,
      exists: !!(folder && folder.exists),
    });
    return;
  }
  if (req.method === "POST" && pathname === "/api/reveal") {
    const body = await readBody(req).catch(() => ({}));
    const folder = resultsFolder(body.site, body.run);
    if (!folder) { sendJson(res, 400, { error: "Unknown site or run." }); return; }
    // The nearest folder that exists: a run deleted by retention opens its site.
    let target = folder.path;
    while (!fs.existsSync(target) && target.startsWith(BACKSTOP_DATA) && target !== BACKSTOP_DATA) target = path.dirname(target);
    fs.mkdirSync(target, { recursive: true });
    openFolder(target);
    sendJson(res, 200, { opened: target });
    return;
  }
  if (req.method === "GET" && pathname === "/api/engine") {
    const { nativeBinary } = require("../engines/native/qlens");
    let bin = null;
    let error = null;
    try {
      bin = nativeBinary();
    } catch (e) {
      error = e.message;
    }
    // Asked once per binary: starting it and hashing it on every visit made
    // Settings wait. A replaced binary has a new stamp and is asked again.
    const about = bin ? runCache.get("engine " + bin, `${stamp(bin)}|${stamp(`${bin}.sha256`)}`, () => {
      const found = { version: null, checksum: null };
      try {
        found.version = require("child_process").execFileSync(bin, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 5000 }).trim();
      } catch (_) {}
      // An installed binary (npm run native:install) carries a recorded checksum.
      if (fs.existsSync(`${bin}.sha256`)) {
        try {
          const expected = fs.readFileSync(`${bin}.sha256`, "utf8").split(/\s+/)[0];
          const actual = require("crypto").createHash("sha256").update(fs.readFileSync(bin)).digest("hex");
          found.checksum = expected === actual ? "verified" : "mismatch";
        } catch (_) {}
      }
      return found;
    }) : { version: null, checksum: null };
    const { version, checksum } = about;
    if (checksum === "mismatch") error = "The installed native binary does not match its recorded checksum. Reinstall it with npm run native:install.";
    sendJson(res, 200, {
      native: { available: !!bin, version, mode: (process.env.QL_NATIVE || "auto").toLowerCase(), error, checksum, path: bin ? path.relative(PROJECT_ROOT, bin) : null },
      engines: {
        evidence: bin ? "SHA-256 chain (native)" : "SHA-256 chain (JavaScript)",
        visualDiff: bin ? "native (Rust)" : "JavaScript",
        links: bin ? "native (Rust)" : "JavaScript",
        crawl: bin ? "native (Rust)" : "unavailable — sitemap import only",
        browser: "Playwright (Chromium, Firefox, WebKit)",
        lighthouse: "Google Lighthouse (Node)",
      },
    });
    return;
  }

  // Discover the pages of a website with the bounded native crawler.
  if (req.method === "POST" && pathname === "/api/crawl") {
    const body = await readBody(req);
    const { nativeBinary, runNative } = require("../engines/native/qlens");
    if (!nativeBinary()) {
      sendJson(res, 200, { ok: false, error: "Page discovery needs the native engine (build native/ with cargo). Use sitemap import instead.", fallback: "sitemap" });
      return;
    }
    let start;
    try {
      start = new URL(String(body.url || "").trim());
      if (!["http:", "https:"].includes(start.protocol)) throw new Error();
    } catch (_) {
      sendJson(res, 400, { ok: false, error: "Enter a full website address starting with https://." });
      return;
    }
    // On a server the egress proxy decides what is reachable, per connection.
    if (process.env.QL_SERVER === "1") { body.allowPrivate = true; delete body.ignoreRobots; }
    if (body.allowPrivate !== true && (await resolvesPrivate(start.hostname))) {
      sendJson(res, 400, {
        ok: false,
        error: "Discovering pages on a private, loopback or link-local address needs explicit confirmation (allowPrivate).",
      });
      return;
    }
    const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Math.round(Number(v)))) : d);
    const args = [
      "crawl", start.href,
      "--max-pages", String(clamp(body.maxPages, 1, 1000, 100)),
      "--max-depth", String(clamp(body.maxDepth, 0, 20, 5)),
      "--max-duration-sec", String(clamp(body.maxDurationSec, 10, 300, 90)),
      "--scope", ["host", "site", "prefix"].includes(body.scope) ? body.scope : "site",
    ];
    if (body.exclude) args.push("--exclude", String(body.exclude).slice(0, 300));
    if (body.allowPrivate === true) args.push("--allow-private");
    if (body.ignoreRobots === true) args.push("--ignore-robots");
    const controller = new AbortController();
    req.on("close", () => { if (!res.writableEnded) controller.abort(); });
    try {
      const { result } = await runNative(args, { signal: controller.signal, timeoutMs: 330000 });
      sendJson(res, 200, {
        ok: true,
        urls: result.urls,
        pages: result.pages.length,
        failed: result.pages.filter((p) => p.error || (p.status || 0) >= 400).length,
        partial: result.partial,
        limitsHit: result.limitsHit,
        skipped: result.skipped,
        durationMs: result.durationMs,
      });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: `Page discovery failed: ${e.message}` });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/fetch-sitemap") {
    const body = await readBody(req);
    const auth = body.auth && body.auth.username ? body.auth : null;
    try {
      const result = await fetchSitemap(body.url || "", {
        auth,
        timeoutMs: 20000,
        excludeExtensions: Array.isArray(body.excludeExtensions)
          ? body.excludeExtensions
          : undefined,
      });
      sendJson(res, 200, result);
    } catch (e) {
      sendJson(res, 200, { ok: false, error: e.message });
    }
    return;
  }

  if (req.method === "POST" && pathname === "/api/parse-sitemap") {
    const body = await readBody(req);
    try {
      const result = parseSitemapXml(body.xml || "", {
        excludeExtensions: Array.isArray(body.excludeExtensions)
          ? body.excludeExtensions
          : undefined,
      });
      sendJson(res, 200, { ok: true, ...result });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: e.message });
    }
    return;
  }

  if (req.method === "GET" && pathname === "/health") {
    let version = null;
    try {
      version = require("../package.json").version || null;
    } catch (_) {}
    sendJson(res, 200, {
      ok: true,
      state: runState.state,
      version,
      uptimeSec: Math.round(process.uptime()),
    });
    return;
  }

  if (req.method === "GET" && pathname === "/api/status") {
    sendJson(res, 200, {
      state: runState.state,
      stage: runState.stage || "",
      error: runState.error,
      findings: runState.findings || {},
      score: runState.score || null,
      plan: runState.plan || null,
      targets: Object.values(runState.targets || {}),
      reports: currentReportUrls(),
    });
    return;
  }

  // ── Run explorer API: runs, findings, score, site map ─────────────────────
  if (req.method === "GET" && (pathname === "/api/runs" || pathname === "/api/sites")) {
    const runs = listRuns();
    if (pathname === "/api/runs") {
      sendJson(res, 200, runs.slice(0, 200));
      return;
    }
    const sites = new Map();
    for (const run of runs) {
      if (!sites.has(run.slug))
        sites.set(run.slug, { slug: run.slug, siteName: run.siteName, latest: run, trend: [] });
      if (typeof run.score === "number") sites.get(run.slug).trend.push({ runId: run.runId, score: run.score, at: run.finishedAt });
    }
    // Open issues of each site's latest run, in the unit the run page and the
    // Issues tab use, so every screen gives the same number.
    const openIssues = (s) => {
      try {
        const runDir = path.join(PROJECTS_DIR, s.slug, "runs", s.latest.runId);
        if (!runDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(runDir)) return null;
        return runCache.get("open " + runDir, historySignature(runDir), () => {
          // Open as counts.active defines it: untriaged, ticketed or being fixed.
          const open = JSON.parse(issuesJson(runDir)).issues.filter((i) => !i.triage || i.triage.state === "fixing" || i.triage.state === "ticketed");
          const by = { critical: 0, major: 0, minor: 0 };
          for (const i of open) if (i.severity in by) by[i.severity] += 1;
          return { open: open.length, ...by };
        });
      } catch (_) { return null; }
    };
    sendJson(
      res,
      200,
      [...sites.values()].map((s) => ({ ...s, issues: openIssues(s), trend: s.trend.slice(0, 20).reverse() })),
    );
    return;
  }
  // Monitors: scheduled runs of saved setups that alert on new problems.
  if (pathname === "/api/monitors" || pathname.startsWith("/api/monitors/")) {
    try {
      if (req.method === "GET" && pathname === "/api/monitors") { sendJson(res, 200, monitors.list()); return; }
      if (req.method === "POST" && pathname === "/api/monitors") { sendJson(res, 200, monitors.upsert(await readBody(req))); return; }
      if (req.method === "GET" && pathname === "/api/monitors/alerts") { sendJson(res, 200, monitors.alerts(new URL(req.url, "http://x").searchParams.get("since") || "")); return; }
      if (req.method === "POST" && pathname === "/api/monitors/alerts/read") { monitors.markRead(); sendJson(res, 200, { ok: true }); return; }
      const m = pathname.match(/^\/api\/monitors\/([a-f0-9]{12})(\/run)?$/);
      if (m && req.method === "DELETE" && !m[2]) { monitors.remove(m[1]); sendJson(res, 200, { ok: true }); return; }
      if (m && req.method === "POST" && m[2]) { monitors.runNow(m[1]); sendJson(res, 202, { started: true }); return; }
      sendJson(res, 404, { error: "Not found" });
    } catch (e) {
      sendJson(res, 400, { error: e.message });
    }
    return;
  }
  // Quality budgets per site.
  {
    const m = pathname.match(/^\/api\/sites\/([a-z0-9_-]{1,120})\/budgets$/i);
    if (m) {
      const siteDir = path.join(PROJECTS_DIR, m[1]);
      if (!siteDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(siteDir)) { sendJson(res, 404, { error: "Site not found" }); return; }
      try {
        if (req.method === "GET") { sendJson(res, 200, readBudgets(siteDir)); return; }
        if (req.method === "POST") { sendJson(res, 200, writeBudgets(siteDir, await readBody(req))); return; }
      } catch (e) {
        sendJson(res, 400, { error: e.message });
        return;
      }
    }
  }
  // Evidence pack: one self-contained, shareable HTML file for a run.
  {
    const m = pathname.match(/^\/api\/runs\/([a-z0-9_-]{1,120})\/([0-9]{8}-[0-9]{6})\/pack$/i);
    if (req.method === "GET" && m) {
      const runDir = path.join(PROJECTS_DIR, m[1], "runs", m[2]);
      if (!runDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(runDir)) { sendJson(res, 404, { error: "Run not found" }); return; }
      try {
        const html = await evidencePack(runDir, { verify: verifyRun, detail: runDetail(m[1], m[2], runDir, toServeUrl(runDir)) });
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename="qualitylens-${m[1]}-${m[2]}.html"`, "Cache-Control": "no-store" });
        res.end(html);
      } catch (e) {
        sendJson(res, 500, { error: `Could not build the evidence pack: ${e.message}` });
      }
      return;
    }
  }
  // The run for other tools: test dashboards, code scanning, spreadsheets.
  {
    const m = pathname.match(/^\/api\/runs\/([a-z0-9_-]{1,120})\/([0-9]{8}-[0-9]{6})\/export\/(junit|sarif|csv)$/i);
    if (req.method === "GET" && m) {
      const runDir = path.join(PROJECTS_DIR, m[1], "runs", m[2]);
      if (!runDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(runDir)) { sendJson(res, 404, { error: "Run not found" }); return; }
      const format = require("../engines/report/export").FORMATS[m[3].toLowerCase()];
      try {
        const text = format.make(runDir);
        res.writeHead(200, { "Content-Type": format.type, "Content-Disposition": `attachment; filename="qualitylens-${m[1]}-${m[2]}.${format.file}"`, "Cache-Control": "no-store" });
        res.end(text);
      } catch (e) { sendJson(res, 500, { error: `Could not export this run: ${e.message}` }); }
      return;
    }
  }
  // Ask your runs: the local model answers from a digest of your results.
  if (req.method === "GET" && pathname === "/api/ask/status") {
    sendJson(res, 200, { enabled: require("../engines/report/ask").askEnabled() });
    return;
  }
  if (req.method === "POST" && pathname === "/api/ask") {
    if (!require("../engines/report/ask").askEnabled()) {
      sendJson(res, 403, { error: "Ask is off. Start QualityLens with QL_ASK=1 and a local model server to turn it on.", disabled: true });
      return;
    }
    try {
      const body = await readBody(req);
      sendJson(res, 200, await require("../engines/report/ask").ask(body.question, PROJECTS_DIR));
    } catch (e) {
      sendJson(res, 400, { error: e.message });
    }
    return;
  }
  // A site's quality over every run.
  {
    const m = pathname.match(/^\/api\/sites\/([a-z0-9_-]{1,120})\/timeline$/i);
    if (req.method === "GET" && m) {
      const siteDir = path.join(PROJECTS_DIR, m[1]);
      if (!siteDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(siteDir)) {
        sendJson(res, 404, { error: "Site not found" });
        return;
      }
      sendJson(res, 200, { slug: m[1], ...siteTimeline(siteDir, (runId) => toServeUrl(path.join(siteDir, "runs", runId))) });
      return;
    }
  }
  // Triage an issue for a site: ignore, accept, ticket or mark as being fixed.
  // Keyed by the issue fingerprint, so the decision follows it across runs.
  {
    const m = pathname.match(/^\/api\/sites\/([a-z0-9_-]{1,120})\/triage$/i);
    if (req.method === "POST" && m) {
      const slugDir = path.join(PROJECTS_DIR, m[1]);
      if (!slugDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(slugDir)) {
        sendJson(res, 404, { error: "Site not found" });
        return;
      }
      try {
        const body = await readBody(req);
        const fps = Array.isArray(body.fingerprints) ? body.fingerprints : [body.fingerprint];
        const results = fps.slice(0, 500).map((fp) => setTriage(slugDir, fp, body.state ? { state: body.state, note: body.note, link: body.link, title: body.title } : null));
        sendJson(res, 200, { ok: true, triage: results[0] || null, count: results.length });
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
      return;
    }
  }
  // Mask an area drawn on a screenshot: the element under it is hidden from
  // the next captures of that page (its layout space is kept).
  {
    const m = pathname.match(/^\/api\/sites\/([a-z0-9_-]{1,120})\/masks$/i);
    if (m) {
      const slugDir = path.join(PROJECTS_DIR, m[1]);
      if (!slugDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(slugDir)) {
        sendJson(res, 404, { error: "Site not found" });
        return;
      }
      const file = path.join(slugDir, "masks.json");
      const masks = readJsonSafe(file) || [];
      if (req.method === "GET") { sendJson(res, 200, masks); return; }
      if (req.method === "DELETE") {
        const body = await readBody(req);
        const left = masks.filter((x) => !(x.label === body.label && x.selector === body.selector));
        fs.writeFileSync(file, JSON.stringify(left, null, 2));
        sendJson(res, 200, { ok: true, count: left.length });
        return;
      }
      if (req.method === "POST") {
        try {
          const body = await readBody(req);
          const runDir = path.join(slugDir, "runs", String(body.runId || ""));
          if (!/^[0-9]{8}-[0-9]{6}$/.test(String(body.runId)) || !fs.existsSync(runDir)) throw new Error("Run not found");
          const rect = body.rect || {};
          if (![rect.x, rect.y, rect.width, rect.height].every((n) => Number.isFinite(n) && n >= 0)) throw new Error("Invalid rectangle");
          const { mapKey } = require("../engines/visual/runtime/element-map");
          const { elementAt } = require("../engines/report/root-cause");
          const map = readJsonSafe(path.join(runDir, "element-maps", "test", `${mapKey(body.pageLabel, body.viewport)}.json`));
          if (!map) throw new Error("This capture has no element map (it predates them); re-run the visual check, then draw again.");
          const el = elementAt(map, rect);
          if (!el) throw new Error("No single element covers that area. Draw around the whole widget (the carousel, the date, the ad).");
          const entry = { label: String(body.pageLabel), selector: el.s, viewport: String(body.viewport || ""), rect, at: new Date().toISOString() };
          if (!masks.some((x) => x.label === entry.label && x.selector === entry.selector)) masks.push(entry);
          fs.writeFileSync(file, JSON.stringify(masks, null, 2));
          sendJson(res, 200, { ok: true, selector: el.s, count: masks.length });
        } catch (e) {
          sendJson(res, 400, { error: e.message });
        }
        return;
      }
    }
  }
  // Approve visual changes as the new baseline. The fork checks both image
  // hashes against the run's review manifest, so a stale or edited capture is
  // refused, and the previous baseline is kept as a restorable version.
  {
    const m = pathname.match(/^\/api\/runs\/([a-z0-9_-]{1,120})\/([0-9]{8}-[0-9]{6})\/approve$/i);
    if (req.method === "POST" && m) {
      if (runState.state === "running") {
        sendJson(res, 409, { error: "Wait for the current run to finish before changing a baseline." });
        return;
      }
      const runDir = path.join(PROJECTS_DIR, m[1], "runs", m[2]);
      if (!runDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(runDir)) {
        sendJson(res, 404, { error: "Run not found" });
        return;
      }
      try {
        const body = await readBody(req);
        sendJson(res, 200, await approveBaseline(runDir, m[2], body.files, body.note));
      } catch (e) {
        sendJson(res, 400, { error: e.message });
      }
      return;
    }
  }
  {
    const m = pathname.match(/^\/api\/runs\/([a-z0-9_-]{1,120})\/([0-9]{8}-[0-9]{6})(?:\/(findings|graph|evidence|issues|page|overlays))?$/i);
    if (req.method === "GET" && m) {
      const runDir = path.join(PROJECTS_DIR, m[1], "runs", m[2]);
      if (!runDir.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(runDir)) {
        sendJson(res, 404, { error: "Run not found" });
        return;
      }
      const serveBase = toServeUrl(runDir);
      try {
        const own = (kind, compute) => sendJsonText(res, 200, runCache.json(kind, runDir, runSignature(runDir), compute));
        if (m[3] === "findings") own("findings", () => buildFindings(runDir, serveBase));
        else if (m[3] === "graph") own("graph", () => buildGraph(runDir, serveBase));
        // Never remembered: this is the check that nothing changed on disk.
        else if (m[3] === "evidence") sendJson(res, 200, await verifyRun(runDir));
        else if (m[3] === "issues") sendJsonText(res, 200, issuesJson(runDir));
        else if (m[3] === "overlays") {
          const dir = path.join(runDir, "a11y-data");
          const list = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJsonSafe(path.join(dir, f))).filter((d) => d && d.overlay) : [];
          sendJson(res, 200, list.map((d) => ({ pageUrl: d.pageUrl, pageLabel: d.pageLabel, viewport: d.viewport, violations: (d.violations || []).length, overlay: { ...d.overlay, shot: d.overlay.shot ? `${serveBase}/${d.overlay.shot}` : null } })));
        }
        else if (m[3] === "page") sendJson(res, 200, pageReplay(runDir, serveBase, new URL(req.url, "http://x").searchParams.get("url") || ""));
        else own("detail", () => runDetail(m[1], m[2], runDir, serveBase));
      } catch (e) {
        sendJson(res, 500, { error: `Could not read this run: ${e.message}` });
      }
      return;
    }
  }

  // Delete one run, or a website with everything it has. Never while a scan
  // is writing, and only by exact name inside the projects folder.
  {
    const m = pathname.match(/^\/api\/(?:runs\/([a-z0-9_-]{1,120})\/([0-9]{8}-[0-9]{6})|sites\/([a-z0-9_-]{1,120}))$/i);
    if (req.method === "DELETE" && m) {
      const slug = m[1] || m[3];
      const siteDir = path.join(PROJECTS_DIR, slug);
      const target = m[2] ? path.join(siteDir, "runs", m[2]) : siteDir;
      if (!target.startsWith(PROJECTS_DIR + path.sep) || !fs.existsSync(target)) {
        sendJson(res, 404, { error: m[2] ? "Run not found" : "Site not found" });
        return;
      }
      if (runState.state === "running") {
        sendJson(res, 409, { error: "Wait for the current scan to finish before deleting results." });
        return;
      }
      try {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
        if (m[2]) fs.rmSync(path.join(siteDir, "issue-index", `${m[2]}.json`), { force: true });
        for (const dir of runSummaries.keys()) if (dir === target || dir.startsWith(target + path.sep)) runSummaries.delete(dir);
        sendJson(res, 200, { deleted: true });
      } catch (e) {
        sendJson(res, 500, { error: `Could not delete everything: ${e.message}. Close any report that is open and try again.` });
      }
      return;
    }
  }

  if (req.method === "GET" && pathname === "/api/history") {
    const history = [];
    if (fs.existsSync(PROJECTS_DIR))
      for (const project of fs.readdirSync(PROJECTS_DIR, {
        withFileTypes: true,
      })) {
        if (!project.isDirectory()) continue;
        const runsDir = path.join(PROJECTS_DIR, project.name, "runs");
        if (!fs.existsSync(runsDir)) continue;
        for (const run of fs.readdirSync(runsDir, { withFileTypes: true })) {
          if (!run.isDirectory()) continue;
          const summary = readJsonSafe(
            path.join(runsDir, run.name, "run-summary.json"),
          );
          if (summary && summary.finishedAt)
            history.push({
              siteName: summary.siteName,
              slug: summary.slug,
              runId: summary.runId,
              finishedAt: summary.finishedAt,
              outcome: summary.outcome,
              action: summary.action,
              error: summary.error || null,
              findings: summary.findings || {},
              durationMs: summary.durationMs || 0,
              reports: summary.reports,
            });
        }
      }
    history.sort((a, b) =>
      String(b.finishedAt).localeCompare(String(a.finishedAt)),
    );
    sendJson(res, 200, history.slice(0, 30));
    return;
  }

  if (req.method === "GET" && pathname === "/api/stream") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    sseClients.add(res);
    res.write(
      `event: connected\ndata: ${JSON.stringify({ state: runState.state })}\n\n`,
    );
    req.on("close", () => sseClients.delete(res));
    return;
  }

  if (req.method === "POST" && pathname === "/api/run") {
    const formData = await readBody(req);
    const error = (runState.state !== "running" && (await egressRefusal(formData))) || startRun(formData);
    if (error) {
      sendJson(res, error === "A run is already in progress." ? 409 : 400, { error });
      return;
    }
    sendJson(res, 202, { accepted: true });
    return;
  }

  if (req.method === "POST" && pathname === "/api/stop") {
    if (runState.state !== "running") {
      sendJson(res, 200, { stopped: false });
      return;
    }
    runState.cancelRequested = true;
    sseSend("log", {
      line: "[QA] Stop requested — terminating the current step…",
    });
    killActiveChild();
    sendJson(res, 200, { stopped: true });
    return;
  }

  const reportFallbacks = {
    reportPath: path.join(BACKSTOP_DATA, "html_report", "index.html"),
    linkReportPath: path.join(BACKSTOP_DATA, "link-report.html"),
    imageReportPath: path.join(BACKSTOP_DATA, "image-report.html"),
    auditReportPath: path.join(BACKSTOP_DATA, "audit-report.html"),
    consoleReportPath: path.join(BACKSTOP_DATA, "console-report.html"),
    layoutReportPath: path.join(BACKSTOP_DATA, "layout-report.html"),
    healthReportPath: path.join(BACKSTOP_DATA, "health-report.html"),
  };

  for (const [ep, key] of [
    ["/open-report", "reportPath"],
    ["/open-link-report", "linkReportPath"],
    ["/open-image-report", "imageReportPath"],
    ["/open-audit-report", "auditReportPath"],
    ["/open-console-report", "consoleReportPath"],
    ["/open-layout-report", "layoutReportPath"],
    ["/open-health-report", "healthReportPath"],
  ]) {
    if (req.method === "GET" && pathname === ep) {
      let report = runState[key];
      if (!report || !fs.existsSync(report)) {
        const fallback = reportFallbacks[key];
        if (fallback && fs.existsSync(fallback)) report = fallback;
      }
      const exists = !!report && fs.existsSync(report);
      if (exists) openInBrowser(report);
      sendJson(res, 200, {
        opened: exists,
        url: exists ? toServeUrl(report) : null,
      });
      return;
    }
  }

  if (req.method === "GET" && pathname.startsWith("/backstop_data/")) {
    serveStaticUnder(BACKSTOP_DATA, "/backstop_data/", req, res, pathname);
    return;
  }

  if (pathname === "/api/configs" || pathname.startsWith("/api/configs/")) {
    ensureSavedConfigsDir();
    const slug = pathname.startsWith("/api/configs/")
      ? decodeURIComponent(pathname.slice("/api/configs/".length))
      : null;
    if (slug !== null && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(slug)) {
      sendJson(res, 400, { error: "Invalid configuration identifier" });
      return;
    }

    if (req.method === "GET" && !slug) {
      sendJson(res, 200, listConfigs());
      return;
    }
    if (req.method === "GET" && slug) {
      const file = path.join(SAVED_CONFIGS_DIR, `${slug}.json`);
      if (!fs.existsSync(file)) {
        sendJson(res, 404, { error: "Not found" });
        return;
      }
      sendJson(res, 200, JSON.parse(fs.readFileSync(file, "utf8")));
      return;
    }
    if (req.method === "POST" && !slug) {
      const body = await readBody(req);
      const name = body.name || "config";
      const base =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") || "config";
      let safeSlug = base,
        n = 2;
      while (true) {
        const file = path.join(SAVED_CONFIGS_DIR, `${safeSlug}.json`);
        if (!fs.existsSync(file)) break;
        let existingName = "";
        try {
          existingName = JSON.parse(fs.readFileSync(file, "utf8")).name || "";
        } catch (_) {
          existingName = "";
        }
        if (existingName === name) break;
        safeSlug = `${base}-${n}`;
        n += 1;
      }
      const payload = {
        name,
        formData: stripPasswords(sanitizeFormDataUrls(body.formData)),
      };
      fs.writeFileSync(
        path.join(SAVED_CONFIGS_DIR, `${safeSlug}.json`),
        JSON.stringify(payload, null, 2),
        "utf8",
      );
      sendJson(res, 200, { slug: safeSlug, name });
      return;
    }
    if (req.method === "DELETE" && slug) {
      const file = path.join(SAVED_CONFIGS_DIR, `${slug}.json`);
      if (fs.existsSync(file)) fs.unlinkSync(file);
      let purged = false;
      if (/(?:\?|&)purge=1(?:&|$)/.test(req.url || "")) {
        // Project folders are named with underscores (config-generator.js);
        // the saved-setup slug uses hyphens, so convert before looking it up.
        const safe = String(slug).toLowerCase().replace(/[^a-z0-9]+/g, "_");
        const dir = safe ? path.join(PROJECTS_DIR, safe) : "";
        if (
          dir &&
          dir.startsWith(PROJECTS_DIR + path.sep) &&
          fs.existsSync(dir)
        ) {
          try {
            fs.rmSync(dir, { recursive: true, force: true });
            purged = true;
          } catch (e) {
            logger.error(`Purge failed for ${safe}: ${e.message}`);
          }
        }
      }
      sendJson(res, 200, { deleted: true, purged });
      return;
    }
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
}

function start() {
  if (process.env.QUALITYLENS_MODE === "hosted")
    throw new Error(
      "The original QualityLens studio is local only. Use the separate platform preview for hosted development.",
    );
  ensureSavedConfigsDir();
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      logger.error(`Request error: ${err.message}`);
      if (!res.headersSent) sendJson(res, 500, { error: err.message });
    });
  });

  server.listen(PORT, "127.0.0.1", () => {
    const localUrl = `http://127.0.0.1:${PORT}`;
    logger.section("QualityLens");
    logger.success(`Dashboard running at ${localUrl}`);
    logger.info("Press Ctrl+C to stop.");
    if (!process.env.VQA_SKIP_OPEN) openInBrowser(localUrl);
  });

  setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(": keep-alive\n\n");
      } catch (_) {
        sseClients.delete(res);
      }
    }
  }, 15000).unref();

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE")
      logger.error(
        `Port ${PORT} is in use. Start with STUDIO_PORT=<other> to change it.`,
      );
    else logger.error(`Server error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { start, handleRequest, prewarm, approveBaseline, toServeUrl, serverRunPolicy, incompleteChecks, whyIncomplete, egressRefusal };
