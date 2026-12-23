'use strict';

/**
 * engines/scan/page-scanner.js — the scan runner.
 *
 * One real-browser visit per page × viewport that feeds every non-visual
 * engine at once: links, images, console / network errors, layout and health.
 * It shares preparePage() with visual capture, so a cookie banner or access
 * gate is cleared identically for every engine.
 *
 * The scan runner only COLLECTS evidence and writes one JSON file per
 * page × viewport into the run folder. Verdicts and reports are built
 * afterwards by `node cli.js links | images | console | layout | health`.
 *
 * Contract (all from runtime-config.json, written by config-generator):
 *   cfg.scan.pages      [{ label, url }]
 *   cfg.scan.viewports  [{ label, width, height, userAgent?, isMobile?, ... }]
 *   cfg.scan.checks     { links, images, console, layout, health }
 *   cfg.output.*        absolute data directories
 * Credentials arrive only as environment variables.
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const log = require('../../utils/logger');
const browserProfile = require('../../utils/browser-profile');
const { BACKSTOP_DATA } = require('../../src/utils/project-paths');
const { preparePage, loadRuntimeConfig } = require('../visual/runtime/prepare-page');
const { attachConsoleCapture, collectConsoleErrors, BLOCKING_TYPES } = require('../console/console-errors');
const linkCollector = require('../link/collector');
const imageCollector = require('../image/collector');

const LAUNCH_ARGS = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-extensions',
  '--disable-sync',
  '--mute-audio',
  '--hide-scrollbars',
  '--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints',
];

// axe-core is evaluated as a string through the DevTools protocol, so a
// site's Content Security Policy cannot block it (a <script> tag could be).
let axeSource = null;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa', 'best-practice'];
async function auditAccessibility(page) {
  if (!axeSource) axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
  const loaded = await page.evaluate(() => !!window.axe).catch(() => false);
  if (!loaded) await page.evaluate(axeSource);
  const report = await page.evaluate((tags) => window.axe.run(document, {
    runOnly: { type: 'tag', values: tags },
    resultTypes: ['violations', 'incomplete'],
  }), AXE_TAGS);
  const node = (n) => {
    const out = {
      target: (n.target || []).map((t) => (Array.isArray(t) ? t.join(' ') : String(t))).join(' ').slice(0, 300),
      html: String(n.html || '').slice(0, 300),
      summary: String(n.failureSummary || '').slice(0, 500),
    };
    // Colour contrast: keep the measured colours so a fix can be suggested.
    const d = [...(n.any || []), ...(n.all || [])].map((c) => c && c.data).find((x) => x && x.fgColor && x.bgColor);
    if (d) out.contrast = { fg: d.fgColor, bg: d.bgColor, ratio: d.contrastRatio, expected: Number(String(d.expectedContrastRatio || '4.5').replace(/:1$/, '')), fontSize: d.fontSize, fontWeight: d.fontWeight };
    return out;
  };
  const rule = (v) => ({
    id: v.id,
    impact: v.impact || 'moderate',
    help: v.help,
    description: v.description,
    helpUrl: v.helpUrl,
    tags: v.tags,
    nodeCount: (v.nodes || []).length,
    nodes: (v.nodes || []).slice(0, 20).map(node),
  });
  // Where the failing elements are, and the keyboard focus order, for the
  // accessibility overlay (page coordinates in CSS pixels).
  const targets = report.violations.flatMap((v) => (v.nodes || []).slice(0, 8).map((n) => ({ rule: v.id, impact: v.impact || 'moderate', help: v.help, target: (n.target || []).map((t) => (Array.isArray(t) ? t[t.length - 1] : String(t))).pop() }))).slice(0, 60);
  const geometry = await page.evaluate((list) => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
    const nodes = [];
    for (const t of list) {
      let el = null;
      try { el = document.querySelector(t.target); } catch (_) { /* unusual selector */ }
      if (el) { const b = box(el); if (b.w > 0 && b.h > 0) nodes.push({ ...t, ...b }); }
    }
    const tabbable = [...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [tabindex], summary, [contenteditable="true"]')]
      .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    const ordered = [...tabbable.filter((el) => el.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex), ...tabbable.filter((el) => el.tabIndex === 0)];
    const focus = ordered.slice(0, 120).map((el, i) => ({ n: i + 1, ...box(el), label: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('title') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 60) }));
    return { nodes, focus, width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight };
  }, targets).catch(() => null);
  return {
    overlay: geometry,
    engine: { name: 'axe-core', version: report.testEngine && report.testEngine.version },
    violations: report.violations.map(rule),
    // "Needs review": axe could not decide automatically (e.g. contrast over images).
    incomplete: report.incomplete.map(rule).map((r) => ({ ...r, nodes: r.nodes.slice(0, 5) })),
  };
}

/** "Alive but guarded" — bot protection, not an outage. */
const GUARDED_STATUS = new Set([401, 403, 429, 999]);

/** Which bot-protection service answered, from its response headers ('' if none recognised). */
function botWall(headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  if (/akamai/i.test(h.server || '') || Object.keys(h).some((k) => k.startsWith('x-akamai') || k === 'akamai-grn')) return 'Akamai';
  if (/cloudflare/i.test(h.server || '') || h['cf-mitigated'] || h['cf-ray']) return 'Cloudflare';
  if (h['x-iinfo'] || /incapsula|imperva/i.test(h['x-cdn'] || '')) return 'Imperva';
  if (h['x-datadome'] || /datadome/i.test(h.server || '')) return 'DataDome';
  if (h['x-px-blocked'] || Object.keys(h).some((k) => k.startsWith('x-px'))) return 'HUMAN (PerimeterX)';
  if (/awselb|cloudfront/i.test(h.server || '') && h['x-amzn-waf-action']) return 'AWS WAF';
  return '';
}

const clamp = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function safeName(label, viewportLabel) {
  const base = String(label || 'page').replace(/[^a-z0-9-]/gi, '_').slice(0, 90);
  const vp = String(viewportLabel || 'viewport').replace(/[^a-z0-9-]/gi, '_').slice(0, 40);
  return `${base}__${vp}`;
}

function writeJson(dir, name, data) {
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(data, null, 2), 'utf8');
}

function readCookies() {
  try {
    const cookies = JSON.parse(fs.readFileSync(path.join(BACKSTOP_DATA, 'cookies.json'), 'utf8'));
    return Array.isArray(cookies) ? cookies : [];
  } catch (_) {
    return [];
  }
}

function credentialsFor(cfg, url) {
  if (cfg.shieldApplyToTest === false) return null;
  const username = process.env.SHIELD_USER;
  if (!username) return null;
  try {
    return { username, password: process.env.SHIELD_PASS || '', origin: new URL(url).origin };
  } catch (_) {
    return null;
  }
}

function classifyNavigationError(message) {
  const text = String(message || '');
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND/i.test(text)) return 'The host name could not be resolved (DNS).';
  if (/ERR_CONNECTION_REFUSED/i.test(text)) return 'The server refused the connection.';
  if (/ERR_CONNECTION_(RESET|CLOSED)|ERR_EMPTY_RESPONSE/i.test(text)) return 'The server closed the connection.';
  if (/ERR_CERT|ERR_SSL|certificate/i.test(text)) return 'The TLS certificate could not be verified.';
  if (/Timeout|timed out/i.test(text)) return 'The page did not respond in time.';
  if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK/i.test(text)) return 'The network is unavailable.';
  return text.split('\n')[0].slice(0, 200);
}

/** Page facts for the health verdict: heading, text volume, timings. */
async function readPageFacts(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.05 && r.width > 0 && r.height > 0;
    };
    const headings = Array.from(document.querySelectorAll('h1, [role="heading"][aria-level="1"]'));
    const shown = headings.filter(visible);
    const anyHeading = Array.from(document.querySelectorAll('h1,h2,h3,[role="heading"]')).filter(visible);
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = Object.fromEntries(performance.getEntriesByType('paint').map((p) => [p.name, Math.round(p.startTime)]));
    const text = (document.body && document.body.innerText) || '';
    const bodyRect = document.body ? document.body.getBoundingClientRect() : { height: 0 };
    return {
      title: document.title.trim().slice(0, 200),
      h1Count: headings.length,
      h1Visible: shown.length > 0,
      h1Text: (shown[0] || headings[0] || { innerText: '' }).innerText.replace(/\s+/g, ' ').trim().slice(0, 160),
      anyHeadingVisible: anyHeading.length > 0,
      textLength: text.replace(/\s+/g, ' ').trim().length,
      pageHeight: Math.round(Math.max(document.documentElement.scrollHeight, bodyRect.height)),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 2
        ? document.documentElement.scrollWidth - window.innerWidth : 0,
      lang: document.documentElement.getAttribute('lang') || '',
      timing: nav ? {
        ttfbMs: Math.round(nav.responseStart),
        domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd),
        loadMs: Math.round(nav.loadEventEnd),
        transferKb: Math.round((nav.transferSize || 0) / 1024),
      } : null,
      firstContentfulPaintMs: paints['first-contentful-paint'] || null,
    };
  });
}

/**
 * Grade one page × viewport.
 *   down          not reachable, an HTTP error, or an access-denied document
 *   untested      the site answered but refused the browser, so no content was
 *                 checked (bot wall, login or rate limit) — never a pass
 *   needs-review  loaded but slow, blank, missing its heading, or erroring
 *   healthy       everything above is fine
 */
function gradeHealth(record, slowMs) {
  const reasons = [];
  let verdict = 'healthy';
  const worse = (next) => {
    if (next === 'down' || next === 'untested') verdict = next;
    else if (next === 'needs-review' && verdict === 'healthy') verdict = next;
  };

  if (record.navigationError) {
    worse('down');
    reasons.push(record.navigationError);
    return { verdict, reasons };
  }
  if (record.accessDenied) {
    worse('down');
    reasons.push(record.accessDenied);
  } else if (GUARDED_STATUS.has(record.status) && record.botProtection) {
    worse('untested');
    reasons.push(`HTTP ${record.status} from ${record.botProtection} bot protection: the site refused the automated browser, so this page was not tested. If you own the site, allowlist QualityLens there and add the header under New scan → Access → Site headers.`);
  } else if (GUARDED_STATUS.has(record.status)) {
    worse('untested');
    reasons.push(`HTTP ${record.status}: the page is alive but guarded (login, bot protection or rate limit), so its content was not tested.`);
  } else if (record.status >= 400) {
    worse('down');
    reasons.push(`HTTP ${record.status}`);
  }
  if (verdict === 'down') return { verdict, reasons };

  const facts = record.facts || {};
  if (record.loadMs != null && record.loadMs > slowMs) {
    worse('needs-review');
    reasons.push(`Slow: ready after ${(record.loadMs / 1000).toFixed(1)} s (limit ${(slowMs / 1000).toFixed(1)} s).`);
  }
  if (!facts.h1Visible) {
    worse('needs-review');
    reasons.push(facts.h1Count ? 'The main heading (h1) is present but not visible.' : 'No main heading (h1) on the page.');
  }
  if (facts.textLength != null && facts.textLength < 80) {
    worse('needs-review');
    reasons.push(`Almost no visible text (${facts.textLength} characters) — the page may be blank.`);
  }
  if (facts.horizontalOverflow > 0) {
    worse('needs-review');
    reasons.push(`Content is ${facts.horizontalOverflow}px wider than the screen (horizontal scroll).`);
  }
  if (record.redirectedTo) {
    reasons.push(`Redirected to ${record.redirectedTo}`);
  }
  if (record.blockingErrors > 0) {
    worse('needs-review');
    reasons.push(`${record.blockingErrors} script or request error(s) during load.`);
  }
  return { verdict, reasons };
}

async function scanTarget(browser, target, viewport, cfg, shared) {
  const { checks, out, slowMs, navTimeoutMs } = shared;
  const name = safeName(target.label, viewport.label);
  const startedAt = Date.now();
  // Checks that could not run on this page: the report must not call them clean.
  const failedChecks = {};
  const health = {
    pageUrl: target.url,
    pageLabel: target.label,
    viewport: viewport.label,
    viewportSize: `${viewport.width}×${viewport.height}`,
    status: null,
    loadMs: null,
    scannedAt: new Date().toISOString(),
  };

  const contextOptions = {
    ...browserProfile.contextOptions({ strictTls: cfg.strictTls === true }),
    viewport: { width: viewport.width, height: viewport.height },
  };
  if (viewport.userAgent) contextOptions.userAgent = viewport.userAgent;
  if (viewport.deviceScaleFactor) contextOptions.deviceScaleFactor = viewport.deviceScaleFactor;
  if (viewport.isMobile) contextOptions.isMobile = true;
  if (viewport.hasTouch) contextOptions.hasTouch = true;
  const credentials = credentialsFor(cfg, target.url);
  if (credentials) contextOptions.httpCredentials = credentials;

  const context = await browser.newContext(contextOptions);
  await browserProfile.prepareContext(context, { userAgent: contextOptions.userAgent });
  const guard = setTimeout(() => context.close().catch(() => {}), shared.targetTimeoutMs);
  let page;
  try {
    const cookies = readCookies();
    if (cookies.length) await context.addCookies(cookies).catch(() => {});
    page = await context.newPage();
    page.setDefaultTimeout(navTimeoutMs);

    // Listeners first: load-time errors fire during the initial document load.
    attachConsoleCapture(page, { pageUrl: target.url });

    if (cfg.networkProfile && cfg.networkProfile !== 'none') {
      const { applyNetworkThrottling } = require('../../src/network-profiles');
      await applyNetworkThrottling(page, cfg.networkProfile).catch(() => {});
    }

    let response = null;
    try {
      response = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: navTimeoutMs });
    } catch (firstError) {
      // One retry: cold connections and CDN hiccups are common and transient.
      try {
        await page.waitForTimeout(1200);
        response = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: navTimeoutMs });
      } catch (secondError) {
        health.navigationError = classifyNavigationError(secondError.message || firstError.message);
      }
    }

    if (!health.navigationError) {
      health.status = response ? response.status() : null;
      if (response && GUARDED_STATUS.has(health.status)) health.botProtection = botWall(await response.allHeaders().catch(() => ({})));
      const finalUrl = page.url();
      if (finalUrl.split('#')[0].replace(/\/$/, '') !== target.url.split('#')[0].replace(/\/$/, '')) health.redirectedTo = finalUrl;
      await page.waitForLoadState('load', { timeout: 12000 }).catch(() => {});
      health.loadMs = Date.now() - startedAt;

      try {
        await require('backstopjs/core/qualitylens/page-access')(page, health.status);
      } catch (e) {
        if (!(health.status >= 400)) health.accessDenied = 'The site answered with an access-denied page (WAF or missing credentials).';
      }
    }

    const usable = !health.navigationError && !health.accessDenied && !(health.status >= 400);
    let prepared = null;
    let thumb = null;
    if (usable) {
      prepared = await preparePage(page, target, viewport, cfg, shared.state, { expandDisclosures: false });
      health.gate = prepared.gate ? { name: prepared.gate.name, ran: !!prepared.gate.ran, ok: prepared.gate.ok !== false } : null;
      health.settled = !!(prepared.stability && prepared.stability.domSettled && prepared.stability.pixelStable);
    }
    // A thumbnail of what the page looked like for every engine — the live
    // matrix, findings and health report all show it.
    if (!health.navigationError && out.thumbsDir) {
      try {
        await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
        fs.mkdirSync(out.thumbsDir, { recursive: true });
        await page.screenshot({ path: path.join(out.thumbsDir, `${name}.jpg`), type: 'jpeg', quality: 60, animations: 'disabled', timeout: 8000 });
        thumb = `scan-thumbs/${name}.jpg`;
      } catch (_) { /* a missing thumbnail never fails a check */ }
    }

    // ── Links ────────────────────────────────────────────────────────────
    if (usable && checks.links) {
      try {
        const data = await linkCollector.collectLinks(page);
        const origin = new URL(page.url()).origin;
        const fresh = [];
        for (const link of data.links) {
          let sameOrigin = false;
          try { sameOrigin = new URL(link.href).origin === origin; } catch (_) { /* ignore */ }
          if (sameOrigin && !shared.claimedLinks.has(link.href)) {
            shared.claimedLinks.add(link.href);
            fresh.push(link.href);
          }
        }
        const verified = fresh.length ? await linkCollector.verifyInternalLinks(page, fresh).catch(() => null) : null;
        for (const link of data.links) {
          const r = verified && verified[link.href];
          if (!r) continue;
          link.verifiedInBrowser = true;
          if (typeof r.status === 'number') {
            link.browserStatus = r.status;
            link.browserFinalUrl = r.finalUrl || link.href;
          } else {
            link.browserError = r.error || 'fetch-failed';
          }
          if (r.title) link.browserTitle = r.title;
        }
        writeJson(out.linkDataDir, name, {
          requestedUrl: target.url, pageUrl: data.pageUrl, pageLabel: target.label, viewport: viewport.label, links: data.links,
        });
        health.linkCount = data.links.length;
      } catch (e) {
        log.warn(`Link collection failed for ${target.label} (${viewport.label}): ${e.message}`);
      }
    }

    // ── Images ───────────────────────────────────────────────────────────
    if (usable && checks.images) {
      try {
        const data = await imageCollector.collectImages(page);
        const origin = new URL(page.url()).origin;
        const fresh = [];
        for (const img of data.images) {
          if (img.isDataURI) continue;
          let sameOrigin = false;
          try { sameOrigin = new URL(img.href).origin === origin; } catch (_) { /* ignore */ }
          if (sameOrigin && !shared.claimedImages.has(img.href)) {
            shared.claimedImages.add(img.href);
            fresh.push(img.href);
          }
        }
        const verified = fresh.length ? await imageCollector.verifyInternalImages(page, fresh).catch(() => null) : null;
        writeJson(out.imageDataDir, name, {
          requestedUrl: target.url, pageUrl: data.pageUrl, pageLabel: target.label, viewport: viewport.label,
          images: data.images, evidence: verified || {},
        });
        health.imageCount = data.images.length;
      } catch (e) {
        log.warn(`Image collection failed for ${target.label} (${viewport.label}): ${e.message}`);
      }
    }

    // ── Layout ───────────────────────────────────────────────────────────
    if (usable && checks.layout) {
      try {
        const { inspectPageLayout } = require('../layout/layout-inspector');
        if (out.layoutDataDir) fs.mkdirSync(out.layoutDataDir, { recursive: true });
        const data = await inspectPageLayout(page, target.label, viewport.deviceName || viewport.label, out.layoutDataDir, {
          embedScreenshots: cfg.embedScreenshots !== false,
          screenshotQuality: cfg.screenshotQuality || 70,
          layoutElementCap: cfg.layoutElementCap || 150,
          layoutAllowlist: cfg.layoutAllowlist || null,
        });
        writeJson(out.layoutDataDir, name, data);
        health.layoutIssues = (data.summary && data.summary.totalIssues) || 0;
      } catch (e) {
        failedChecks.layout = String(e.message).split('\n')[0].slice(0, 200);
        log.warn(`Layout inspection failed for ${target.label} (${viewport.label}): ${e.message}`);
      }
    }

    // ── Accessibility (axe-core, WCAG 2.2 A/AA) ─────────────────────────
    if (usable && checks.a11y) {
      try {
        const data = await auditAccessibility(page);
        // A full-page picture for the overlay, only when there is something to show.
        if (data.violations.length && data.overlay) {
          try {
            const shots = path.join(path.dirname(out.a11yDataDir), 'a11y-shots');
            fs.mkdirSync(shots, { recursive: true });
            await page.screenshot({ path: path.join(shots, `${name}.jpg`), type: 'jpeg', quality: 55, fullPage: true, animations: 'disabled', timeout: 15000 });
            data.overlay.shot = `a11y-shots/${name}.jpg`;
          } catch (_) { /* overlay without a picture */ }
        }
        writeJson(out.a11yDataDir, name, {
          requestedUrl: target.url, pageUrl: page.url(), pageLabel: target.label, viewport: viewport.label, ...data,
        });
        health.a11yViolations = data.violations.length;
      } catch (e) {
        failedChecks.a11y = String(e.message).split('\n')[0].slice(0, 200);
        log.warn(`Accessibility scan failed for ${target.label} (${viewport.label}): ${e.message}`);
      }
    }

    // ── Console / network errors (read last so late errors are included) ──
    const errors = collectConsoleErrors(page);
    health.blockingErrors = errors.filter((e) => BLOCKING_TYPES.has(e.type)).length;
    if (checks.console) {
      writeJson(out.consoleDataDir, name, {
        pageUrl: target.url,
        pageLabel: target.label,
        viewport: viewport.label,
        errors,
      });
    }

    // ── Health ───────────────────────────────────────────────────────────
    if (checks.health) {
      if (usable) health.facts = await readPageFacts(page).catch(() => null);
      if (thumb) health.screenshot = thumb;
      const graded = gradeHealth(health, slowMs);
      health.verdict = graded.verdict;
      health.reasons = graded.reasons;
      writeJson(out.healthDataDir, name, health);
    }

    const graded = health.verdict ? { verdict: health.verdict } : gradeHealth({ ...health, facts: health.facts || { h1Visible: true, textLength: 999 } }, slowMs);
    return {
      label: target.label,
      url: target.url,
      viewport: viewport.label,
      ok: usable,
      verdict: graded.verdict,
      thumb,
      counts: {
        links: health.linkCount || 0,
        images: health.imageCount || 0,
        errors: errors.length,
        blocking: health.blockingErrors || 0,
        layout: health.layoutIssues || 0,
        a11y: health.a11yViolations || 0,
      },
      ...(Object.keys(failedChecks).length ? { failedChecks } : {}),
      status: health.status,
      error: health.navigationError || health.accessDenied || (health.status >= 400 ? `HTTP ${health.status}` : ''),
      ms: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(guard);
    await context.close().catch(() => {});
  }
}

/**
 * Run the scan. Returns { total, scanned, failed, results }.
 * @param {object} options { cfg?, onProgress?, isCancelled? }
 */
async function runScan(options = {}) {
  const cfg = options.cfg || loadRuntimeConfig();
  const scan = cfg.scan || {};
  const pages = Array.isArray(scan.pages) ? scan.pages.filter((p) => p && p.url) : [];
  const viewports = Array.isArray(scan.viewports) && scan.viewports.length
    ? scan.viewports
    : [{ label: 'desktop', width: 1440, height: 1015 }];
  const checks = { links: false, images: false, console: false, layout: false, health: false, a11y: false, ...(scan.checks || {}) };
  if (!pages.length) throw new Error('The scan has no pages. Add at least one URL.');
  if (!Object.values(checks).some(Boolean)) throw new Error('The scan has no checks selected.');

  const out = cfg.output || {};
  const required = { links: 'linkDataDir', images: 'imageDataDir', console: 'consoleDataDir', layout: 'layoutDataDir', health: 'healthDataDir', a11y: 'a11yDataDir' };
  for (const [check, key] of Object.entries(required)) {
    if (!checks[check]) continue;
    if (!out[key]) throw new Error(`Output folder for the ${check} check is not configured (${key}).`);
    // Stale files from an earlier attempt would be reported as this run's.
    fs.rmSync(out[key], { recursive: true, force: true });
    fs.mkdirSync(out[key], { recursive: true });
  }

  const targets = [];
  for (const page of pages) for (const viewport of viewports) targets.push({ page, viewport });

  const concurrency = clamp(process.env.QA_SCAN_CONCURRENCY || scan.concurrency, 1, 8, 3);
  const shared = {
    checks,
    out,
    state: { clearedGateHosts: new Set() },
    claimedLinks: new Set(),
    claimedImages: new Set(),
    slowMs: clamp(scan.slowMs, 1000, 60000, 5000),
    navTimeoutMs: clamp(process.env.VQA_NAV_TIMEOUT_MS || scan.navTimeoutMs, 10000, 60000, 30000),
    targetTimeoutMs: clamp(scan.targetTimeoutMs, 30000, 300000, 120000),
  };

  const launchOptions = browserProfile.launchOptions({ args: [...LAUNCH_ARGS, ...(cfg.disableWebSecurity === true ? ['--disable-web-security'] : [])] });
  const executablePath = process.env.CHROME_PATH || scan.executablePath;
  if (executablePath && fs.existsSync(executablePath)) launchOptions.executablePath = executablePath;

  const onProgress = options.onProgress || (() => {});
  const isCancelled = options.isCancelled || (() => false);
  const results = [];
  let browser = null;
  let done = 0;

  const launch = async () => {
    try {
      return await chromium.launch(launchOptions);
    } catch (e) {
      if (!launchOptions.executablePath) throw e;
      // A stale system Chrome path must not stop the run: use the bundled browser.
      const fallback = { ...launchOptions };
      delete fallback.executablePath;
      return chromium.launch(fallback);
    }
  };

  try {
    browser = await launch();

    // The first target of each host runs alone so its gate is cleared before
    // the remaining pages of that host start in parallel.
    const warmUp = [];
    const parallel = [];
    const seenHosts = new Set();
    for (const target of targets) {
      let host = '';
      try { host = new URL(target.page.url).hostname; } catch (_) { /* ignore */ }
      if (seenHosts.has(host)) parallel.push(target);
      else { seenHosts.add(host); warmUp.push(target); }
    }

    const drain = async (queue) => {
      while (queue.length && !isCancelled()) {
        const current = queue.shift();
        if (options.onTargetStart) options.onTargetStart({ label: current.page.label, viewport: current.viewport.label });
        let result;
        try {
          if (!browser.isConnected()) browser = await launch();
          result = await scanTarget(browser, current.page, current.viewport, cfg, shared);
        } catch (e) {
          result = { label: current.page.label, url: current.page.url, viewport: current.viewport.label, ok: false, verdict: 'down', error: (e && e.message ? e.message : String(e)).split('\n')[0].slice(0, 200) };
          if (checks.health && out.healthDataDir) {
            writeJson(out.healthDataDir, safeName(current.page.label, current.viewport.label), {
              pageUrl: current.page.url, pageLabel: current.page.label, viewport: current.viewport.label,
              viewportSize: `${current.viewport.width}×${current.viewport.height}`, status: null, loadMs: null,
              verdict: 'down', reasons: [`The scan could not complete: ${result.error}`], scannedAt: new Date().toISOString(),
            });
          }
        }
        results.push(result);
        done += 1;
        onProgress({ current: done, total: targets.length, result });
      }
    };

    await drain(warmUp);
    await Promise.all(new Array(Math.min(concurrency, parallel.length || 1)).fill(0).map(() => drain(parallel)));
  } finally {
    if (browser) await browser.close().catch(() => {});
  }

  const failed = results.filter((r) => !r.ok).length;
  return { total: targets.length, scanned: results.length, failed, results, checks };
}

module.exports = { runScan, gradeHealth, safeName, classifyNavigationError, GUARDED_STATUS, auditAccessibility, botWall, launchArgs: LAUNCH_ARGS };
