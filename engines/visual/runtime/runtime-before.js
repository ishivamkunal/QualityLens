'use strict';

/**
 * runtime-before.js — onBeforeScript for QualityLens
 *
 * Runs BEFORE BackstopJS navigates to the scenario URL.
 * Reads credentials from environment variables ONLY — never from disk.
 * The server sets these env vars when spawning the child process.
 *
 * CREDENTIALS (set by server, read here):
 *   SHIELD_USER / SHIELD_PASS         — shared (test phase)
 *   SHIELD_REF_USER / SHIELD_REF_PASS — reference-only override
 *
 * Config booleans (from runtime-config.json, via readFileSync):
 *   shieldApplyToReference, shieldApplyToTest
 */

const path = require('path');
const fs   = require('fs');
const { PROJECT_ROOT } = require('../../../src/utils/project-paths');
const BACKSTOP_DATA = path.join(PROJECT_ROOT, 'backstop_data');
const browserProfile = require('../../../utils/browser-profile');

module.exports = async (page, scenario, viewport, isReference) => {
  // ── Device & Viewport Overrides ──────────────────────────────────────────
  try {
    const isDeviceScenario = !!(scenario.contextOptions && scenario.contextOptions.viewport);
    const targetViewport = isDeviceScenario
      ? scenario.contextOptions.viewport
      : { width: (viewport && viewport.width) || 1440, height: (viewport && viewport.height) || 1015 };

    await page.setViewportSize(targetViewport);

    const targetUA = (scenario.contextOptions && scenario.contextOptions.userAgent) ||
      browserProfile.USER_AGENT;

    await page.context().setExtraHTTPHeaders({ ...browserProfile.HEADERS, 'User-Agent': targetUA });

    await page.addInitScript((ua) => {
      for (const [name, value] of [['webdriver', false], ['userAgent', ua]]) {
        const descriptor = Object.getOwnPropertyDescriptor(navigator, name);
        if (!descriptor || descriptor.configurable) {
          Object.defineProperty(navigator, name, { get: () => value, configurable: true });
        }
      }
    }, targetUA);

    if (isDeviceScenario) {
      console.log(`[runtime-before] Applied Device Emulation for ${scenario.label}: ${targetViewport.width}x${targetViewport.height} (${targetUA.slice(0, 40)}...)`);
    }
  } catch (e) {
    console.log(`[runtime-before] Failed to apply viewport/stealth overrides: ${e.message}`);
  }

  let cfg = {};
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'runtime-config.json'), 'utf8'));
  } catch (_) { return; }

  // ── Shield / HTTP Basic Auth ─────────────────────────────────────────────
  const applyReference = cfg.shieldApplyToReference !== false;
  const applyTest      = cfg.shieldApplyToTest !== false;

  // Native Playwright credentials are set before context creation by runtime-context.
  // Retain this branch only for older adapters that provide authenticate().
  if (typeof page.authenticate === 'function' && !(isReference && !applyReference) && !(!isReference && !applyTest)) {
    const sharedUser = process.env.SHIELD_USER || '';
    const sharedPass = process.env.SHIELD_PASS || '';
    const refUser    = process.env.SHIELD_REF_USER || '';
    const refPass    = process.env.SHIELD_REF_PASS || '';

    let username = '';
    let password = '';

    if (isReference) {
      if (refUser) { username = refUser; password = refPass; }
      else         { username = sharedUser; password = sharedPass; }
    } else {
      username = sharedUser;
      password = sharedPass;
    }

    if (username) {
      try {
        await page.authenticate({ username, password });
        console.log(`[runtime-before] HTTP Basic Auth set (${isReference ? 'reference' : 'test'}) for: ${scenario.label}`);
      } catch (e) {
        console.log(`[runtime-before] Failed to set auth for ${scenario.label}: ${e.message}`);
      }
    }
  }

  // ── Session cookies (inner login) ──────────────────────────────────────
  // Inject pre-established session cookies so gated content URLs load
  // authenticated without per-page re-login (written by session-login.js).
  try {
    const cookiePath = path.join(BACKSTOP_DATA, 'cookies.json');
    if (fs.existsSync(cookiePath)) {
      const cookies = JSON.parse(fs.readFileSync(cookiePath, 'utf8'));
      if (Array.isArray(cookies) && cookies.length) {
        await page.context().addCookies(cookies);
      }
    }
  } catch (_) { /* cookies file missing or invalid — no session, capture proceeds */ }

  // ── Network profile ────────────────────────────────────────────────────
  // Applied before navigation so the page load itself is shaped.
  if (cfg.networkProfile && cfg.networkProfile !== 'none') {
    try {
      const { applyNetworkThrottling } = require('../../../src/network-profiles');
      await applyNetworkThrottling(page, cfg.networkProfile);
    } catch (e) {
      console.log(`[runtime-before] Network profile not applied: ${e.message}`);
    }
  }
};
