'use strict';

try {
  require('../../stealth-patch.js');
} catch (_) {}

/**
 * lighthouse-runner.js — Runs Google Lighthouse per URL via Playwright.
 *
 * Playwright launches Chromium on a CDP debug port, injects cookies and
 * dismisses popups, then Lighthouse connects to the same Chrome via that
 * port for the actual audit. Single browser per URL, single engine.
 */

const path          = require('path');
const fs            = require('fs');
const { URL }       = require('url');
const net           = require('net');
const { chromium }  = require('playwright');
const log           = require('../../utils/logger');
const browserProfile = require('../../utils/browser-profile');
const assertPageAccess = require('backstopjs/core/qualitylens/page-access');

function resolveChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return undefined;
}

function basicAuthHeader(auth) {
  if (!auth || !auth.username) return {};
  const encoded = Buffer.from(`${auth.username}:${auth.password}`).toString('base64');
  return { Authorization: `Basic ${encoded}` };
}

function findFreePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => resolve(9222));
    server.listen(0, '127.0.0.1', () => {
      const p = server.address().port;
      server.close(() => resolve(p));
    });
  });
}

async function dismissPopups(page, dismiss, url) {
  let handlers;
  try { handlers = require('../visual/stabilizer/core-handlers'); } catch (_) { return; }
  if (dismiss && dismiss.entryGates) {
    const gate = matchAuditGate(dismiss.entryGates, url);
    if (gate && Array.isArray(gate.steps) && gate.steps.length) {
      try { await handlers.runEntrySteps(page, gate.steps); } catch (_) {}
      return;
    }
  }
  if (dismiss && dismiss.cookieConsent) {
    try { await handlers.handleCookieConsentCustom(page, dismiss.cookieConsentSelectors || []); } catch (_) {}
  }
  if (dismiss && dismiss.gateConfirm) {
    try { await handlers.handleGateConfirm(page, dismiss.gateConfirmSelectors || '', dismiss.gateConfirmText); } catch (_) {}
  }
}

function matchAuditGate(gates, url) {
  if (!Array.isArray(gates) || !gates.length) return null;
  let host = '';
  try { host = new URL(url).hostname.replace(/^www\./i, '').toLowerCase(); } catch (_) { return null; }
  return gates.find(g =>
    Array.isArray(g.hosts) && g.hosts.some(h => {
      const hh = String(h || '').toLowerCase();
      return hh && (host === hh || host.includes(hh) || hh.includes(host));
    })
  ) || null;
}

// ── Run single Lighthouse audit via CDP port ────────────────────────────────────

async function runOne(lighthouseFn, url, opts, reportGenerator) {
  const { port, categories: useCats, authHeader, formFactor, dismiss } = opts;

  const settings = {
    logLevel: 'error',
    onlyCategories: useCats || ['performance', 'accessibility', 'best-practices', 'seo'],
    formFactor: (formFactor === 'mobile') ? 'mobile' : 'desktop',
    // Desktop auditing must retain the capture engine's compatibility profile.
    ...(formFactor !== 'mobile' ? {emulatedUserAgent: browserProfile.USER_AGENT} : {}),
    screenEmulation: formFactor === 'mobile'
      ? { mobile: true, width: 390, height: 844, deviceScaleFactor: 2 }
      : { mobile: false, width: 1440, height: 1015, deviceScaleFactor: 1 },
    throttling: formFactor === 'mobile'
      ? { rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4 }
      : { rttMs: 40, throughputKbps: 10240, cpuSlowdownMultiplier: 1 },
    extraHeaders: authHeader,
    disableStorageReset: !!dismiss,
    maxWaitForFcp: 15000,
    maxWaitForLoad: 30000,
    throttlingMethod: 'simulate',
    headless: 'new',
  };

  const lhFlags = { port };

  const lhConfig = {
    extends: 'lighthouse:default',
    settings,
  };

  const runnerResult = await lighthouseFn(url, lhFlags, lhConfig);
  if (!runnerResult) throw new Error('Lighthouse returned null result');

  const lhr = runnerResult.lhr;
  if (lhr.runtimeError) throw new Error('Lighthouse could not audit the target: ' + (lhr.runtimeError.message || lhr.runtimeError.code));
  const mainDocument = lhr.audits?.['network-requests']?.details?.items?.find(item => item.resourceType === 'Document');
  if (mainDocument?.statusCode >= 400) throw new Error('Website access/capture failed (HTTP ' + mainDocument.statusCode + '); Lighthouse results discarded.');
  // Lighthouse v11: HTML report from ReportGenerator, not runnerResult.report
  const htmlReport = reportGenerator
    ? reportGenerator.generateReport(lhr, 'html')
    : '';

  const scores = {};
  const categories = lhr.categories || {};
  for (const [id, cat] of Object.entries(categories)) {
    scores[id] = Math.round((cat.score || 0) * 100);
  }

  const failingIssues = {};
  for (const [catId, cat] of Object.entries(categories)) {
    failingIssues[catId] = collectCategoryIssues(lhr, catId);
  }

  return { url, scores, failingIssues, htmlReport };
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
    });
  }

  issues.sort((a, b) => (a.score - b.score) || (b.weight - a.weight));
  return issues;
}

// ── Main ────────────────────────────────────────────────────────────────────────

async function runLighthouseAudits(urls, options = {}) {
  const chromePath = resolveChromePath();

  let lighthouse, reportGenerator;
  try {
    const LH = await import('lighthouse');
    lighthouse = LH.default;
    const rg = await import('lighthouse/report/generator/report-generator.js');
    reportGenerator = rg.ReportGenerator;
  } catch (err) {
    throw new Error('Lighthouse not installed. Run: npm install lighthouse');
  }

  const useCats = options.categories || ['performance', 'accessibility', 'best-practices', 'seo'];
  const formFactor = options.formFactor || 'desktop';
  const auth = options.auth || {};
  const authHeader = basicAuthHeader(auth);
  const dismiss = options.dismiss || null;

  const results = [];
  const onProgress = options.onProgress || (() => {});

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    onProgress(i + 1, urls.length, url, 'start');
    let pwBrowser = null;

    try {
      const debugPort = await findFreePort();

      const launchOpts = browserProfile.launchOptions({
        headless: true,
        args: [
          '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
          '--disable-extensions', '--no-first-run', '--disable-background-networking',
          '--mute-audio', '--headless=new',
          `--remote-debugging-port=${debugPort}`,
          '--disable-blink-features=AutomationControlled',
          `--user-agent=${browserProfile.USER_AGENT}`,
        ],
      });
      if (chromePath) launchOpts.executablePath = chromePath;

      pwBrowser = await chromium.launch(launchOpts);

      // Validate the target before Lighthouse can score a denial document.
      // This context is closed before the audit; Lighthouse retains its own
      // cache-reset policy and measurement navigation.
      const preflight = await pwBrowser.newContext({
        ...browserProfile.contextOptions(),
        ...(auth.username ? {httpCredentials:{username:auth.username,password:auth.password || '',origin:new URL(url).origin}} : {}),
      });
      try {
        const accessPage = await preflight.newPage();
        const response = await accessPage.goto(url, {waitUntil:'domcontentloaded',timeout:30000});
        await assertPageAccess(accessPage,response?.status());
      } finally { await preflight.close(); }

      if (dismiss) {
        try {
          const context = await pwBrowser.newContext(browserProfile.contextOptions());
          await context.addInitScript(() => {
            Object.defineProperty(navigator, 'webdriver', { get: () => false });
          });
          const page = await context.newPage();
          try {
            const projRoot = path.resolve(__dirname, '../../');
            const cookiePath = path.join(projRoot, 'backstop_data', 'cookies.json');
            const altCookiePath = path.join(process.cwd(), 'backstop_data', 'cookies.json');
            const finalCookiePath = fs.existsSync(cookiePath) ? cookiePath : (fs.existsSync(altCookiePath) ? altCookiePath : null);
            if (finalCookiePath) {
              const cookies = JSON.parse(fs.readFileSync(finalCookiePath, 'utf8'));
              if (Array.isArray(cookies) && cookies.length) {
                const pwCookies = cookies.map(c => ({
                  name: c.name, value: c.value, domain: c.domain,
                  path: c.path || '/', httpOnly: c.httpOnly || false,
                  secure: c.secure !== false, sameSite: c.sameSite || 'Lax',
                }));
                await page.context().addCookies(pwCookies);
                log.info(`[Lighthouse] Pre-injected ${pwCookies.length} session cookie(s) for authenticated audit of ${url}`);
              }
            }
          } catch (err) { log.warn(`[Lighthouse] Cookie injection notice: ${err.message}`); }
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
          await dismissPopups(page, dismiss, url);
          await page.close();
        } catch (_) {}
      }

      // Lighthouse audit on the same Chrome's CDP port
      const rec = await runOne(lighthouse, url, {
        port: debugPort,
        categories: useCats,
        authHeader,
        formFactor,
        dismiss,
      }, reportGenerator);

      if (options.reportDir && rec.htmlReport) {
        const safeName = urlSlug(url);
        const fileName = `${String(i + 1).padStart(3, '0')}-${safeName}.html`;
        try { fs.writeFileSync(path.join(options.reportDir, fileName), rec.htmlReport, 'utf8'); rec.reportFile = fileName; }
        catch (_) {}
      }
      delete rec.htmlReport;

      results.push(rec);
      onProgress(i + 1, urls.length, url, 'done', rec);

    } catch (err) {
      const rec = { url, error: (err && err.message) || 'lighthouse-failed' };
      results.push(rec);
      onProgress(i + 1, urls.length, url, 'error', rec);
    } finally {
      if (pwBrowser) { try { await pwBrowser.close(); } catch (_) {} }
    }
  }

  return results;
}

function urlSlug(url) {
  try {
    const u = new URL(url);
    return (u.hostname + u.pathname).replace(/[^a-z0-9-]/gi, '-').toLowerCase().replace(/-+/g, '-').replace(/^-|-$/g, '') || 'page';
  } catch { return 'page'; }
}

module.exports = { runLighthouseAudits, collectCategoryIssues };
