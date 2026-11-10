"use strict";

// Apply CDN/WAF Playwright stealth patch
const path = require("path");
const patchPath = path
  .join(__dirname, "../stealth-patch.js")
  .replace(/\\/g, "/");
if (require("fs").existsSync(patchPath)) {
  require(patchPath);
  process.env.NODE_OPTIONS =
    (process.env.NODE_OPTIONS || "") + ` --require "${patchPath}"`;
}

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
  ENGINE_ARGS,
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
const SAVED_CONFIGS_DIR = path.join(__dirname, "saved-configs");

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
  cancelRequested: false,
};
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
  const viewports = Array.isArray(cfg.viewports) ? cfg.viewports : [];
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
  const trimmed = line.replace(/\s+$/, "");
  if (!trimmed) return;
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
  const binName = process.platform === "win32" ? "backstop.cmd" : "backstop";
  const localBin = path.join(PROJECT_ROOT, "node_modules", ".bin", binName);
  if (fs.existsSync(localBin)) return { cmd: localBin, prefixArgs: [] };
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  return { cmd: npx, prefixArgs: ["backstop"] };
}

function spawnStreaming(cmd, args, cwd, extraEnv, opts = {}) {
  return new Promise((resolve) => {
    const useShell = !!opts.shell && process.platform === "win32";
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

async function runBackstop(action, shieldEnv, extraArgs = []) {
  try {
    await cleanupBrowserArtifacts();
  } catch (_) {}
  const { cmd, prefixArgs } = resolveBackstopBin();
  const args = [
    ...prefixArgs,
    action,
    "--config",
    "runtime-backstop.json",
    ...extraArgs,
  ];
  return spawnStreaming(cmd, args, PROJECT_ROOT, shieldEnv, { shell: true });
}

function runCli(subcommand, shieldEnv) {
  const args = ["cli.js", subcommand, "--no-open"];
  return spawnStreaming(process.execPath, args, PROJECT_ROOT, shieldEnv, {
    shell: false,
  });
}

function writeAuditInput(formData) {
  const urls = parseUrls(formData.urlsRaw || "");
  let auditUrls = urls;
  if (
    formData.compareMode === "cross-env" &&
    formData.crossEnvPairMode === "different-sites"
  ) {
    const testUrls = parseUrls(formData.testUrlsRaw || "");
    if (testUrls.length) auditUrls = testUrls;
  } else if (formData.compareMode === "cross-env") {
    auditUrls = urls.map((u) =>
      resolveTestUrl(u, formData.siteGroups, formData.testBaseUrl),
    );
  }
  const categories =
    Array.isArray(formData.auditCategories) && formData.auditCategories.length
      ? formData.auditCategories
      : ["performance", "accessibility", "best-practices", "seo"];
  let output = {};
  try {
    output =
      JSON.parse(
        fs.readFileSync(path.join(PROJECT_ROOT, "runtime-config.json"), "utf8"),
      ).output || {};
  } catch (_) {
    output = {};
  }
  const input = {
    urls: auditUrls,
    categories,
    formFactor: formData.auditFormFactor === "mobile" ? "mobile" : "desktop",
    siteName: formData.siteName || "",
    outputDir: output.runDir
      ? path.join(PROJECT_ROOT, output.runDir)
      : BACKSTOP_DATA,
    lighthouseDir: output.lighthouseDir
      ? path.join(PROJECT_ROOT, output.lighthouseDir)
      : path.join(BACKSTOP_DATA, "lighthouse"),
    dismissGates: formData.auditDismiss !== false,
  };
  fs.mkdirSync(BACKSTOP_DATA, { recursive: true });
  fs.writeFileSync(
    path.join(BACKSTOP_DATA, "audit-input.json"),
    JSON.stringify(input, null, 2),
    "utf8",
  );
  return input;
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

function slugify(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function toServeUrl(absPath) {
  if (!absPath) return null;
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
      const n =
        (
          (readJsonSafe(path.join(OUT.runDir, "audit-results.json")) || {})
            .summary || {}
        ).accessibilityIssuePages || 0;
      return n ? `${n} a11y page${n === 1 ? "" : "s"}` : "";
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

async function runBackstopStage(action, shieldEnv, extraArgs = []) {
  let result = await runBackstop(action, shieldEnv, extraArgs);
  let attempt = 0;
  while (
    result.code !== 0 &&
    result.lastError &&
    RETRYABLE_ERROR_RE.test(result.lastError) &&
    attempt < MAX_RETRYABLE_ATTEMPTS
  ) {
    attempt += 1;
    const resuming = extraArgs.includes("-i") || extraArgs.includes("--i");
    sseSend("log", {
      line: `[QA] Transient failure detected (${result.lastError.slice(0, 120)}). Cleaning up and ${resuming ? "RESUMING (already-captured images are kept)" : "retrying"} — attempt ${attempt} of ${MAX_RETRYABLE_ATTEMPTS}...`,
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
  const cfgPath = path.join(PROJECT_ROOT, "runtime-backstop.json");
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

async function captureTestChunked(shieldEnv, testDir, runId) {
  const cfgPath = path.join(PROJECT_ROOT, "runtime-backstop.json");
  const fullCfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const allScenarios = Array.isArray(fullCfg.scenarios)
    ? fullCfg.scenarios
    : [];
  const slices = chunkArray(allScenarios, CHUNK_SIZE);
  const reportJsonPath = path.join(
    testDir || path.join(BACKSTOP_DATA, "bitmaps_test"),
    runId,
    "report.json",
  );

  let failedChunks = 0;
  sseSend("log", {
    line: `[QA] Running visual comparison in ${slices.length} chunk(s) of up to ${CHUNK_SIZE} scenario(s) (shared run id ${runId} — chunks merge into one report)...`,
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
      const { code, lastError } = await runBackstopStage("test", shieldEnv);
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
      fs.writeFileSync(cookiePath, "[]", "utf8");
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
  const executablePath = firstExistingPath(CHROME_CANDIDATES);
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

async function runPipeline(formData) {
  runState.state = "running";
  runState.error = null;
  runState.reportPath = null;
  runState.linkReportPath = null;
  runState.imageReportPath = null;
  runState.auditReportPath = null;
  runState.consoleReportPath = null;
  runState.consoleExcelPath = null;
  runState.layoutReportPath = null;
  runState.cancelRequested = false;

  const action = formData.action || "test";
  const runStartedAt = Date.now();
  const runId = makeRunId();
  const fromSavedConfig = !!formData.configSlug;
  let slug = slugify(formData.configSlug || formData.siteName || "") || "adhoc";
  if (
    !fromSavedConfig &&
    slug !== "adhoc" &&
    fs.existsSync(path.join(SAVED_CONFIGS_DIR, slug + ".json"))
  )
    slug = slug + "-adhoc";
  formData._runId = runId;
  formData.configSlug = slug;

  startRunLog(action, slug);
  try {
    const generated = generateRuntimeConfigs(formData, PROJECT_ROOT);
    if (!generated.scenarios || !generated.scenarios.length)
      throw new Error(
        "No valid URLs to run — add at least one http(s) URL and try again.",
      );

    const o = generated.runtimeConfig.output || {};
    const abs = (rel) => (rel ? path.join(PROJECT_ROOT, rel) : null);
    const OUT = {
      slug: o.siteSlug || slug,
      runId,
      configDir: abs(
        (o.output || generated).runDir
          ? path.dirname((o.output || generated).runDir)
          : null,
      ),
      runDir: abs(generated.runDir),
      referenceDir: abs(generated.referenceDir),
      referenceRel: generated.referenceDir || "",
      testDir: abs(generated.testDir),
      htmlReportDir: abs(generated.htmlReportDir),
      linkDataDir: abs(generated.linkDataDir),
      linkReport: abs(generated.linkReport),
      imageDataDir: abs(generated.imageDataDir),
      imageReport: abs(generated.imageReport),
      consoleDataDir: abs(generated.consoleDataDir),
      consoleReport: abs(generated.consoleReport),
      consoleExcel: abs(generated.consoleExcel),
      lighthouseDir: abs(generated.lighthouseDir),
      auditReport: abs(generated.auditReport),
      linkscanDir: abs(generated.linkscanDir),
    };

    try {
      const cd = OUT.configDir || path.dirname(OUT.runDir || "");
      if (cd) {
        fs.mkdirSync(cd, { recursive: true });
        fs.writeFileSync(
          path.join(cd, "config.json"),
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

    const vpCount =
      Array.isArray(formData.viewportLabels) && formData.viewportLabels.length
        ? formData.viewportLabels.length
        : 1;
    sseSend("log", {
      line: `[QA] Generated config: ${generated.scenarios.length} scenario(s) × ~${vpCount} viewport(s).`,
    });
    if (OUT.runDir)
      sseSend("log", {
        line: `[QA] Output → ${path.relative(PROJECT_ROOT, OUT.runDir)}`,
      });

    const shieldEnv = {};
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

    // ── Advanced settings → env vars for child processes ─────────────────────
    const adv = formData.advancedSettings || {};
    const captureLimit = adv.asyncCaptureLimit || formData.concurrency;
    if (captureLimit) shieldEnv.VQA_CAPTURE_CONCURRENCY = String(captureLimit);
    if (adv.chunkSize) shieldEnv.VQA_CHUNK_SIZE = String(adv.chunkSize);
    if (adv.maxRetryAttempts)
      shieldEnv.VQA_MAX_RETRIES = String(adv.maxRetryAttempts);
    if (adv.gateProbeMs) shieldEnv.VQA_GATE_PROBE_MS = String(adv.gateProbeMs);
    if (adv.gateNavTimeoutMs)
      shieldEnv.VQA_GATE_NAV_TIMEOUT_MS = String(adv.gateNavTimeoutMs);
    if (adv.stabilityTimeoutMs)
      shieldEnv.VISUAL_STABILITY_TIMEOUT_MS = String(adv.stabilityTimeoutMs);
    if (adv.lazyLoadTimeoutMs)
      shieldEnv.VQA_LAZYLOAD_TIMEOUT_MS = String(adv.lazyLoadTimeoutMs);
    if (adv.fontTimeoutMs)
      shieldEnv.VQA_FONT_TIMEOUT_MS = String(adv.fontTimeoutMs);

    const checkLinks =
      formData.action === "links-only" || !!formData.checkLinks;
    const checkImages = !!formData.checkImages;
    const runAudit = formData.action === "audit-only" || !!formData.runAudit;
    const checkConsole = !!formData.checkConsole;

    const captureReference = async () => {
      const refDir = OUT.referenceDir;
      if (
        !process.env.QUALITYLENS_BACKSTOP_CLI &&
        fs.existsSync(
          path.join(PROJECT_ROOT, "forks", "backstopjs", "cli", "index.js"),
        )
      ) {
        // Let the fork own the transaction against the real baseline directory.
        // An outer delete/copy would bypass its version history and rollback.
        sseSend("log", {
          line: "[QA] Capturing a transactional, versioned baseline with the native visual engine…",
        });
        const { code, lastError } = await runBackstopStage(
          "reference",
          shieldEnv,
          formData.resumeReference === true ? ["-i"] : [],
        );
        if (code !== 0)
          throw new Error(describeFailure("Reference capture", lastError));
        if (countPngs(refDir) === 0)
          throw new Error("Reference capture produced no images.");
        return;
      }
      const beforeCount = countPngs(refDir);
      const freshReference =
        formData.freshReference === true ||
        action === "reference-and-test" ||
        action === "reference";
      const resumeReference = formData.resumeReference === true;

      if (!freshReference) {
        clearReadOnlyFlags(refDir);
        if (!resumeReference) {
          sseSend("log", {
            line: `[QA] Capturing reference in place (${beforeCount} existing image(s) preserved; all current URLs are re-captured)...`,
          });
          const { code, lastError } = await runBackstopStage(
            "reference",
            shieldEnv,
            ["-i"],
          );
          if (code !== 0)
            throw new Error(describeFailure("Reference capture", lastError));
          const afterCount = countPngs(refDir);
          if (afterCount < beforeCount)
            sseSend("log", {
              line: `[QA] ⚠ Reference images: ${beforeCount} → ${afterCount} (went down). In-place mode never deletes, so this means BackstopJS could not write some images — check the log above for capture errors.`,
            });
          else
            sseSend("log", {
              line: `[QA] Reference captured: ${afterCount} image(s) (overwritten in place; none deleted).`,
            });
          return;
        }
        await captureReferenceResume(refDir, shieldEnv, beforeCount);
        return;
      }

      // Fresh rebuild: atomic swap via staging
      const stageDir = path.join(
        path.dirname(OUT.referenceDir),
        ".reference_staging",
      );
      forceRemoveDir(stageDir);
      fs.mkdirSync(stageDir, { recursive: true });

      const cfgPath = path.join(PROJECT_ROOT, "runtime-backstop.json");
      const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      const originalRefPath = cfg.paths.bitmaps_reference;
      cfg.paths.bitmaps_reference = path.relative(PROJECT_ROOT, stageDir);
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), "utf8");

      let captureOk = false;
      try {
        sseSend("log", {
          line: `[QA] Rebuilding baseline from scratch into a staging folder (current ${beforeCount} image(s) kept safe until this succeeds)...`,
        });
        await captureReferenceResume(stageDir, shieldEnv, 0);
        captureOk = true;
      } finally {
        cfg.paths.bitmaps_reference = originalRefPath;
        fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), "utf8");
      }

      const stagedCount = countPngs(stageDir);
      if (!captureOk || stagedCount === 0) {
        forceRemoveDir(stageDir);
        throw new Error(
          "Reference rebuild produced no images — the previous baseline was left untouched.",
        );
      }

      clearReadOnlyFlags(refDir);
      forceRemoveDir(refDir);
      const copied = safeCopyDir(stageDir, refDir);
      forceRemoveDir(stageDir);
      sseSend("log", {
        line: `[QA] Baseline rebuilt: ${beforeCount} → ${copied} image(s) (old set replaced only after the new capture succeeded).`,
      });
    };

    const performAudit = async () => {
      writeAuditInput(formData);
      sseSend("log", {
        line: "[QA] Running Lighthouse + accessibility audits (a fresh Chrome per page — this can take a minute each)...",
      });
      const { code } = await runCli("audit", shieldEnv);
      const auditReport =
        OUT.auditReport || path.join(BACKSTOP_DATA, "audit-report.html");
      if (fs.existsSync(auditReport)) {
        runState.auditReportPath = auditReport;
        if (code === 1)
          sseSend("log", {
            line: "[QA] Audit complete — accessibility issues were found (see the audit report).",
          });
        else sseSend("log", { line: "[QA] Audit complete." });
        emitReportReady(
          "audit",
          runState.auditReportPath,
          reportNote("audit", OUT),
        );
      } else
        sseSend("log", {
          line: "[QA] ⚠ Audit produced no report (see the log above for the cause).",
        });
    };

    const performLayout = async () => {
      sseSend("progress", {
        pct: 98,
        stage: "layout",
        label: "Building Mobile Layout & Overlap Report...",
      });
      try {
        const {
          generateLayoutReport,
        } = require("../engines/layout/layout-reporter");
        const dataDir =
          OUT.layoutDataDir || path.join(OUT.runDir, "layout-data");
        const reportFile =
          OUT.layoutReport || path.join(OUT.runDir, "layout-report.html");
        const ok = generateLayoutReport(dataDir, reportFile);
        if (ok && fs.existsSync(reportFile)) {
          runState.layoutReportPath = reportFile;
          sseSend("log", {
            line: "[QA] Mobile Layout & Overlap report generated.",
          });
          emitReportReady(
            "layout",
            runState.layoutReportPath,
            "Layout Checked",
          );
        }
      } catch (e) {
        sseSend("log", { line: `[QA] ⚠ Layout report error: ${e.message}` });
      }
    };

    const performConsole = async () => {
      sseSend("log", { line: "[QA] Building console-error report..." });
      const { code } = await runCli("console", shieldEnv);
      const consoleReport =
        OUT.consoleReport || path.join(BACKSTOP_DATA, "console-report.html");
      const consoleExcel =
        OUT.consoleExcel || path.join(BACKSTOP_DATA, "console-report.xlsx");
      if (fs.existsSync(consoleReport)) {
        runState.consoleReportPath = consoleReport;
        if (fs.existsSync(consoleExcel))
          runState.consoleExcelPath = consoleExcel;
        if (code === 1)
          sseSend("log", {
            line: "[QA] Console check complete — errors were found (see the console report / Excel).",
          });
        else
          sseSend("log", {
            line: "[QA] Console check complete — no console errors.",
          });
        emitReportReady(
          "console",
          runState.consoleReportPath,
          reportNote("console", OUT),
        );
        emitReportReady(
          "consoleExcel",
          runState.consoleExcelPath,
          reportNote("consoleExcel", OUT),
        );
      } else
        sseSend("log", {
          line: "[QA] ⚠ Console check produced no report (no data collected on this run).",
        });
    };

    if (action !== "audit-only") {
      sseSend("progress", {
        pct: 15,
        stage: "auth",
        label: "Establishing Login & Access Gate Sessions...",
      });
      await establishLoginSessions(formData);
    }

    if (action === "links-only") {
      forceRemoveDir(OUT.linkscanDir);
      forceRemoveDir(OUT.linkDataDir);
      if (checkConsole) forceRemoveDir(OUT.consoleDataDir);
      if (checkImages) forceRemoveDir(OUT.imageDataDir);
      sseSend("progress", {
        pct: 30,
        stage: "links-capture",
        label: "Collecting Links (capture pass)...",
      });
      await runBackstopStage("reference", shieldEnv);
      sseSend("progress", {
        pct: 60,
        stage: "links",
        label: "Validating Links...",
      });
      await runCli("links", shieldEnv);
      runState.linkReportPath = OUT.linkReport;
      emitReportReady("link", runState.linkReportPath, reportNote("link", OUT));
      if (checkConsole) await performConsole();
      if (checkImages) {
        sseSend("progress", {
          pct: 85,
          stage: "images",
          label: "Building image report...",
        });
        await runCli("images", shieldEnv);
        runState.imageReportPath = OUT.imageReport;
        emitReportReady(
          "image",
          runState.imageReportPath,
          reportNote("image", OUT),
        );
      }
      forceRemoveDir(OUT.linkscanDir);
    } else if (action === "audit-only") {
      sseSend("progress", {
        pct: 50,
        stage: "audit",
        label: "Running Lighthouse Audits...",
      });
      await performAudit();
    } else if (action === "reference") {
      sseSend("progress", {
        pct: 50,
        stage: "reference",
        label: "Capturing Baseline Golden Reference...",
      });
      await captureReference();
    } else if (action === "test" || action === "reference-and-test") {
      const checkVisual = formData.checkVisual !== false;
      // A saved baseline must survive ordinary test runs. Only an explicit
      // reference capture or a live cross-environment comparison replaces it.
      const referenceConfig = readJsonSafe(
        path.join(PROJECT_ROOT, "runtime-backstop.json"),
      );
      const hasReference = countPngs(OUT.referenceDir) > 0;
      const completeReference = generated.scenarios.every((s) =>
        scenarioFullyCaptured(referenceConfig, s, OUT.referenceDir),
      );
      if (
        checkVisual &&
        formData.compareMode !== "cross-env" &&
        hasReference &&
        !completeReference
      ) {
        throw new Error(
          "The saved baseline does not cover these URLs and screen sizes. Use Capture Reference to intentionally update it, or restore the previous selection.",
        );
      }
      const needsReference =
        formData.compareMode === "cross-env" || !hasReference;
      if (action === "reference-and-test" && checkVisual && needsReference) {
        sseSend("progress", {
          pct: 25,
          stage: "reference",
          label: "Capturing Baseline Reference...",
        });
        await captureReference();
      }
      if (checkLinks) forceRemoveDir(OUT.linkDataDir);
      if (checkConsole) forceRemoveDir(OUT.consoleDataDir);
      if (checkImages) forceRemoveDir(OUT.imageDataDir);

      if (checkVisual) {
        sseSend("progress", {
          pct: 55,
          stage: "visual",
          label: "Capturing and Comparing Visual Diffs...",
        });
        await captureTestChunked(shieldEnv, OUT.testDir, OUT.runId);
        runState.reportPath = path.join(OUT.htmlReportDir, "index.html");
        emitReportReady("qa", runState.reportPath, reportNote("qa", OUT));
      } else if (
        checkLinks ||
        checkImages ||
        checkConsole ||
        formData.checkLayout !== false
      ) {
        sseSend("progress", {
          pct: 50,
          stage: "collectors",
          label: "Capturing pages for collectors...",
        });
        await captureTestChunked(shieldEnv, OUT.testDir, OUT.runId);
      } else {
        sseSend("log", {
          line: "[QA] Visual diff comparison skipped by user request.",
        });
      }

      if (checkLinks) {
        sseSend("progress", {
          pct: 75,
          stage: "links",
          label: "Validating Links...",
        });
        await runCli("links", shieldEnv);
        runState.linkReportPath = OUT.linkReport;
        emitReportReady(
          "link",
          runState.linkReportPath,
          reportNote("link", OUT),
        );
      }
      if (checkConsole) {
        sseSend("progress", {
          pct: 85,
          stage: "console",
          label: "Checking Console Errors...",
        });
        await performConsole();
      }
      if (runAudit) {
        sseSend("progress", {
          pct: 90,
          stage: "audit",
          label: "Running Lighthouse Audit...",
        });
        await performAudit();
      }
      if (checkImages) {
        sseSend("progress", {
          pct: 95,
          stage: "images",
          label: "Building Image Checker Report...",
        });
        await runCli("images", shieldEnv);
        runState.imageReportPath = OUT.imageReport;
        emitReportReady(
          "image",
          runState.imageReportPath,
          reportNote("image", OUT),
        );
      }
      if (formData.checkLayout !== false) {
        await performLayout();
      }
    }

    if (runState.cancelRequested) {
      runState.state = "idle";
      sseSend("stopped", { message: "Run stopped." });
      logger.warn("Pipeline stopped by user.");
      return;
    }
    if (action !== "reference") {
      const requiredReports = [
        [checkLinks, "linkReportPath", "Links"],
        [checkImages, "imageReportPath", "Images"],
        [checkConsole, "consoleReportPath", "Browser errors"],
        [runAudit, "auditReportPath", "Lighthouse"],
        [
          formData.checkLayout === true &&
            ["test", "reference-and-test"].includes(action),
          "layoutReportPath",
          "Layout",
        ],
        [
          formData.checkVisual === true &&
            ["test", "reference-and-test"].includes(action),
          "reportPath",
          "Visual comparison",
        ],
      ];
      const missing = requiredReports
        .filter(
          ([selected, key]) =>
            selected && (!runState[key] || !fs.existsSync(runState[key])),
        )
        .map(([, , name]) => name);
      if (missing.length)
        throw new Error(
          `These checks did not produce a report: ${missing.join(", ")}. See Activity for the execution error.`,
        );
    }
    runState.state = "done";

    const qaExists =
      !!runState.reportPath && fs.existsSync(runState.reportPath);
    const linkExists =
      !!runState.linkReportPath && fs.existsSync(runState.linkReportPath);
    const imageExists =
      !!runState.imageReportPath && fs.existsSync(runState.imageReportPath);
    const auditExists =
      !!runState.auditReportPath && fs.existsSync(runState.auditReportPath);
    const consoleExists =
      !!runState.consoleReportPath && fs.existsSync(runState.consoleReportPath);
    const consoleExcelExists =
      !!runState.consoleExcelPath && fs.existsSync(runState.consoleExcelPath);

    const visualResults = readJsonSafe(
      path.join(OUT.testDir, OUT.runId, "report.json"),
    );
    const linksSummary =
      (readJsonSafe(path.join(OUT.runDir, "link-results.json")) || {})
        .summary || {};
    const imageSummary =
      (readJsonSafe(path.join(OUT.runDir, "image-results.json")) || {})
        .summary || {};
    const consoleSummary =
      readJsonSafe(path.join(OUT.runDir, "console-results.json")) || {};
    const auditResults =
      readJsonSafe(path.join(OUT.runDir, "audit-results.json")) || [];
    const layoutDataDir = path.join(OUT.runDir, "layout-data");
    const layoutIssues = fs.existsSync(layoutDataDir)
      ? fs
          .readdirSync(layoutDataDir)
          .filter((file) => file.endsWith(".json"))
          .reduce(
            (total, file) =>
              total +
              ((
                (readJsonSafe(path.join(layoutDataDir, file)) || {}).summary ||
                {}
              ).totalIssues || 0),
            0,
          )
      : 0;
    const findings = {
      visual: qaExists
        ? (visualResults?.tests || []).filter((test) => test.status === "fail")
            .length
        : 0,
      links: (linksSummary.broken || 0) + (linksSummary["env-leak"] || 0),
      images: imageSummary.broken || 0,
      console: consoleSummary.totalErrors || 0,
      layout: layoutIssues,
      audit: Array.isArray(auditResults)
        ? auditResults.reduce(
            (total, result) =>
              total +
              Object.values(result.failingIssues || {}).reduce(
                (n, issues) => n + issues.length,
                0,
              ),
            0,
          )
        : 0,
    };
    const hasFindings = Object.values(findings).some((count) => count > 0);
    runState.findings = findings;
    runState.state = hasFindings ? "issues" : "success";

    try {
      if (OUT.runDir) {
        const rj = readJsonSafe(
          path.join(OUT.testDir, OUT.runId, "report.json"),
        );
        const tests = rj && Array.isArray(rj.tests) ? rj.tests : null;
        const summary = {
          slug: OUT.slug,
          runId: OUT.runId,
          action,
          siteName: formData.siteName || "",
          startedAt: new Date(runStartedAt).toISOString(),
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - runStartedAt,
          outcome: hasFindings ? "issues-found" : "completed",
          findings,
          reports: {
            comparison: qaExists ? toServeUrl(runState.reportPath) : null,
            link: linkExists ? toServeUrl(runState.linkReportPath) : null,
            image: imageExists ? toServeUrl(runState.imageReportPath) : null,
            audit: auditExists ? toServeUrl(runState.auditReportPath) : null,
            console: consoleExists
              ? toServeUrl(runState.consoleReportPath)
              : null,
            consoleExcel: consoleExcelExists
              ? toServeUrl(runState.consoleExcelPath)
              : null,
            layout: runState.layoutReportPath
              ? toServeUrl(runState.layoutReportPath)
              : null,
          },
          visual: tests
            ? {
                total: tests.length,
                failed: tests.filter((t) => t.status === "fail").length,
                passed: tests.filter((t) => t.status === "pass").length,
              }
            : null,
          links:
            (readJsonSafe(path.join(OUT.runDir, "link-results.json")) || {})
              .summary || null,
          console: (() => {
            const j = readJsonSafe(
              path.join(OUT.runDir, "console-results.json"),
            );
            return j
              ? {
                  totalErrors: j.totalErrors || 0,
                  pagesWithErrors: j.pagesWithErrors || 0,
                }
              : null;
          })(),
          audit:
            (readJsonSafe(path.join(OUT.runDir, "audit-results.json")) || {})
              .summary || null,
        };
        fs.writeFileSync(
          path.join(OUT.runDir, "run-summary.json"),
          JSON.stringify(summary, null, 2),
          "utf8",
        );
        sseSend("log", {
          line: "[QA] run-summary.json written (machine-readable summary of this run).",
        });
      }
    } catch (_) {}

    sseSend("complete", {
      action,
      findings,
      hasFindings,
      layoutReportUrl: runState.layoutReportPath
        ? toServeUrl(runState.layoutReportPath)
        : null,
      reportUrl: qaExists ? toServeUrl(runState.reportPath) : null,
      linkReportUrl: linkExists ? toServeUrl(runState.linkReportPath) : null,
      imageReportUrl: imageExists ? toServeUrl(runState.imageReportPath) : null,
      auditReportUrl: auditExists ? toServeUrl(runState.auditReportPath) : null,
      consoleReportUrl: consoleExists
        ? toServeUrl(runState.consoleReportPath)
        : null,
      consoleExcelUrl: consoleExcelExists
        ? toServeUrl(runState.consoleExcelPath)
        : null,
      reportOpen: qaExists ? "/open-report" : null,
      linkReportOpen: linkExists ? "/open-link-report" : null,
      imageReportOpen: imageExists ? "/open-image-report" : null,
      auditReportOpen: auditExists ? "/open-audit-report" : null,
      consoleReportOpen: consoleExists ? "/open-console-report" : null,
      notes: {
        qa: reportNote("qa", OUT),
        link: reportNote("link", OUT),
        image: reportNote("image", OUT),
        audit: reportNote("audit", OUT),
        console: reportNote("console", OUT),
        consoleExcel: reportNote("consoleExcel", OUT),
      },
    });

    pruneOldRuns(OUT.configDir || null, keepRuns());
    logger.success("Pipeline complete.");
  } catch (err) {
    if (runState.cancelRequested) {
      runState.state = "idle";
      sseSend("stopped", { message: "Run stopped." });
      logger.warn("Pipeline stopped by user.");
    } else {
      runState.state = "error";
      runState.error = err.message;
      sseSend("error", { message: err.message });
      logger.error(`Pipeline failed: ${err.message}`);
    }
  } finally {
    if (currentLogPath)
      sseSend("log", {
        line: `[QA] Full log saved to ${path.relative(PROJECT_ROOT, currentLogPath)}`,
      });
    endRunLog();
  }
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
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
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
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".xls": "application/vnd.ms-excel",
  ".csv": "text/csv; charset=utf-8",
};

function serveStaticUnder(rootDir, prefix, req, res, pathname) {
  const rel = decodeURIComponent(pathname.slice(prefix.length));
  const target = path.join(rootDir, rel);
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

  if (
    req.method === "GET" &&
    ["/assets/simple-studio.css", "/assets/simple-studio.js"].includes(pathname)
  ) {
    serveStaticUnder(
      path.join(__dirname, "assets"),
      "/assets/",
      req,
      res,
      pathname,
    );
    return;
  }

  if (req.method === "GET" && pathname === "/") {
    fs.readFile(path.join(__dirname, "dashboard.html"), (err, buf) => {
      if (err) {
        res.writeHead(500);
        res.end("dashboard.html not found");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(buf);
    });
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

  async function fetchSitemap(inputUrl, opts = {}) {
    if (!inputUrl) throw new Error("URL parameter is required.");
    let targetUrl = inputUrl.trim();
    if (!/^https?:\/\//i.test(targetUrl)) targetUrl = "https://" + targetUrl;

    let parsedOrigin = "";
    try {
      parsedOrigin = new URL(targetUrl).origin;
    } catch (e) {
      throw new Error("Invalid URL provided.");
    }

    const urlsFound = new Set();
    urlsFound.add(targetUrl);

    const fetchText = async (url, timeoutMs = 8000) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers = {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) QualityLens/1.0",
        };
        if (opts.auth && opts.auth.username) {
          const creds = `${opts.auth.username}:${opts.auth.password || ""}`;
          headers["Authorization"] =
            `Basic ${Buffer.from(creds).toString("base64")}`;
        }
        const res = await fetch(url, { signal: controller.signal, headers });
        if (res.ok) return await res.text();
        return null;
      } catch (_) {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const extractLocsFromXml = (xmlText) => {
      const locs = [];
      const re = /<loc>\s*(https?:\/\/[^<]+)\s*<\/loc>/gi;
      let m;
      while ((m = re.exec(xmlText)) !== null) {
        const u = m[1].trim();
        if (u) locs.push(u);
      }
      return locs;
    };

    // 1. Check Robots.txt for Sitemap directives
    const robotsText = await fetchText(`${parsedOrigin}/robots.txt`);
    const sitemapCandidates = [];
    if (robotsText) {
      const re = /^Sitemap:\s*(https?:\/\/\S+)/gim;
      let m;
      while ((m = re.exec(robotsText)) !== null) {
        sitemapCandidates.push(m[1].trim());
      }
    }

    // Common sitemap locations
    if (!sitemapCandidates.length) {
      sitemapCandidates.push(
        targetUrl.endsWith(".xml") ? targetUrl : `${parsedOrigin}/sitemap.xml`,
        `${parsedOrigin}/sitemap_index.xml`,
        `${parsedOrigin}/sitemap-index.xml`,
      );
    } else if (targetUrl.endsWith(".xml")) {
      sitemapCandidates.unshift(targetUrl);
    }

    // Process sitemaps (including index sitemaps)
    const processed = new Set();
    for (const smUrl of sitemapCandidates) {
      if (processed.has(smUrl)) continue;
      processed.add(smUrl);
      const xml = await fetchText(smUrl);
      if (xml) {
        const locs = extractLocsFromXml(xml);
        for (const loc of locs) {
          if (/\.xml(\?|$)/i.test(loc) && !processed.has(loc)) {
            processed.add(loc);
            const subXml = await fetchText(loc);
            if (subXml)
              extractLocsFromXml(subXml).forEach((l) => urlsFound.add(l));
          } else {
            urlsFound.add(loc);
          }
        }
      }
    }

    // 2. Fallback / Hybrid Homepage DOM Link Extraction (<a href="...">)
    const pageHtml = await fetchText(targetUrl);
    if (pageHtml) {
      const hrefRe = /href=["']([^"']+)["']/gi;
      let m;
      while ((m = hrefRe.exec(pageHtml)) !== null) {
        const href = m[1].trim();
        if (
          !href ||
          href.startsWith("#") ||
          href.startsWith("javascript:") ||
          href.startsWith("mailto:") ||
          href.startsWith("tel:")
        )
          continue;
        try {
          const absUrl = new URL(href, targetUrl);
          if (absUrl.origin === parsedOrigin) {
            absUrl.hash = "";
            urlsFound.add(absUrl.href);
          }
        } catch (_) {}
      }
    }

    const resultList = Array.from(urlsFound);
    return {
      ok: true,
      urls: resultList,
      count: resultList.length,
      source: "sitemap+homepage",
    };
  }

  if (req.method === "POST" && pathname === "/api/fetch-sitemap") {
    const body = await readBody(req);
    const auth = body.auth && body.auth.username ? body.auth : null;
    try {
      const result = await fetchSitemap(body.url || "", {
        auth,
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
    const reports = {};
    for (const [kind, key] of Object.entries({
      qa: "reportPath",
      link: "linkReportPath",
      image: "imageReportPath",
      console: "consoleReportPath",
      layout: "layoutReportPath",
      audit: "auditReportPath",
    })) {
      if (runState[key] && fs.existsSync(runState[key]))
        reports[kind] = toServeUrl(runState[key]);
    }
    sendJson(res, 200, {
      state: runState.state,
      error: runState.error,
      findings: runState.findings || {},
      reports,
    });
    return;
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
    if (runState.state === "running") {
      sendJson(res, 409, { error: "A run is already in progress." });
      return;
    }
    const formData = await readBody(req);
    const urls = parseUrls(formData.urlsRaw || "");
    if (
      !urls.length ||
      urls.some((value) => {
        try {
          const u = new URL(value);
          return !["http:", "https:"].includes(u.protocol) || !u.hostname;
        } catch {
          return true;
        }
      })
    ) {
      sendJson(res, 400, {
        error: "Add at least one valid http(s) website URL.",
      });
      return;
    }
    if (
      ![
        "test",
        "reference",
        "reference-and-test",
        "links-only",
        "audit-only",
      ].includes(formData.action)
    ) {
      sendJson(res, 400, { error: "Choose a supported check action." });
      return;
    }
    if (
      formData.action !== "reference" &&
      !["links-only", "audit-only"].includes(formData.action) &&
      ![
        "checkVisual",
        "checkLinks",
        "checkImages",
        "checkConsole",
        "checkLayout",
        "runAudit",
      ].some((key) => formData[key] === true)
    ) {
      sendJson(res, 400, { error: "Select at least one check." });
      return;
    }
    runState.state = "running"; // Reserve before yielding to another request.
    runState.findings = {};
    sendJson(res, 202, { accepted: true });
    setImmediate(() => runPipeline(formData));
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
  };

  for (const [ep, key] of [
    ["/open-report", "reportPath"],
    ["/open-link-report", "linkReportPath"],
    ["/open-image-report", "imageReportPath"],
    ["/open-audit-report", "auditReportPath"],
    ["/open-console-report", "consoleReportPath"],
    ["/open-layout-report", "layoutReportPath"],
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
      const payload = { name, formData: stripPasswords(body.formData) };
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
        const safe = String(slug).replace(/[^a-z0-9-]/gi, "");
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

module.exports = { start, handleRequest };
