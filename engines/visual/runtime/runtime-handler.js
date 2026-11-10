'use strict';

/**
 * runtime-handler.js — Stabilization orchestrator (V2)
 *
 * Runs as BackstopJS onReadyScript for every page × viewport.
 * Executes an ordered pipeline of stabilization steps, each wrapped
 * in safeRun so no single failure blocks the capture.
 *
 * Pipeline order:
 *   1.  freezeAnimations          — Always
 *   2.  ENTRY GATE                — Host-scoped composable gate (if configured)
 *   3.  hideStickyCss             — CSS injection (display:none) for sticky elements
 *   4.  legacy cookie consent           — If no gate matched
 *   5.  legacy access gate popup          — If no gate matched
 *   6.  waitForFonts              — Always
 *   7.  expandFAQ | pauseCarousels — Per page label
 *   8.  triggerLazyLoads          — Always
 *   9.  re-hideStickyCss          — Re-apply after lazy content
 *   10. freezeUnstableZones       — Always
 *   11. waitForViewport           — Always
 *   12. waitForStability          — Always
 *   13. lateGateRescue            — Final safety net
 *   14. collectLinks              — Desktop only, if links enabled
 */

const path = require('path');
const fs   = require('fs');
const { PROJECT_ROOT } = require('../../../src/utils/project-paths');
const log = require('../../../utils/logger');

// Override logger to also write to a debug file
const handlerLogFile = path.join(PROJECT_ROOT, 'backstop_data', 'logs', 'ready-handler-debug.log');
function writeHandlerLog(msg) {
  try {
    const dir = path.dirname(handlerLogFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(handlerLogFile, `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
  } catch (_) {}
}

const originalDebug = log.debug;
const originalWarn = log.warn;
const originalError = log.error;
const originalInfo = log.info;
const originalSuccess = log.success;

log.debug = (msg, ...a) => {
  writeHandlerLog(`DEBUG: ${msg} ${a.join(' ')}`);
  originalDebug(msg, ...a);
};
log.warn = (msg, ...a) => {
  writeHandlerLog(`WARN: ${msg} ${a.join(' ')}`);
  originalWarn(msg, ...a);
};
log.error = (msg, ...a) => {
  writeHandlerLog(`ERROR: ${msg} ${a.join(' ')}`);
  originalError(msg, ...a);
};
log.info = (msg, ...a) => {
  writeHandlerLog(`INFO: ${msg} ${a.join(' ')}`);
  originalInfo(msg, ...a);
};
log.success = (msg, ...a) => {
  writeHandlerLog(`SUCCESS: ${msg} ${a.join(' ')}`);
  originalSuccess(msg, ...a);
};

// Stabilizer modules (from engines/visual/stabilizer/)
const {
  freezeAnimations,
  handleCookieConsent,
  handleCookieConsentCustom,
  handleGateConfirm,
  matchEntryGate,
  probeGatePresent,
  acquireGateLock,
  releaseGateLock,
  runEntrySteps,
  sleep,
} = require('../stabilizer/core-handlers');

const waitForFonts        = require('../stabilizer/font-readiness');
const triggerLazyLoads    = require('../stabilizer/lazy-load-detector');
const pauseCarousels      = require('../stabilizer/carousel-stabilizer');
const freezeUnstableZones = require('../stabilizer/unstable-zones');
const waitForViewport     = require('../stabilizer/viewport-settle');
const waitForStability    = require('../stabilizer/visual-stability');

// ── Load runtime config ────────────────────────────────────────────────────────
// IMPORTANT: Use readFileSync, NOT require() (Node caches require for process lifetime).
let cfg = {};
const runtimeConfigPath = path.join(PROJECT_ROOT, 'runtime-config.json');
try {
  cfg = JSON.parse(fs.readFileSync(runtimeConfigPath, 'utf8'));
} catch (_) { cfg = {}; }

// ── Gate state (persisted across scenarios in one Backstop process) ─────────────
const clearedGateHosts = new Set();

// ── Debug helper ────────────────────────────────────────────────────────────────
const isDebug = () => process.env.VQA_DEBUG === 'true' || process.env.DEBUG === 'true';

// ── safeRun wrapper ─────────────────────────────────────────────────────────────
async function safeRun(name, fn) {
  const start = Date.now();
  try {
    await fn();
  } catch (e) {
    log.warn(`Stabilizer "${name}" error: ${e.message} — continuing.`);
  }
  const ms = Date.now() - start;
  if (isDebug() && ms > 400) log.debug(`⏱ ${name}: ${ms}ms`);
  return ms;
}

// ── CSS injection for sticky elements ───────────────────────────────────────────
async function hideStickyElements(page, selectors) {
  if (!selectors || !selectors.length) return;
  const css = selectors
    .map(s => `${s} { display: none !important; visibility: hidden !important; height: 0 !important; min-height: 0 !important; max-height: 0 !important; overflow: hidden !important; pointer-events: none !important; }`)
    .join('\n');
  await page.addStyleTag({ content: css });
}

// ── FAQ accordion expansion ─────────────────────────────────────────────────────
async function expandFAQAccordions(page) {
  const count = await page.evaluate(() =>
    document.querySelectorAll('a[aria-expanded="false"][href^="#"]').length
  );
  if (count === 0) return;

  const clicked = await page.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const triggers = Array.from(document.querySelectorAll('a[aria-expanded="false"][href^="#"]'));
    let n = 0;
    for (const t of triggers) {
      try {
        t.scrollIntoView({ block: 'center', behavior: 'instant' });
        await wait(100);
        t.click();
        await wait(300);
        n++;
      } catch { /* continue */ }
    }
    return n;
  });

  log.debug(`FAQ: expanded ${clicked}/${count} accordions.`);
  await sleep(1000);
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(400);
}

// ── Link collector integration ──────────────────────────────────────────────────
async function collectLinks(page, scenario, viewport) {
  if (cfg.checkLinks === false) return;

  try {
    const outDir = cfg.output && cfg.output.linkDataDir;
    if (!outDir) return;

    const safeName = scenario.label.replace(/[^a-z0-9-]/gi, '_').slice(0, 100);
    const targetJsonPath = path.join(outDir, `${safeName}.json`);

    // Only collect once per scenario to avoid duplicate validation work
    if (fs.existsSync(targetJsonPath)) {
      log.debug(`Links: Already collected for ${scenario.label}, skipping.`);
      return;
    }

    const collector = require('../../../engines/link/collector');
    const data = await collector.collectLinks(page);
    if (data && data.links && data.links.length) {
      // Verify same-origin links from inside the browser (authenticated context)
      const hrefs = data.links.map((l) => l.href);
      const internalResults = await collector.verifyInternalLinks(page, hrefs).catch(() => null);

      if (internalResults) {
        for (const link of data.links) {
          const r = internalResults[link.href];
          if (r) {
            link.verifiedInBrowser = true;
            if (typeof r.status === 'number') {
              link.browserStatus = r.status;
              link.browserFinalUrl = r.finalUrl || link.href;
            } else {
              link.browserError = r.error || 'fetch-failed';
            }
            if (r.title) link.browserTitle = r.title;
          }
        }
      }

      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(targetJsonPath, JSON.stringify(data, null, 2), 'utf8');
      log.debug(`Links: ${data.links.length} collected from ${scenario.label}`);
    }
  } catch (e) {
    log.warn(`Link collection failed: ${e.message}`);
  }
}

// ── Image collection ────────────────────────────────────────────────────────────
async function collectImages(page, scenario, viewport) {
  if (cfg.checkImages === false && cfg.checkImages !== true) return;

  try {
    const outDir = cfg.output && cfg.output.imageDataDir;
    if (!outDir) return;

    const safeName = scenario.label.replace(/[^a-z0-9-]/gi, '_').slice(0, 100);
    const targetJsonPath = path.join(outDir, `${safeName}.json`);

    if (fs.existsSync(targetJsonPath)) {
      log.debug(`Images: Already collected for ${scenario.label}, skipping.`);
      return;
    }

    const collector = require('../../../engines/image/collector');
    const data = await collector.collectImages(page);
    if (data && data.images && data.images.length) {
      const hrefs = data.images.map((i) => i.href);
      const internalResults = await collector.verifyInternalImages(page, hrefs).catch(() => null);

      if (internalResults) {
        for (const img of data.images) {
          const r = internalResults[img.href];
          if (r) {
            img.verifiedInBrowser = true;
            if (typeof r.status === 'number') {
              img.httpStatus = r.status;
              img.httpFinalUrl = r.finalUrl || img.href;
              img.contentType = r.contentType || '';
              if (r.status < 200 || r.status >= 400) img.httpBroken = true;
            } else {
              img.httpError = r.error || 'fetch-failed';
              img.httpBroken = true;
            }
          }
          if (!img.isSVG && !img.isDataURI && img.naturalWidth === 0 && img.naturalHeight === 0) {
            img.dimBroken = true;
          }
          if (img.httpBroken || img.dimBroken || img.brokenInDOM) img.broken = true;
        }
      }

      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(targetJsonPath, JSON.stringify(data, null, 2), 'utf8');
      log.debug(`Images: ${data.images.length} collected from ${scenario.label}`);
    }
  } catch (e) {
    log.warn(`Image collection failed: ${e.message}`);
  }
}

// ── Console error collection ────────────────────────────────────────────────────
async function collectConsoleErrors(page, scenario, viewport) {
  if (cfg.checkConsole === false) return;

  try {
    const { collectConsoleErrors: collectConsoleErrorsFromPage } = require('../../console/console-errors');
    const rawErrors = collectConsoleErrorsFromPage(page);
    const outDir = cfg.output && cfg.output.consoleDataDir;
    if (outDir) {
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const vpLabel = viewport && viewport.label ? viewport.label : 'viewport';
      const safeName = `${scenario.label.replace(/[^a-z0-9-]/gi, '_').slice(0, 80)}_${vpLabel}`;
      const data = {
        pageUrl: scenario.url,
        pageLabel: `${scenario.label} (${vpLabel})`,
        errors: rawErrors,
      };
      fs.writeFileSync(path.join(outDir, `${safeName}.json`), JSON.stringify(data, null, 2), 'utf8');
      log.debug(`Console: ${rawErrors.length} error(s) from ${scenario.label} (${vpLabel})`);
    }
  } catch (e) {
    log.warn(`Console error collection failed: ${e.message}`);
  }
}

// ── Layout & Overlap inspection ────────────────────────────────────────────────
async function collectLayoutInspection(page, scenario, viewport) {
  if (cfg.checkLayout === false) return;

  try {
    const { inspectPageLayout } = require('../../layout/layout-inspector');
    const deviceName = scenario._deviceName || (viewport && viewport.label) || 'Device';
    const outDir = cfg.output && cfg.output.layoutDataDir;
    if (outDir && !fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

    const inspectOpts = {
      embedScreenshots:  cfg.embedScreenshots  !== false,
      screenshotQuality: cfg.screenshotQuality || 70,
      layoutElementCap:  cfg.layoutElementCap  || 150,
      layoutAllowlist:   cfg.layoutAllowlist   || null,
    };

    const data = await inspectPageLayout(page, scenario.label, deviceName, outDir, inspectOpts);

    if (outDir) {
      const vpLabel  = viewport && viewport.label ? viewport.label : 'viewport';
      const safeName = `${scenario.label.replace(/[^a-z0-9-]/gi, '_').slice(0, 80)}_${vpLabel}`;
      fs.writeFileSync(path.join(outDir, `${safeName}.json`), JSON.stringify(data, null, 2), 'utf8');
    }

    const count    = data.summary.totalIssues;
    const critical = data.summary.critical || 0;
    log.debug(`Layout: ${count} issue(s) [${critical} critical] on ${scenario.label} (${deviceName})`);
  } catch (e) {
    log.warn(`Layout inspection failed: ${e.message}`);
  }
}

// If the gate DOM injects late (5-8s after load), this catches it.
async function lateGateRescue(page, gate) {
  if (gate && Array.isArray(gate.steps) && gate.steps.length) {
    const signalSelectors = gate.signalSelectors || [];
    if (signalSelectors.length) {
      const probe = await probeGatePresent(page, signalSelectors, 3000);
      if (probe.present && probe.visible > 0) {
        log.debug('Late gate detected — rescuing host gate...');
        await runEntrySteps(page, gate.steps);
        await waitForStability(page);
      }
    }
  }

  // Generic Late Access Gate Popup & Cookie Banner Rescue
  try {
    const { handleGateConfirm, handleCookieConsentCustom } = require('../stabilizer/core-handlers');
    const gateSel = cfg.customSelectors && cfg.customSelectors.gateConfirmRaw;
    const res = await handleGateConfirm(page, gateSel ? [gateSel] : [], 'yes', { timeoutMs: 3500 });
    if (res.clicked) {
      log.info(`[Rescue] Late access gate popup rescued and dismissed (${res.text || res.via})`);
      await waitForStability(page);
    }
    const otSel = cfg.customSelectors && cfg.customSelectors.cookieConsentRaw;
    if (otSel) await handleCookieConsentCustom(page, [otSel]);
  } catch (_) {}
}

// ── Main handler ────────────────────────────────────────────────────────────────

module.exports = async (page, scenario, viewport) => {
  log.debug(`[handler] ${scenario.label}`);

  // URL diagnostic
  try {
    const currentUrl = page.url();
    if (scenario.url && !currentUrl.includes(new URL(scenario.url).hostname)) {
      log.warn(`Redirect detected: expected ${scenario.url}, actual ${currentUrl}`);
    }
  } catch (_) { /* ignore */ }

  const isFAQScenario = Array.isArray(cfg.faqScenarioLabels) &&
    cfg.faqScenarioLabels.includes(scenario.label);

  const stickySelectors = cfg.stickyHideSelectors || [];

  // ═══════════════════════════════════════════════════════════════════════════════
  // Pipeline
  // ═══════════════════════════════════════════════════════════════════════════════

  // 1. Always: freeze CSS animations + AOS + videos
  await safeRun('freezeAnimations', () => freezeAnimations(page));

  // 1b. Network Throttling (if profile specified)
  if (cfg.networkProfile && cfg.networkProfile !== 'none') {
    await safeRun('applyNetworkThrottling', async () => {
      const { applyNetworkThrottling } = require('../../../src/network-profiles');
      await applyNetworkThrottling(page, cfg.networkProfile);
    });
  }

  // 2. Entry gate (composable, host-scoped)
  //    Runs BEFORE sticky-hide so cookie buttons are visible for click.
  let currentGate = null;
  const entryGates = cfg.entryGates || [];
  const scenarioUrl = scenario.url || '';
  const currentHost = (() => { try { return new URL(scenarioUrl).hostname.replace(/^www\./i, '').toLowerCase(); } catch (_) { return ''; } })();

  if (entryGates.length && currentHost) {
    currentGate = matchEntryGate(entryGates, scenarioUrl);
    if (currentGate && Array.isArray(currentGate.steps) && currentGate.steps.length) {
      log.debug(`Gate matched: ${currentGate.name || currentGate.key} · steps=${currentGate.steps.length} · selectors=${JSON.stringify(currentGate.steps.map(s => s.selectors))} · components=${JSON.stringify(currentGate.components)}`);
      const isAlreadyCleared = clearedGateHosts.has(currentHost);

      if (isAlreadyCleared) {
        // Probe-skip: cheap check whether gate is still present
        const signalSelectors = currentGate.signalSelectors || [];
        if (signalSelectors.length) {
          const probe = await probeGatePresent(page, signalSelectors, cfg.gateProbeMs || 5000);
          if (!probe.present) {
            log.debug(`Gate skipped (absent) for ${currentHost}`);
          } else {
            await acquireGateLock(currentHost);
            try {
              await runEntrySteps(page, currentGate.steps);
            } finally {
              releaseGateLock(currentHost);
            }
            clearedGateHosts.add(currentHost);
          }
        }
      } else {
        // First page for this host — always run the gate
        await acquireGateLock(currentHost);
        try {
          const gateResult = await runEntrySteps(page, currentGate.steps);
          log.debug(`Gate result: ok=${gateResult.ok} · ${gateResult.steps.map(s => s.detail).join(' | ')}`);
        } finally {
          releaseGateLock(currentHost);
        }
        clearedGateHosts.add(currentHost);
      }

      // Re-freeze post-gate navigation (access gates redirect to content page)
      const gateHasConfirm_early = currentGate && Array.isArray(currentGate.components) && currentGate.components.includes('gate');
      if (gateHasConfirm_early) {
        await safeRun('freezeAnimations-postGate', () => freezeAnimations(page));
      }
    }
  }

  // 3. Legacy single-site handlers
  if (stickySelectors.length > 0) {
    await safeRun('hideStickyElements', () => hideStickyElements(page, stickySelectors));
  }

  const gateHasCookie = currentGate && Array.isArray(currentGate.components) && currentGate.components.includes('cookie');
  if (cfg.cookieConsent && !gateHasCookie) {
    const hasCustom = Array.isArray(cfg.cookieConsentSelectors) && cfg.cookieConsentSelectors.length > 0;
    if (hasCustom) {
      await safeRun('handleCookieConsentCustom', () => handleCookieConsentCustom(page, cfg.cookieConsentSelectors));
    } else {
      await safeRun('handleCookieConsent', () => handleCookieConsent(page));
    }
  }

  const gateHasConfirm = currentGate && Array.isArray(currentGate.components) && currentGate.components.includes('gate');
  if (cfg.gateConfirm && !gateHasConfirm) {
    await safeRun('handleGateConfirm', () => handleGateConfirm(page, cfg.gateConfirmSelector || '', cfg.gateConfirmText || 'yes'));
    await safeRun('freezeAnimations-postGate', () => freezeAnimations(page));
  }

  // 4. Wait for fonts
  await safeRun('waitForFonts', () => waitForFonts(page));

  // 5. FAQ expansion OR carousel pause (mutually exclusive per page)
  if (cfg.faq && isFAQScenario) {
    await safeRun('expandFAQAccordions', () => expandFAQAccordions(page));
  } else {
    await safeRun('pauseCarousels', () => pauseCarousels(page));
  }

  // 6. Trigger lazy loads (after page interactions)
  await safeRun('triggerLazyLoads', () => triggerLazyLoads(page));
  // Some carousels initialize only after their section intersects the viewport.
  if (!(cfg.faq && isFAQScenario)) await safeRun('pauseCarousels-postScroll', () => pauseCarousels(page));

  // 7. Re-apply sticky hide after lazy loads (some sticky bars appear on scroll events)
  if (stickySelectors.length > 0) {
    await safeRun('hideStickyElements-reapply', () => hideStickyElements(page, stickySelectors));
  }

  // 8. Freeze unstable zones
  await safeRun('freezeUnstableZones', () => freezeUnstableZones(page, scenario.label));

  // 9. Confirm viewport settled
  await safeRun('waitForViewport', () => waitForViewport(page, viewport.width));

  // 10. Visual stability polling
  await safeRun('waitForStability', () => waitForStability(page));

  // 10b. Collect images (while page is fully rendered)
  await safeRun('collectImages', () => collectImages(page, scenario, viewport));

  // 11. Late gate rescue (final safety net)
  if (currentGate) {
    await safeRun('lateGateRescue', () => lateGateRescue(page, currentGate));
    const gateHasConfirm_late = Array.isArray(currentGate.components) && currentGate.components.includes('gate');
    if (gateHasConfirm_late) {
      await safeRun('freezeAnimations-postLateGate', () => freezeAnimations(page));
    }
  } else if (cfg.gateConfirm) {
    await safeRun('lateGateRescue', () => handleGateConfirm(page, cfg.gateConfirmSelector || '', cfg.gateConfirmText || 'yes'));
    await safeRun('freezeAnimations-postLateGate', () => freezeAnimations(page));
  }

  // 12. Collect links
  await safeRun('collectLinks', () => collectLinks(page, scenario, viewport));

  // 12. Collect console errors (last step before capture)
  await safeRun('collectConsoleErrors', () => collectConsoleErrors(page, scenario, viewport));

  // 13. Inspect DOM layout & overlaps
  await safeRun('collectLayoutInspection', () => collectLayoutInspection(page, scenario, viewport));

  log.debug(`[handler complete] ${scenario.label}`);
};
