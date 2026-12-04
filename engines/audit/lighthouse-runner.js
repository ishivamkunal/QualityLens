'use strict';

/**
 * lighthouse-runner.js — Google Lighthouse per URL, measured on real content.
 *
 * One fresh Chrome per attempt, launched with its own temporary profile and a
 * DevTools port. Playwright drives that profile's DEFAULT context to check
 * access and clear cookie banners / access gates with the same preparePage()
 * pipeline as visual capture; Lighthouse then connects to the same port and
 * measures in that same profile, so it scores the page behind the gate and
 * not the gate itself.
 *
 * Reliability:
 *   - per-URL wall-clock cap (QA_AUDIT_TIMEOUT_MS, default 120 s)
 *   - retries for failed attempts (QA_AUDIT_RETRIES, default 2)
 *   - median of N successful runs (QA_AUDIT_RUNS, default 1)
 *   - every failure is classified so the report can say WHY
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const { URL } = require('url');
const { chromium } = require('playwright');
const log = require('../../utils/logger');
const browserProfile = require('../../utils/browser-profile');
const assertPageAccess = require('backstopjs/core/qualitylens/page-access');

const AUDIT_STATUS = {
  SUCCESS: 'success',
  INFRASTRUCTURE: 'infrastructure',          // Chrome failed to launch / crashed / no result
  AUTHENTICATION: 'authentication',          // 401/403 — credentials wrong or missing
  GATE_FAILURE: 'gate-failure',              // cookie / access gate could not be cleared
  LIGHTHOUSE_RUNTIME: 'lighthouse-runtime',  // Lighthouse's own runtimeError
  PROTOCOL_TIMEOUT: 'protocol-timeout',      // DevTools protocol reply timed out
  PAGE_TIMEOUT: 'page-timeout',              // our per-URL wall-clock cap tripped
  AUDIT_FAILURE: 'audit-failure',            // HTTP error page or unclassified failure
};

const STATUS_LABEL = {
  [AUDIT_STATUS.SUCCESS]: 'Audited',
  [AUDIT_STATUS.INFRASTRUCTURE]: 'Browser could not start',
  [AUDIT_STATUS.AUTHENTICATION]: 'Access denied',
  [AUDIT_STATUS.GATE_FAILURE]: 'Gate not cleared',
  [AUDIT_STATUS.LIGHTHOUSE_RUNTIME]: 'Lighthouse error',
  [AUDIT_STATUS.PROTOCOL_TIMEOUT]: 'Browser stopped responding',
  [AUDIT_STATUS.PAGE_TIMEOUT]: 'Timed out',
  [AUDIT_STATUS.AUDIT_FAILURE]: 'Audit failed',
};

/** Statuses worth another attempt; a wrong password is not. */
const RETRYABLE = new Set([
  AUDIT_STATUS.INFRASTRUCTURE,
  AUDIT_STATUS.PROTOCOL_TIMEOUT,
  AUDIT_STATUS.PAGE_TIMEOUT,
  AUDIT_STATUS.LIGHTHOUSE_RUNTIME,
]);

const envInt = (name, fallback, min, max) => {
  const n = parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function classifyError(err) {
  const message = String((err && err.message) || err || '');
  if (err && err.auditStatus) return err.auditStatus;
  if (err && err.code === 'PAGE_ACCESS_DENIED') return /HTTP 40[13]|denied|forbidden/i.test(message) ? AUDIT_STATUS.AUTHENTICATION : AUDIT_STATUS.AUDIT_FAILURE;
  if (/PROTOCOL_TIMEOUT|Protocol error|Target closed|Session closed|WebSocket/i.test(message)) return AUDIT_STATUS.PROTOCOL_TIMEOUT;
  if (/Failed to launch|browserType\.launch|ECONNREFUSED|spawn .* ENOENT|Executable doesn't exist|EPERM|EBUSY/i.test(message)) return AUDIT_STATUS.INFRASTRUCTURE;
  if (/Lighthouse could not audit|runtimeError|NO_FCP|NO_LCP|PAGE_HUNG|FAILED_DOCUMENT_REQUEST|ERRORED_DOCUMENT_REQUEST/i.test(message)) return AUDIT_STATUS.LIGHTHOUSE_RUNTIME;
  if (/HTTP 40[13]\b/i.test(message)) return AUDIT_STATUS.AUTHENTICATION;
  return AUDIT_STATUS.AUDIT_FAILURE;
}

function findFreePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => resolve(9222));
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function basicAuthHeader(auth) {
  if (!auth || !auth.username) return null;
  return 'Basic ' + Buffer.from(`${auth.username}:${auth.password || ''}`).toString('base64');
}

/** Lighthouse embeds its whole settings object in the LHR we persist. */
function stripLhrCredentials(lhr) {
  if (!lhr || !lhr.configSettings || !lhr.configSettings.extraHeaders) return lhr;
  return { ...lhr, configSettings: { ...lhr.configSettings, extraHeaders: null } };
}

function readSessionCookies() {
  const { BACKSTOP_DATA } = require('../../src/utils/project-paths');
  for (const root of [BACKSTOP_DATA, path.join(process.cwd(), 'backstop_data')]) {
    try {
      const cookies = JSON.parse(fs.readFileSync(path.join(root, 'cookies.json'), 'utf8'));
      if (Array.isArray(cookies) && cookies.length) return cookies;
    } catch (_) { /* try the next location */ }
  }
  return [];
}

function collectCategoryIssues(lhr, categoryId) {
  const cat = lhr.categories && lhr.categories[categoryId];
  if (!cat || !Array.isArray(cat.auditRefs)) return [];

  const issues = [];
  for (const ref of cat.auditRefs) {
    const audit = lhr.audits[ref.id];
    if (!audit) continue;
    const mode = audit.scoreDisplayMode;
    if (mode === 'manual' || mode === 'notApplicable' || mode === 'informative') continue;
    if (audit.score === null) continue;
    if (audit.score >= 0.9) continue;

    issues.push({
      id: audit.id,
      title: audit.title,
      description: audit.description,
      score: audit.score,
      displayValue: audit.displayValue || '',
      scoreDisplayMode: mode,
      weight: ref.weight || 0,
      // How many elements fail — makes "color-contrast" actionable.
      items: audit.details && Array.isArray(audit.details.items) ? audit.details.items.length : 0,
    });
  }

  issues.sort((a, b) => (a.score - b.score) || (b.weight - a.weight));
  return issues;
}

const METRIC_AUDITS = {
  firstContentfulPaintMs: 'first-contentful-paint',
  largestContentfulPaintMs: 'largest-contentful-paint',
  totalBlockingTimeMs: 'total-blocking-time',
  speedIndexMs: 'speed-index',
  cumulativeLayoutShift: 'cumulative-layout-shift',
};

function collectMetrics(lhr) {
  const metrics = {};
  for (const [key, auditId] of Object.entries(METRIC_AUDITS)) {
    const audit = lhr.audits && lhr.audits[auditId];
    if (!audit || typeof audit.numericValue !== 'number') continue;
    metrics[key] = key === 'cumulativeLayoutShift' ? Math.round(audit.numericValue * 1000) / 1000 : Math.round(audit.numericValue);
  }
  return metrics;
}

function lighthouseSettings({ categories, formFactor, extraHeaders, keepStorage }) {
  const mobile = formFactor === 'mobile';
  return {
    logLevel: 'error',
    onlyCategories: categories,
    formFactor: mobile ? 'mobile' : 'desktop',
    // Desktop auditing keeps the capture engine's compatibility profile.
    ...(mobile ? {} : { emulatedUserAgent: browserProfile.USER_AGENT }),
    screenEmulation: mobile
      ? { mobile: true, width: 390, height: 844, deviceScaleFactor: 2, disabled: false }
      : { mobile: false, width: 1440, height: 1015, deviceScaleFactor: 1, disabled: false },
    throttling: mobile
      ? { rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4 }
      : { rttMs: 40, throughputKbps: 10240, cpuSlowdownMultiplier: 1 },
    throttlingMethod: 'simulate',
    ...(extraHeaders ? { extraHeaders } : {}),
    // Keep the cookies / storage that clearing the gate just set.
    disableStorageReset: !!keepStorage,
    maxWaitForFcp: 15000,
    maxWaitForLoad: 30000,
  };
}

/**
 * One attempt: launch, prepare, measure, close. Throws a classified error.
 */
async function auditOnce(lighthouse, url, options) {
  const { categories, formFactor, auth, dismissConfig, chromePath } = options;
  const port = await findFreePort();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qualitylens-audit-'));
  const origin = new URL(url).origin;
  let context = null;

  const launchOptions = browserProfile.launchOptions({
    args: [
      '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      '--disable-extensions', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--mute-audio',
      `--remote-debugging-port=${port}`,
      `--user-agent=${browserProfile.USER_AGENT}`,
    ],
  });
  if (chromePath && fs.existsSync(chromePath)) launchOptions.executablePath = chromePath;

  try {
    // A persistent context IS the profile's default context — the one a
    // DevTools client on this port (Lighthouse) will also use.
    try {
      context = await chromium.launchPersistentContext(profileDir, {
        ...launchOptions,
        ...browserProfile.contextOptions({ strictTls: options.strictTls }),
        viewport: formFactor === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 1015 },
        ...(auth && auth.username ? { httpCredentials: { username: auth.username, password: auth.password || '', origin } } : {}),
      });
    } catch (e) {
      e.auditStatus = AUDIT_STATUS.INFRASTRUCTURE;
      throw e;
    }

    // Identity for the pre-flight page and site-only headers for every page in
    // this profile, including the tab Lighthouse opens (Playwright attaches
    // to it). Lighthouse's own emulatedUserAgent covers the measured load.
    await browserProfile.prepareContext(context);

    const cookies = readSessionCookies();
    if (cookies.length) await context.addCookies(cookies).catch(() => {});

    // Pre-flight: never let Lighthouse score a denial or error document.
    const page = context.pages()[0] || await context.newPage();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await assertPageAccess(page, response ? response.status() : undefined);

    let gateEvidence = null;
    if (dismissConfig) {
      const { preparePage } = require('../visual/runtime/prepare-page');
      const prepared = await preparePage(page, { label: url, url }, { width: 1440, height: 1015 }, dismissConfig, options.state);
      gateEvidence = prepared.gate;
      if (gateEvidence && gateEvidence.ran && gateEvidence.ok === false) {
        const failed = (gateEvidence.steps || []).filter((s) => !s.ok).map((s) => s.detail).join('; ');
        const error = new Error(`The access gate could not be cleared (${failed || 'a required step failed'}).`);
        error.auditStatus = AUDIT_STATUS.GATE_FAILURE;
        throw error;
      }
    }
    // The pre-flight visit filled the HTTP cache. Keeping it would make every
    // page look instant, so drop the cache but keep the cookies and storage
    // that hold the cleared gate.
    try {
      const session = await context.newCDPSession(page);
      await session.send('Network.clearBrowserCache');
      await session.detach().catch(() => {});
    } catch (_) { /* measurement still runs; scores may be optimistic */ }
    // Leave a neutral tab; Lighthouse opens its own target in this profile.
    await page.goto('about:blank').catch(() => {});

    // Credentials are scoped to the audited origin by the browser profile's
    // httpCredentials. 'all-origins' (legacy) also sends the header to every
    // server the page loads from — third-party CDNs included — so it is opt-in.
    const authorization = options.authMode === 'all-origins' ? basicAuthHeader(auth) : null;
    const runnerResult = await lighthouse(url, { port, logLevel: 'error' }, {
      extends: 'lighthouse:default',
      settings: lighthouseSettings({
        categories,
        formFactor,
        extraHeaders: authorization ? { Authorization: authorization } : null,
        keepStorage: !!dismissConfig || cookies.length > 0,
      }),
    });
    if (!runnerResult || !runnerResult.lhr) {
      const error = new Error('Lighthouse returned no result.');
      error.auditStatus = AUDIT_STATUS.INFRASTRUCTURE;
      throw error;
    }

    const rawLhr = runnerResult.lhr;
    if (rawLhr.runtimeError) {
      const error = new Error('Lighthouse could not audit the target: ' + (rawLhr.runtimeError.message || rawLhr.runtimeError.code));
      error.auditStatus = AUDIT_STATUS.LIGHTHOUSE_RUNTIME;
      throw error;
    }
    // Lighthouse copies every setting into the LHR, which we persist in
    // audit-results.json and embed in the HTML report. The legacy
    // all-origins mode puts an Authorization header in there: never write it.
    const lhr = stripLhrCredentials(rawLhr);
    const documents = (lhr.audits && lhr.audits['network-requests'] && lhr.audits['network-requests'].details && lhr.audits['network-requests'].details.items) || [];
    const mainDocument = documents.find((item) => item.resourceType === 'Document');
    if (mainDocument && mainDocument.statusCode >= 400) {
      const error = new Error(`The page answered HTTP ${mainDocument.statusCode}; Lighthouse results discarded.`);
      error.auditStatus = [401, 403].includes(mainDocument.statusCode) ? AUDIT_STATUS.AUTHENTICATION : AUDIT_STATUS.AUDIT_FAILURE;
      throw error;
    }

    const scores = {};
    const failingIssues = {};
    for (const [id, cat] of Object.entries(lhr.categories || {})) {
      scores[id] = cat.score == null ? null : Math.round(cat.score * 100);
      failingIssues[id] = collectCategoryIssues(lhr, id);
    }
    return {
      url,
      finalUrl: lhr.finalDisplayedUrl || lhr.finalUrl || url,
      scores,
      metrics: collectMetrics(lhr),
      failingIssues,
      gate: gateEvidence ? { name: gateEvidence.name, ran: !!gateEvidence.ran, ok: gateEvidence.ok !== false } : null,
      lhr,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 3 }); } catch (_) { /* temp profile */ }
  }
}

/** Up to 8 frames of the load (small JPEG data URLs Lighthouse already made). */
function filmstrip(lhr) {
  const items = (lhr && lhr.audits && lhr.audits['screenshot-thumbnails'] && lhr.audits['screenshot-thumbnails'].details && lhr.audits['screenshot-thumbnails'].details.items) || [];
  const step = Math.max(1, Math.ceil(items.length / 8));
  return items.filter((_, i) => i % step === 0).slice(0, 8).map((f) => ({ timing: Math.round(f.timing || 0), data: String(f.data || '').slice(0, 60000) }));
}

/** The 25 requests that finished last, enough to draw a waterfall. */
function waterfall(lhr) {
  const items = (lhr && lhr.audits && lhr.audits['network-requests'] && lhr.audits['network-requests'].details && lhr.audits['network-requests'].details.items) || [];
  return items
    .filter((r) => typeof r.networkRequestTime === 'number' || typeof r.startTime === 'number')
    .map((r) => ({
      url: String(r.url || '').slice(0, 240),
      type: r.resourceType || '',
      start: Math.round(r.networkRequestTime ?? r.startTime ?? 0),
      end: Math.round(r.networkEndTime ?? r.endTime ?? 0),
      kb: Math.round((r.transferSize || 0) / 1024),
      status: r.statusCode || 0,
    }))
    .sort((a, b) => b.end - a.end)
    .slice(0, 25)
    .sort((a, b) => a.start - b.start);
}

/** Run fn with a wall-clock cap; a hung DevTools session cannot stall the batch. */
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`The audit exceeded its ${Math.round(ms / 1000)} s limit.`);
      error.auditStatus = AUDIT_STATUS.PAGE_TIMEOUT;
      reject(error);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** The whole record of the median-performance run (or the middle run). */
function medianRecord(records) {
  if (records.length === 1) return records[0];
  const key = (r) => (r.scores.performance != null ? r.scores.performance : Object.values(r.scores).reduce((a, b) => a + (b || 0), 0));
  const sorted = records.slice().sort((a, b) => key(a) - key(b));
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

function urlSlug(url) {
  try {
    const u = new URL(url);
    return (u.hostname + u.pathname).replace(/[^a-z0-9-]/gi, '-').toLowerCase().replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 120) || 'page';
  } catch (_) {
    return 'page';
  }
}

/**
 * @param {string[]} urls
 * @param {object} options
 *   categories, formFactor, auth{username,password}, reportDir,
 *   dismissConfig   runtime-config contents (gates + selectors), or null
 *   runs / retries / timeoutMs / concurrency  (env-overridable)
 *   onProgress(i, total, url, status, record), isCancelled()
 */
async function runLighthouseAudits(urls, options = {}) {
  let lighthouse;
  let reportGenerator;
  try {
    lighthouse = (await import('lighthouse')).default;
    reportGenerator = (await import('lighthouse/report/generator/report-generator.js')).ReportGenerator;
  } catch (err) {
    throw new Error('Lighthouse is not installed. Run: npm install');
  }

  const categories = Array.isArray(options.categories) && options.categories.length
    ? options.categories
    : ['performance', 'accessibility', 'best-practices', 'seo'];
  const formFactor = options.formFactor === 'mobile' ? 'mobile' : 'desktop';
  const runs = options.runs || envInt('QA_AUDIT_RUNS', 1, 1, 5);
  const retries = options.retries != null ? options.retries : envInt('QA_AUDIT_RETRIES', 2, 0, 5);
  const timeoutMs = options.timeoutMs || envInt('QA_AUDIT_TIMEOUT_MS', 120000, 30000, 300000);
  // Lighthouse shares global performance marks: parallel in-process runs are
  // experimental and off unless explicitly requested.
  const concurrency = options.concurrency || envInt('QA_AUDIT_CONCURRENCY', 1, 1, 5);
  const onProgress = options.onProgress || (() => {});
  const isCancelled = options.isCancelled || (() => false);
  const state = { clearedGateHosts: new Set() };
  const results = new Array(urls.length);

  const auditUrl = async (url, index) => {
    onProgress(index + 1, urls.length, url, 'start');
    const good = [];
    let lastError = null;
    let attempts = 0;

    while (good.length < runs && attempts < runs + retries && !isCancelled()) {
      attempts += 1;
      try {
        good.push(await withTimeout(auditOnce(lighthouse, url, {
          categories,
          formFactor,
          auth: options.auth || {},
          dismissConfig: options.dismissConfig || null,
          chromePath: options.chromePath || process.env.CHROME_PATH,
          authMode: options.authMode || process.env.QA_AUDIT_AUTH_MODE || 'scoped',
          strictTls: !!options.strictTls,
          state,
        }), timeoutMs));
      } catch (err) {
        lastError = err;
        const status = classifyError(err);
        log.debug(`Audit attempt ${attempts} failed for ${url}: ${status} — ${err.message}`);
        if (!RETRYABLE.has(status)) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }

    let record;
    if (good.length) {
      const picked = medianRecord(good);
      record = {
        url,
        status: AUDIT_STATUS.SUCCESS,
        statusLabel: STATUS_LABEL[AUDIT_STATUS.SUCCESS],
        finalUrl: picked.finalUrl,
        formFactor,
        scores: picked.scores,
        metrics: picked.metrics,
        failingIssues: picked.failingIssues,
        // For the page replay: how the page painted, and its slowest requests.
        filmstrip: filmstrip(picked.lhr),
        waterfall: waterfall(picked.lhr),
        gate: picked.gate,
        runs: good.length,
        attempts,
        ...(good.length > 1 ? { scoreRange: Object.fromEntries(categories.map((c) => [c, [Math.min(...good.map((g) => g.scores[c] || 0)), Math.max(...good.map((g) => g.scores[c] || 0))]])) } : {}),
      };
      if (options.reportDir) {
        const fileName = `${String(index + 1).padStart(3, '0')}-${urlSlug(url)}.html`;
        try {
          fs.mkdirSync(options.reportDir, { recursive: true });
          fs.writeFileSync(path.join(options.reportDir, fileName), reportGenerator.generateReport(picked.lhr, 'html'), 'utf8');
          record.reportFile = fileName;
        } catch (_) { /* the summary report still links the scores */ }
      }
    } else {
      const status = isCancelled() && !lastError ? AUDIT_STATUS.AUDIT_FAILURE : classifyError(lastError);
      record = {
        url,
        status,
        statusLabel: STATUS_LABEL[status],
        formFactor,
        error: ((lastError && lastError.message) || 'The audit was cancelled.').split('\n')[0].slice(0, 400),
        attempts,
      };
    }
    results[index] = record;
    onProgress(index + 1, urls.length, url, record.status === AUDIT_STATUS.SUCCESS ? 'done' : 'error', record);
  };

  let cursor = 0;
  const worker = async () => {
    while (cursor < urls.length && !isCancelled()) {
      const index = cursor;
      cursor += 1;
      await auditUrl(urls[index], index);
    }
  };
  await Promise.all(new Array(Math.min(concurrency, urls.length || 1)).fill(0).map(worker));

  return results.filter(Boolean);
}

/**
 * Append a compact entry (scores + headline metrics per page) to the project's
 * audit history, bounded to the most recent 200 runs. Fail-open.
 */
function appendAuditHistory(historyPath, results, meta = {}) {
  try {
    let history = [];
    try { history = JSON.parse(fs.readFileSync(historyPath, 'utf8')); } catch (_) { history = []; }
    if (!Array.isArray(history)) history = [];
    history.push({
      runId: meta.runId || '',
      at: new Date().toISOString(),
      formFactor: meta.formFactor || 'desktop',
      pages: results.filter((r) => r.status === AUDIT_STATUS.SUCCESS).map((r) => ({ url: r.url, scores: r.scores, metrics: r.metrics })),
    });
    fs.mkdirSync(path.dirname(historyPath), { recursive: true });
    fs.writeFileSync(historyPath, JSON.stringify(history.slice(-200), null, 2), 'utf8');
    return history.slice(-200);
  } catch (_) {
    return [];
  }
}

module.exports = {
  runLighthouseAudits,
  stripLhrCredentials,
  collectCategoryIssues,
  collectMetrics,
  classifyError,
  medianRecord,
  appendAuditHistory,
  AUDIT_STATUS,
  STATUS_LABEL,
};
