'use strict';

/**
 * runtime-handler.js — BackstopJS onReadyScript.
 *
 * Runs for every page × viewport of a visual capture. It prepares the page for
 * a clean, repeatable screenshot and nothing else: links, images, console
 * errors, layout and health are collected by the scan runner
 * (engines/scan/page-scanner.js), which shares the same preparePage() pipeline.
 */

const log = require('../../../utils/logger');
const { preparePage, loadRuntimeConfig } = require('./prepare-page');
const { recordElementMap } = require('./element-map');

// Gate state persists across the scenarios captured by one BackstopJS process.
const state = { clearedGateHosts: new Set() };

module.exports = async (page, scenario, viewport, isReference) => {
  // Read fresh for every scenario so one process never serves a stale config.
  const cfg = loadRuntimeConfig();
  const url = (isReference && scenario.referenceUrl) || scenario.url || '';
  log.debug(`[handler] ${scenario.label} (${isReference ? 'reference' : 'test'})`);

  try {
    const current = page.url();
    if (url && !current.includes(new URL(url).hostname)) {
      log.warn(`Redirect detected: expected ${url}, actual ${current}`);
    }
  } catch (_) { /* diagnostic only */ }

  const evidence = await preparePage(page, { label: scenario.label, url }, viewport, cfg, state);
  scenario._qualityLensPrepare = {
    gate: evidence.gate,
    stability: evidence.stability,
    lateRescue: !!evidence.lateRescue,
    elapsedMs: evidence.elapsedMs,
  };
  // What is where on the page, for root cause, sitewide grouping and masks.
  await recordElementMap(page, scenario, viewport, isReference);
  log.debug(`[handler complete] ${scenario.label} in ${evidence.elapsedMs}ms`);
};
