'use strict';

/**
 * unstable-zones.js — Freeze page zones known to churn (live tickers, banners, etc.).
 * Reads config from runtime-config.json via the scenario label.
 * Does NOT hide elements — only pauses/freezes them.
 */

const fs = require('fs');
const path = require('path');
const { PROJECT_ROOT } = require('../../../src/utils/project-paths');
const log = require('../../../utils/logger');

async function freezeUnstableZones(page, scenarioLabel) {
  // Read runtime-config for unstable zones
  let zones = [];
  try {
    const cfgPath = path.join(PROJECT_ROOT, 'runtime-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    // unstableZones is keyed by scenario label substring
    if (cfg.unstableZones) {
      for (const [key, selectors] of Object.entries(cfg.unstableZones)) {
        if (scenarioLabel.includes(key) && Array.isArray(selectors)) {
          zones.push(...selectors);
        }
      }
    }
  } catch (_) { /* no config */ }

  if (!zones.length) return;

  await page.evaluate((selList) => {
    for (const sel of selList) {
      try {
        const els = document.querySelectorAll(sel);
        els.forEach(el => {
          // Pause videos inside the zone
          el.querySelectorAll('video, audio').forEach(v => { try { v.pause(); } catch (_) {} });
          // Freeze animations
          el.style.animationPlayState = 'paused';
        });
      } catch (_) { /* ignore bad selector */ }
    }
  }, zones);

  log.debug(`Unstable zones: ${zones.length} selector(s) frozen`);
}

module.exports = freezeUnstableZones;
