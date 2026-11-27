'use strict';

/**
 * prepare-page.js — the one page-preparation pipeline.
 *
 * Visual capture (runtime-handler.js), the scan runner (links, images, console,
 * layout, health) and the Lighthouse pre-flight all call preparePage(), so a
 * cookie banner or access gate is cleared the same way for every engine and
 * the engines can never drift apart.
 *
 * Order:
 *   1. freezeAnimations
 *   2. entry gate (host-scoped, composable) — before sticky-hide so the
 *      accept button is still clickable
 *   3. hide sticky elements
 *   4. legacy cookie / access-gate handlers (only when no gate covers them)
 *   5. fonts
 *   6. FAQ expansion or carousel pause
 *   7. lazy-load scroll, then pause carousels created by that scroll
 *   8. re-hide sticky elements
 *   9. freeze unstable zones
 *  10. viewport settle
 *  11. visual stability gate
 *  12. late gate rescue
 *
 * Every step is fail-open: an error is logged and the pipeline continues.
 */

const fs = require('fs');
const path = require('path');
const { runtimeConfigPath } = require('../../../src/utils/project-paths');
const log = require('../../../utils/logger');
const { DEFAULTS } = require('../stabilizer/defaults');

const {
  freezeAnimations,
  freezeMedia,
  freezeSvgImages,
  renderSkippedContent,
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

const waitForFonts = require('../stabilizer/font-readiness');
const triggerLazyLoads = require('../stabilizer/lazy-load-detector');
const pauseCarousels = require('../stabilizer/carousel-stabilizer');
const freezeUnstableZones = require('../stabilizer/unstable-zones');
const waitForViewport = require('../stabilizer/viewport-settle');
const waitForStability = require('../stabilizer/visual-stability');

const isDebug = () => process.env.VQA_DEBUG === 'true' || process.env.DEBUG === 'true';

/** Read runtime-config.json fresh. Never require(): Node caches modules. */
function loadRuntimeConfig() {
  try {
    return JSON.parse(fs.readFileSync(runtimeConfigPath(), 'utf8'));
  } catch (_) {
    return {};
  }
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./i, '').toLowerCase(); } catch (_) { return ''; }
}

async function hideStickyElements(page, selectors) {
  if (!selectors || !selectors.length) return;
  const css = selectors
    .map((s) => `${s} { display: none !important; visibility: hidden !important; height: 0 !important; min-height: 0 !important; max-height: 0 !important; overflow: hidden !important; pointer-events: none !important; }`)
    .join('\n');
  await page.addStyleTag({ content: css });
}

async function expandFAQAccordions(page) {
  const clicked = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const triggers = Array.from(document.querySelectorAll(
      'a[aria-expanded="false"][href^="#"], button[aria-expanded="false"][aria-controls], summary',
    )).filter((el) => {
      if (el.tagName === 'SUMMARY') return el.parentElement && !el.parentElement.open;
      // Never expand navigation menus or dialogs — only content disclosures.
      return !el.closest('nav, header, [role="menubar"], [role="dialog"]');
    });
    let n = 0;
    for (const t of triggers.slice(0, 80)) {
      try {
        t.scrollIntoView({ block: 'center', behavior: 'instant' });
        await wait(60);
        t.click();
        await wait(180);
        n += 1;
      } catch (_) { /* continue */ }
    }
    window.scrollTo(0, 0);
    return n;
  });
  if (clicked) {
    log.debug(`FAQ: expanded ${clicked} disclosure(s).`);
    await sleep(600);
  }
}

/**
 * Run the entry gate for this page's host. The first page of a host always
 * runs the steps; later pages probe the gate's signal selectors and skip
 * cheaply when the gate is gone (the session cookie now carries it).
 */
async function runGate(page, gate, host, state, cfg) {
  const out = { matched: true, name: gate.name || gate.key || host, ran: false, skipped: false, ok: true, steps: [] };
  const cleared = state.clearedGateHosts;
  const signals = gate.signalSelectors || [];
  const probeMs = Number(cfg.gateProbeMs) || DEFAULTS.gateProbeMs;

  if (cleared.has(host)) {
    // No signal selector means the gate cannot be recognised cheaply; the
    // steps are all optional clicks, so running them again is safe and short.
    if (signals.length) {
      const probe = await probeGatePresent(page, signals, probeMs);
      if (!probe.present) {
        out.skipped = true;
        log.debug(`Gate skipped (absent) for ${host}`);
        return out;
      }
    }
  }

  await acquireGateLock(host);
  try {
    const result = await runEntrySteps(page, gate.steps);
    out.ran = true;
    out.ok = result.ok;
    out.steps = result.steps;
    log.debug(`Gate ${out.name}: ok=${result.ok} · ${result.steps.map((s) => s.detail).join(' | ')}`);
  } finally {
    releaseGateLock(host);
  }
  cleared.add(host);
  return out;
}

async function lateGateRescue(page, gate, cfg) {
  // 1. A configured host gate that rendered late (5–8 s after load).
  if (gate && Array.isArray(gate.steps) && gate.steps.length && (gate.signalSelectors || []).length) {
    const probe = await probeGatePresent(page, gate.signalSelectors, 1500);
    if (probe.present && probe.visible > 0) {
      log.debug('Late gate detected — running the host gate again.');
      await runEntrySteps(page, gate.steps);
      await waitForStability(page);
      return true;
    }
  }

  // 2. Legacy single-site access gate, only when the profile enables it.
  if (cfg.gateConfirm) {
    const res = await handleGateConfirm(page, cfg.gateConfirmSelector || '', cfg.gateConfirmText || 'yes', { timeoutMs: 1500 });
    if (res.clicked) {
      log.info(`[Rescue] Late access gate dismissed (${res.text || res.via})`);
      await waitForStability(page);
      return true;
    }
  }

  // 3. A cookie banner that appeared after the first pass.
  if (cfg.cookieConsent || (gate && (gate.components || []).includes('cookie'))) {
    const selectors = Array.isArray(cfg.cookieConsentSelectors) ? cfg.cookieConsentSelectors : [];
    const res = await handleCookieConsentCustom(page, selectors, { timeoutMs: 800, graceMs: 300 });
    if (res.clicked) return true;
  }
  return false;
}

/**
 * @param {import('playwright').Page} page
 * @param {{label:string,url:string}} target
 * @param {{label?:string,width:number,height:number}} viewport
 * @param {object} cfg       runtime-config.json contents
 * @param {{clearedGateHosts:Set<string>}} state  shared across pages in one process
 * @param {{expandDisclosures?:boolean}} options
 */
async function preparePage(page, target, viewport, cfg, state, options = {}) {
  cfg = cfg || {};
  state = state || { clearedGateHosts: new Set() };
  if (!state.clearedGateHosts) state.clearedGateHosts = new Set();
  const evidence = { gate: null, stability: null, steps: {}, startedAt: Date.now() };

  const safeRun = async (name, fn) => {
    const start = Date.now();
    let value;
    try {
      value = await fn();
    } catch (e) {
      log.warn(`Stabilizer "${name}" error: ${e.message} — continuing.`);
      evidence.steps[name] = { ok: false, error: e.message };
    }
    const ms = Date.now() - start;
    if (!evidence.steps[name]) evidence.steps[name] = { ok: true, ms };
    else evidence.steps[name].ms = ms;
    if (isDebug() && ms > 400) log.debug(`⏱ ${name}: ${ms}ms`);
    return value;
  };

  const label = target.label || '';
  const url = target.url || '';
  const host = hostOf(url);
  const stickySelectors = cfg.stickyHideSelectors || [];
  const isFAQ = !!cfg.faq && Array.isArray(cfg.faqScenarioLabels) && cfg.faqScenarioLabels.includes(label);

  // 1. Freeze animation, AOS reveal and video.
  await safeRun('freezeAnimations', () => freezeAnimations(page));
  await safeRun('renderSkippedContent', () => renderSkippedContent(page));

  // 2. Host-scoped entry gate.
  const gate = host ? matchEntryGate(cfg.entryGates || [], url) : null;
  const gateActive = gate && Array.isArray(gate.steps) && gate.steps.length;
  const components = gateActive ? (gate.components || []) : [];
  if (gateActive) {
    evidence.gate = await safeRun('entryGate', () => runGate(page, gate, host, state, cfg)) || { matched: true, ok: false };
    // Gates that navigate replace the document, so the freeze must be re-applied.
    if (evidence.gate.ran) await safeRun('freezeAnimations-postGate', () => freezeAnimations(page));
  }

  // 3. Sticky trays and cookie remnants.
  if (stickySelectors.length) await safeRun('hideStickyElements', () => hideStickyElements(page, stickySelectors));

  // 4. Legacy single-site handlers when the gate does not already cover them.
  if (cfg.cookieConsent && !components.includes('cookie')) {
    const selectors = Array.isArray(cfg.cookieConsentSelectors) ? cfg.cookieConsentSelectors : [];
    await safeRun('cookieConsent', () => (selectors.length ? handleCookieConsentCustom(page, selectors) : handleCookieConsent(page)));
  }
  if (cfg.gateConfirm && !components.includes('gate')) {
    const res = await safeRun('accessGate', () => handleGateConfirm(page, cfg.gateConfirmSelector || '', cfg.gateConfirmText || 'yes', {
      // Later pages of a host normally have no gate: probe briefly.
      timeoutMs: state.clearedGateHosts.has('legacy:' + host) ? 1500 : 8000,
    }));
    state.clearedGateHosts.add('legacy:' + host);
    if (res && res.clicked) await safeRun('freezeAnimations-postGate', () => freezeAnimations(page));
  }

  // 5. Fonts.
  await safeRun('waitForFonts', () => waitForFonts(page));

  // 6. Disclosures or carousels.
  if (isFAQ || options.expandDisclosures) await safeRun('expandDisclosures', () => expandFAQAccordions(page));
  else await safeRun('pauseCarousels', () => pauseCarousels(page));

  // 7. Wake lazy content; carousels that initialise on intersection are paused after.
  evidence.lazy = await safeRun('triggerLazyLoads', () => triggerLazyLoads(page));
  if (!isFAQ) await safeRun('pauseCarousels-postScroll', () => pauseCarousels(page));
  // Videos found or started by the scroll: back to their first frame.
  await safeRun('freezeMedia-postScroll', () => freezeMedia(page));
  evidence.svgFrozen = await safeRun('freezeSvgImages', () => freezeSvgImages(page));

  // 8. Lazy content can re-inject trays.
  if (stickySelectors.length) await safeRun('hideStickyElements-reapply', () => hideStickyElements(page, stickySelectors));

  // 9–11. Churn zones, viewport, stability.
  await safeRun('freezeUnstableZones', () => freezeUnstableZones(page, label));
  if (viewport && viewport.width) await safeRun('waitForViewport', () => waitForViewport(page, viewport.width));
  evidence.stability = await safeRun('waitForStability', () => waitForStability(page));

  // 12. Late popups.
  const rescued = await safeRun('lateGateRescue', () => lateGateRescue(page, gateActive ? gate : null, cfg));
  if (rescued) {
    evidence.lateRescue = true;
    await safeRun('freezeAnimations-postLateGate', () => freezeAnimations(page));
    if (stickySelectors.length) await safeRun('hideStickyElements-postLateGate', () => hideStickyElements(page, stickySelectors));
  }

  evidence.elapsedMs = Date.now() - evidence.startedAt;
  return evidence;
}

module.exports = { preparePage, loadRuntimeConfig, hideStickyElements, expandFAQAccordions, hostOf };
