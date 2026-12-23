'use strict';

/**
 * config-generator.js — formData → runtime JSON files (V2)
 *
 * Produces runtime-backstop.json (BackstopJS config) and
 * runtime-config.json (flags for the tool's own scripts).
 *
 * Credentials are NEVER written to disk — only apply-to booleans.
 * The server passes credentials to child processes as env vars.
 */

const fs   = require('fs');
const path = require('path');
const { resolveTemplate, GATE_COMPONENTS, DEFAULT_VIEWPORTS } = require('./templates');
const { DEFAULTS } = require('../engines/visual/stabilizer/defaults');
const { PROJECT_ROOT, PROJECTS_DIR, projectPaths } = require('../src/utils/project-paths');
const { getDeviceDescriptor, isIOSDevice } = require('../src/device-presets');
const browserProfile = require('../utils/browser-profile');

// ── Chrome launch flags ─────────────────────────────────────────────────────────

const ENGINE_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-crash-reporter',
  '--disable-breakpad',
  '--no-first-run',
  '--no-default-browser-check',
  '--no-zygote',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-extensions',
  '--disable-component-update',
  '--disable-sync',
  '--metrics-recording-only',
  '--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints',
  '--mute-audio',
  '--hide-scrollbars',
  `--user-agent=${browserProfile.USER_AGENT}`,
];

// ── Chrome candidate paths ───────────────────────────────────────────────────────
const CHROME_CANDIDATES = (() => {
  const local = process.env.CHROME_PATH || '';
  if (local && fs.existsSync(local)) return [local];
  if (process.platform === 'win32') return [
    local,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  return [local, '/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium'].filter(Boolean);
})();

const firstExistingPath = (candidates) => {
  for (const c of candidates) { if (fs.existsSync(c)) return c; }
  return null;
};

// ── Navigation timeout (env-overridable, clamped 10-60s) ────────────────────────

const NAV_TIMEOUT_MS = (() => {
  const n = parseInt(process.env.VQA_NAV_TIMEOUT_MS || '', 10);
  if (Number.isFinite(n) && n >= 10000) return Math.min(n, 60000);
  return 30000;
})();

// ── Capture concurrency (env-overridable, clamped 1-12) ─────────────────────────

// Resolved per run: the dashboard's setting wins, then the environment, then
// the default. (A module-level constant ignored the dashboard entirely.)
function resolveCaptureLimit(formData) {
  const adv = (formData && formData.advancedSettings) || {};
  for (const candidate of [adv.asyncCaptureLimit, formData && formData.concurrency, process.env.VQA_CAPTURE_CONCURRENCY]) {
    const n = parseInt(candidate, 10);
    if (Number.isFinite(n) && n >= 1) return Math.min(n, 12);
  }
  return DEFAULTS.captureConcurrency;
}

/** A delay of 0 is meaningful (redirecting gates need it), so test for a number. */
function resolveDelay(formData, tpl) {
  const n = parseInt(formData && formData.delay, 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 30000) : tpl.delay;
}

const ASYNC_COMPARE_LIMIT = 50;

// ── Default selectors ───────────────────────────────────────────────────────────

const CONSENT_SELECTORS = [
  'button.save-preference-btn-handler.onetrust-close-btn-handler',
  '#onetrust-accept-btn-handler',
];

const ACCESS_GATE_SELECTORS = ['button.ui-button.ui-corner-all.ui-widget'];

const STICKY_HIDE_SELECTORS = [
  '.ot-floating-button',
  '#onetrust-banner-sdk',
];

// ── Helpers ─────────────────────────────────────────────────────────────────────

function urlToLabel(siteName, url) {
  const siteSlug = siteName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  let pathSlug;
  try {
    const parsed = new URL(url);
    pathSlug = parsed.pathname.replace(/^\/|\/$/g, '').replace(/\//g, '-')
      .replace(/[^a-z0-9-]/gi, '-').replace(/-+/g, '-').toLowerCase() || 'home';
  } catch { pathSlug = 'page'; }
  return `${siteSlug}-${pathSlug}`;
}

function mapToTestUrl(liveUrl, testBase) {
  try {
    const live = new URL(liveUrl);
    const base = new URL(testBase);
    live.protocol = base.protocol;
    live.hostname = base.hostname;
    live.port     = base.port;
    return live.toString();
  } catch { return liveUrl; }
}

function isFAQUrl(url) {
  return /\/(faq|frequently.asked|faqs|questions)/i.test(url);
}

/**
 * A URL's userinfo is a credential, not part of the address. Strip it before
 * anything is written to a config, plan, setup or report. The dedicated access
 * fields in the form remain the only supported way to supply passwords.
 */
function stripUrlCredentials(value) {
  if (typeof value !== 'string') return value;
  try {
    const parsed = new URL(value);
    if (!parsed.username && !parsed.password) return value;
    parsed.username = '';
    parsed.password = '';
    return parsed.href;
  } catch (_) {
    return value;
  }
}

/** Same, for a newline-separated list of URLs. */
function stripUrlCredentialsFromText(text) {
  if (typeof text !== 'string') return text;
  return text.split('\n').map((line) => {
    const trimmed = line.trim();
    if (!/^https?:\/\//i.test(trimmed)) return line;
    const clean = stripUrlCredentials(trimmed);
    return clean === trimmed ? line : clean;
  }).join('\n');
}

/** Sanitize every URL-bearing field of an incoming form payload. */
function sanitizeFormDataUrls(formData) {
  if (!formData || typeof formData !== 'object') return formData;
  const clean = JSON.parse(JSON.stringify(formData));
  for (const key of ['urlsRaw', 'testUrlsRaw']) {
    if (typeof clean[key] === 'string') clean[key] = stripUrlCredentialsFromText(clean[key]);
  }
  for (const key of ['testBaseUrl', 'url']) {
    if (typeof clean[key] === 'string') clean[key] = stripUrlCredentials(clean[key]);
  }
  if (Array.isArray(clean.auditUrls)) clean.auditUrls = clean.auditUrls.map(stripUrlCredentials);
  if (Array.isArray(clean.siteGroups)) {
    for (const group of clean.siteGroups) {
      if (group && typeof group.compareOrigin === 'string') group.compareOrigin = stripUrlCredentials(group.compareOrigin);
    }
  }
  return clean;
}

function parseUrls(rawText) {
  return stripUrlCredentialsFromText(rawText || '').split('\n').map(u => u.trim()).filter(u => u.length > 0 && /^https?:\/\//i.test(u));
}

function parseSelectors(raw) {
  return (raw || '').split('\n').map(s => s.trim()).filter(s => s.length > 0 && !s.startsWith('//'));
}

function parseCustomViewports(raw) {
  return (raw || '').split('\n').map(l => l.trim()).filter(l => /^\d+x\d+$/i.test(l))
    .map(l => { const [w, h] = l.toLowerCase().split('x').map(Number); return { label: `${w}x${h}`, width: w, height: h }; });
}

/**
 * Browser security for checks. Same-origin protection stays on unless a
 * site explicitly needs it off (an old cross-origin iframe gate, for example).
 * TLS errors are tolerated by default for staging certificates; strictTls
 * makes an invalid certificate fail the page instead.
 */
/**
 * The browser program a run starts. A request may choose Edge, and where Edge
 * is installed, but never name any other program: this path is executed. On a
 * server it cannot be chosen at all.
 */
function browserExecutable(formData, env = process.env) {
  if (env.QL_SERVER === '1') return null; // Playwright's own pinned Chromium
  if (formData && formData.browser === 'edge') {
    const fallback = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
    const asked = String(formData.edgePath || '');
    return /(^|[\\/])(msedge(\.exe)?|microsoft-edge(-stable)?|Microsoft Edge)$/i.test(asked) ? asked : fallback;
  }
  return firstExistingPath(CHROME_CANDIDATES);
}

function securitySettings(formData) {
  const adv = (formData && formData.advancedSettings) || {};
  return { disableWebSecurity: adv.disableWebSecurity === true, strictTls: adv.strictTls === true };
}

/**
 * How strictly screenshots are compared. Calibrated on real pages
 * (bench/aa-calibrate.cjs, results in modernization/08-visual-calibration.md):
 *
 *   strict    same-machine captures are pixel-identical after preparation, so
 *             any change above 0.01 % of pixels, or any tile whose structure
 *             collapses (SSIM < 0.5), is a real change. Missed none of 24 real
 *             edits; the old 1-2 % threshold missed 17.
 *   tolerant  for baselines captured on another machine: anti-aliased pixels
 *             are discounted and up to 2 % may differ, but a tile whose
 *             structure collapses still fails. Passes font-rendering noise;
 *             colour-only edits can slip through.
 *
 * An explicit formData.visualComparison still wins.
 */
const VISUAL_SENSITIVITY = {
  // maxChangedPixels: validation found small real changes on long pages that
  // 0.01 % alone missed; same-machine noise on seven real sites was exactly 0
  // px in 140 repeat comparisons, so a 4 px floor adds no false alarms there
  // (validation/out/floor-sweep-*.json, modernization/10-evidence-report.md).
  strict: { mode: 'pixel', maxMismatch: 0.01, minTileSSIM: 0.5, ignoreAntialiasing: false, maxChangedPixels: 4 },
  tolerant: { mode: 'pixel', maxMismatch: 2, minTileSSIM: 0.5, ignoreAntialiasing: true },
};

function visualComparison(formData) {
  if (formData && formData.visualComparison && typeof formData.visualComparison === 'object') return formData.visualComparison;
  const key = formData && formData.advancedSettings && formData.advancedSettings.visualSensitivity;
  return { ...(VISUAL_SENSITIVITY[key] || VISUAL_SENSITIVITY.strict) };
}

function hasShieldCredentials(auth) {
  return !!(auth && auth.username && auth.password);
}

// ── Entry gate builders ─────────────────────────────────────────────────────────

/**
 * Build composable gate steps from ticked component keys + form values.
 * Steps always emit in canonical order (GATE_COMPONENTS order).
 */
function buildGateSteps(componentKeys, values) {
  const enabled = new Set(componentKeys || []);
  const steps = [];
  const GATE_NAV_TIMEOUT_MS = DEFAULTS.gateNavTimeoutMs;

  GATE_COMPONENTS.forEach((field) => {
    if (!enabled.has(field.key)) return;

    if (field.type === 'selector') {
      const raw = values && values[field.key];
      let selectors = raw ? parseSelectors(raw) : [];
      if (!selectors.length && Array.isArray(field.default)) selectors = field.default.slice();
      if (!selectors.length && field.optional) return; // nothing to do

      const step = {
        type: 'click',
        selectors,
        optional: !!field.optional,
        timeoutMs: field.optional ? 3000 : (field.key === 'gate' ? 10000 : 6000),
      };

      // Access gate step — enable text disambiguation
      if (field.key === 'gate') {
        step.signal = true;
        step.affirmative = true;
        const ct = (values && (values.gateConfirmText || values.confirmText || '')).toString().trim();
        if (ct) step.text = ct;
      }

      // Submit / gate navigate to content page
      if (field.key === 'submit' || field.key === 'gate') {
        step.awaitNav = true;
        step.navTimeoutMs = GATE_NAV_TIMEOUT_MS;
      }

      // Mark signal selectors (dropdowns + gate uniquely identify the gate)
      if (field.key === 'gate') {
        step.signal = true;
      }

      if (field.settleMs) step.settleMs = field.settleMs;
      steps.push(step);

    } else if (field.type === 'select') {
      const raw = values && values[field.key];
      // Placeholders are examples for the form, never values to act on.
      const selector = String((raw && raw.selector) || '').trim();
      const value = String((raw && raw.value) || '').trim();
      if (!selector || !value) return;

      steps.push({
        type: 'chooseValue',
        selector,
        value,
        optional: !!field.optional,
        timeoutMs: 8000,
        signal: true,
        settleMs: field.settleMs || 400,
      });

    } else if (field.type === 'text') {
      const raw = values && values[field.key];
      const selector = String((raw && raw.selector) || '').trim();
      const value = String((raw && raw.value) || '').trim();
      if (!selector || !value) return;

      steps.push({
        type: 'typeValue',
        selector,
        value,
        optional: !!field.optional,
        timeoutMs: 6000,
        settleMs: field.settleMs || 300,
      });
    }
  });

  return steps;
}

/**
 * Map a legacy preset id to component keys for backward compat.
 */
function presetToComponents(presetId) {
  const presets = {
    'none':           [],
    'cookie-only':    ['cookie'],
    'gate-confirm':   ['cookie', 'gate'],
    'region-role':    ['cookie', 'region', 'role', 'submit'],
    'region-flow':    ['cookie', 'region', 'role', 'submit'], // older saved setups
    'country-select': ['cookie', 'country', 'submit'],
    'full-auth':      ['cookie', 'region', 'role', 'country', 'gate', 'submit'],
  };
  return presets[presetId] || [];
}

//─────────────────────────────────────────────────────────────────────────────────
// Main generator
//─────────────────────────────────────────────────────────────────────────────────

function generateRuntimeConfigs(formData, projectRoot, options = {}) {
  if (!formData || typeof formData !== 'object') throw new Error('formData is required');
  if (!formData.siteName) throw new Error('siteName is required');
  if (!projectRoot) throw new Error('projectRoot is required');
  const tpl = resolveTemplate(formData.template, {
    cookieConsent: formData.handlers ? formData.handlers.cookieConsent : false,
    gateConfirm: formData.handlers ? formData.handlers.gateConfirm : false,
    faq:      formData.handlers ? formData.handlers.faq : false,
  });

  const rawUrls = parseUrls(formData.urlsRaw);
  if (rawUrls.length === 0) {
    throw new Error('No valid URLs provided. Each URL must start with http:// or https://');
  }

  // ── Resolve test URLs (cross-env / cross-site pairing) ──────────────────────
  const crossEnvPairMode = formData.crossEnvPairMode || 'same-site';
  let testUrls = [];

  if (formData.compareMode === 'cross-env' && crossEnvPairMode === 'different-sites') {
    // Zip urlsRaw with testUrlsRaw by index
    const rawTest = parseUrls(formData.testUrlsRaw || '');
    testUrls = rawUrls.map((live, i) => rawTest[i] || live);
  } else if (formData.compareMode === 'cross-env' && formData.testBaseUrl) {
    // Per-site comparison origin override: build a (host → origin) lookup
    const siteHostOrigins = {};
    if (Array.isArray(formData.siteGroups)) {
      formData.siteGroups.forEach((grp) => {
        const origin = grp.compareOrigin || '';
        if (origin && Array.isArray(grp.hosts)) {
          grp.hosts.forEach((h) => {
            const host = String(h || '').replace(/^www\./i, '').toLowerCase();
            if (host) siteHostOrigins[host] = origin;
          });
        }
      });
    }
    testUrls = rawUrls.map((live) => {
      try {
        const liveHost = new URL(live).hostname.replace(/^www\./i, '').toLowerCase();
        // Check per-site origins
        for (const [hostKey, origin] of Object.entries(siteHostOrigins)) {
          if (liveHost === hostKey || liveHost.endsWith('.' + hostKey) || hostKey.endsWith('.' + liveHost)) {
            return mapToTestUrl(live, origin);
          }
        }
      } catch (_) { /* fall through */ }
      return mapToTestUrl(live, formData.testBaseUrl);
    });
  } else {
    testUrls = [...rawUrls]; // baseline — same URLs for ref and test
  }

  // Areas masked from the dashboard (drawn on a screenshot), per page label.
  const masks = (() => {
    try {
      // Same folder resolution as the run output below.
      const legacy = String(formData.siteName || '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
      const saved = String(formData.configSlug || '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
      const slug = fs.existsSync(path.join(PROJECTS_DIR, legacy)) ? legacy : (saved || legacy);
      const list = JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, slug, 'masks.json'), 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch (_) { return []; }
  })();
  const maskFor = (label) => masks.filter((m) => m.label === label && typeof m.selector === 'string').map((m) => m.selector);

  // ── Build scenarios (standard + real device presets) ─────────────────────
  const standardScenarios = rawUrls.map((liveUrl, i) => {
    const testUrl = testUrls[i] || liveUrl;
    const label = urlToLabel(formData.siteName, liveUrl);

    const cs = formData.customSelectors || {};
    const stickyForScenario = cs.stickyHideRaw && cs.stickyHideRaw.trim()
      ? parseSelectors(cs.stickyHideRaw)
      : STICKY_HIDE_SELECTORS;

    return {
      label,
      url:                  testUrl,
      referenceUrl:         liveUrl,
      readyEvent:           '',
      readySelector:        '',
      gotoParameters:       { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS },
      delay:                resolveDelay(formData, tpl),
      onBeforeScript:       'runtime-before.js',
      onReadyScript:        'runtime-handler.js',
      hideSelectors:        [...stickyForScenario, ...maskFor(label)],
      removeSelectors:      [],
      hoverSelector:        '',
      clickSelector:        '',
      postInteractionWait:  tpl.postInteractionWait || DEFAULTS.postInteractionWait,
      selectors:            [],
      selectorExpansion:    true,
      expect:               0,
      misMatchThreshold:    tpl.misMatchThreshold,
      requireSameDimensions: true,
    };
  });

  const deviceScenarios = [];
  if (Array.isArray(formData.devicePresets) && formData.devicePresets.length) {
    const cs = formData.customSelectors || {};
    const stickyForScenario = cs.stickyHideRaw && cs.stickyHideRaw.trim()
      ? parseSelectors(cs.stickyHideRaw)
      : STICKY_HIDE_SELECTORS;

    formData.devicePresets.forEach((deviceName) => {
      const dev = getDeviceDescriptor(deviceName);
      if (!dev) return;
      const devSlug = deviceName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      rawUrls.forEach((liveUrl, i) => {
        const testUrl = testUrls[i] || liveUrl;
        const label = `${urlToLabel(formData.siteName, liveUrl)}-${devSlug}`;
        deviceScenarios.push({
          label,
          url:                  testUrl,
          referenceUrl:         liveUrl,
          readyEvent:           '',
          readySelector:        '',
          gotoParameters:       { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS },
          delay:                resolveDelay(formData, tpl),
          onBeforeScript:       'runtime-before.js',
          onReadyScript:        'runtime-handler.js',
          hideSelectors:        stickyForScenario,
          removeSelectors:      [],
          hoverSelector:        '',
          clickSelector:        '',
          postInteractionWait:  tpl.postInteractionWait || DEFAULTS.postInteractionWait,
          selectors:            [],
          selectorExpansion:    true,
          expect:               0,
          misMatchThreshold:    tpl.misMatchThreshold,
          requireSameDimensions: true,
          viewports: [
            { label: dev.name, width: dev.viewport.width, height: dev.viewport.height }
          ],
          contextOptions: {
            viewport: dev.viewport,
            userAgent: dev.userAgent,
            isMobile: dev.isMobile,
            hasTouch: dev.hasTouch,
            deviceScaleFactor: dev.deviceScaleFactor
          },
          _deviceName: dev.name,
          _isIOS: isIOSDevice(dev.name)
        });
      });
    });
  }

  // ── Resolve viewports ─────────────────────────────────────────────────────────
  const viewportLabels = formData.viewportLabels || ['desktop', 'phone', 'iPad'];
  // Profile defaults apply only when the user has not explicitly chosen devices.
  const viewportChoices = Array.isArray(formData.viewportLabels) ? DEFAULT_VIEWPORTS : tpl.viewports;
  let viewports = viewportChoices.filter(v => viewportLabels.includes(v.label));
  if (viewports.length === 0 && !deviceScenarios.length && !formData.customViewports)
    throw new Error('Select at least one screen size or device before starting a run.');

  const customVPs = parseCustomViewports(formData.customViewports);
  customVPs.forEach(vp => {
    if (!viewports.some(v => v.label === vp.label)) viewports.push(vp);
  });

  // With only device presets chosen there is no shared screen size, so the
  // standard scenarios (which use the shared list) are left out.
  const scenarios = viewports.length ? standardScenarios.concat(deviceScenarios) : deviceScenarios;
  // BackstopJS requires a non-empty top-level list even when every scenario
  // carries its own.
  const backstopViewports = viewports.length ? viewports : [deviceScenarios[0].viewports[0]];

  // ── Scan runner targets (links, images, console, layout, health) ───────────
  // The scan always checks the site under test: the comparison target in a
  // site-to-site run, otherwise the listed URLs.
  const scanPages = rawUrls.map((liveUrl, i) => ({
    label: urlToLabel(formData.siteName, liveUrl),
    url: testUrls[i] || liveUrl,
  }));
  const scanViewports = viewports.map(v => ({ label: v.label, width: v.width, height: v.height }));
  (Array.isArray(formData.devicePresets) ? formData.devicePresets : []).forEach((deviceName) => {
    const dev = getDeviceDescriptor(deviceName);
    if (!dev) return;
    scanViewports.push({
      label: dev.name,
      deviceName: dev.name,
      width: dev.viewport.width,
      height: dev.viewport.height,
      userAgent: dev.userAgent,
      isMobile: !!dev.isMobile,
      hasTouch: !!dev.hasTouch,
      deviceScaleFactor: dev.deviceScaleFactor,
    });
  });

  // ── Custom selectors ──────────────────────────────────────────────────────────
  const cs = formData.customSelectors || {};
  const cookieConsentSelectors = cs.cookieConsentRaw && cs.cookieConsentRaw.trim()
    ? parseSelectors(cs.cookieConsentRaw) : CONSENT_SELECTORS;
  const gateConfirmSelector = cs.gateConfirmRaw && cs.gateConfirmRaw.trim()
    ? cs.gateConfirmRaw.trim() : ACCESS_GATE_SELECTORS[0];
  const stickyHideSelectors = cs.stickyHideRaw && cs.stickyHideRaw.trim()
    ? parseSelectors(cs.stickyHideRaw) : STICKY_HIDE_SELECTORS;

  // ── Shield auth (booleans only — credentials are env vars) ──────────────────
  const shieldApplyToReference = formData.shieldApplyToReference !== false;
  const shieldApplyToTest      = formData.shieldApplyToTest !== false;

  // ── Entry gates assembly ──────────────────────────────────────────────────────
  const entryGates = [];
  if (Array.isArray(formData.siteGroups)) {
    formData.siteGroups.forEach((grp) => {
      const componentKeys = Array.isArray(grp.components)
        ? grp.components
        : presetToComponents(grp.preset);
      const steps = buildGateSteps(componentKeys, grp.values);

      const signalSelectors = [];
      steps.forEach((s) => {
        if (!s.signal) return;
        if (s.type === 'chooseValue' && s.selector) signalSelectors.push(s.selector);
        else if (Array.isArray(s.selectors)) signalSelectors.push(...s.selectors);
      });

      entryGates.push({
        key: grp.key || '',
        name: grp.name || grp.key || '',
        components: componentKeys,
        hosts: Array.isArray(grp.hosts) ? grp.hosts.slice() : [],
        signalSelectors,
        steps,
      });
    });
  }

  // ── FAQ scenario labels ───────────────────────────────────────────────────────
  const faqScenarioLabels = tpl.faq
    ? scenarios.filter(s => isFAQUrl(s.url) || isFAQUrl(s.referenceUrl)).map(s => s.label)
    : [];

  // ── Cross-env reference dir logic ────────────────────────────────────────────
  // Baseline mode: persistent reference dir (not per-run).
  // Cross-env mode: reference captured each run, stored in run folder.
  const legacySlug = formData.siteName.toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const savedSlug = String(formData.configSlug || '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  // Keep historical folders readable while making saved setup identity stable.
  const siteSlug = fs.existsSync(path.join(PROJECTS_DIR, legacySlug))
    ? legacySlug : (savedSlug || legacySlug);
  const isCrossEnv = formData.compareMode === 'cross-env';

  // Resolve output paths if runId provided
  const runId = formData._runId || '';
  let outPaths = {};
  if (runId) {
    outPaths = projectPaths(siteSlug, runId);
  }

  // ── Check selection ───────────────────────────────────────────────────────────
  // A check runs only when it was explicitly selected.
  const checkLinks = formData.checkLinks === true || formData.action === 'links-only';
  const linkLeakHosts = (formData.linkLeakHostsRaw || '').split(/[\n,]/).map(s => s.trim()).filter(Boolean);
  const checkImages = formData.checkImages === true;
  const checkConsole = formData.checkConsole === true;
  const checkLayout = formData.checkLayout === true;
  const checkHealth = formData.checkHealth === true || formData.action === 'health-only';
  const checkA11y = formData.checkA11y === true;

  // ── Audit settings ────────────────────────────────────────────────────────────
  const runAudit = formData.runAudit === true || formData.action === 'audit-only';
  const KNOWN_CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];
  const chosenCategories = Array.isArray(formData.auditCategories)
    ? formData.auditCategories.filter(c => KNOWN_CATEGORIES.includes(c))
    : [];
  const auditCategories = chosenCategories.length ? chosenCategories : KNOWN_CATEGORIES;
  const auditFormFactor = formData.auditFormFactor === 'mobile' ? 'mobile' : 'desktop';
  const auditUrls = [...new Set(scanPages.map(p => p.url))];

  const chromeExecutable = browserExecutable(formData);

  // ── Build runtime-config.json ────────────────────────────────────────────────
  const runtimeConfig = {
    siteName:             formData.siteName,
    template:             formData.template,
    compareMode:          formData.compareMode || 'baseline',
    action:               formData.action || 'test',

    // Popup handlers
    cookieConsent:             tpl.cookieConsent,
    gateConfirm:             tpl.gateConfirm,
    faq:                  tpl.faq,
    faqScenarioLabels,
    gsap:                 tpl.gsap,

    // Shield (booleans only — credentials never in file)
    shieldApplyToReference,
    shieldApplyToTest,

    // Unstable zones (keyed by scenario label substring)
    unstableZones: {},

    // Selectors
    cookieConsentSelectors,
    gateConfirmSelector,
    stickyHideSelectors,
    gateConfirmText:       String(cs.gateConfirmText || (tpl.selectors && tpl.selectors.gateConfirmText) || 'yes'),

    // Entry gates
    entryGates,
    gateProbeMs:           Number((formData.advancedSettings || {}).gateProbeMs) || undefined,

    // Advanced settings (engine tunables)
    advancedSettings: formData.advancedSettings || {},

    // Device presets & network profile
    devicePresets:        Array.isArray(formData.devicePresets) ? formData.devicePresets : [],
    networkProfile:       formData.networkProfile || 'none',

    // Link check
    checkLinks,
    linkLeakHosts,

    // Image check
    checkImages,

    // Console errors
    checkConsole,

    // Audit
    runAudit,
    auditCategories,
    auditFormFactor,
    auditUrls,
    auditDismiss:         formData.auditDismiss !== false,

    // Browser security
    ...securitySettings(formData),

    // Health / smoke check
    checkHealth,
    checkA11y,

    // Scan runner: one visit per page × screen feeds every non-visual check
    scan: {
      pages: scanPages,
      viewports: scanViewports,
      checks: { links: checkLinks, images: checkImages, console: checkConsole, layout: checkLayout, health: checkHealth, a11y: checkA11y },
      concurrency: Math.min(resolveCaptureLimit(formData), 6),
      navTimeoutMs: NAV_TIMEOUT_MS,
      slowMs: Number(formData.healthSlowMs) > 0 ? Number(formData.healthSlowMs) : 5000,
      executablePath: chromeExecutable || undefined,
    },

    // Layout Integrity Engine v2
    checkLayout,
    embedScreenshots:     formData.embedScreenshots !== false,
    screenshotQuality:    typeof formData.screenshotQuality === 'number' ? formData.screenshotQuality : 70,
    layoutElementCap:     typeof formData.layoutElementCap  === 'number' ? formData.layoutElementCap  : 150,
    layoutAllowlist:      formData.layoutAllowlist || null,

    // Output paths (computed upfront)
    siteSlug,
    isCrossEnv,
    output: outPaths,
    _runId: runId,

    generatedAt: new Date().toISOString(),
  };

  // ── Build runtime-backstop.json ─────────────────────────────────────────────
  const security = securitySettings(formData);
  const engineOptions = { args: [...ENGINE_ARGS, ...(security.disableWebSecurity ? ['--disable-web-security'] : [])], ignoreHTTPSErrors: !security.strictTls };
  if (chromeExecutable) engineOptions.executablePath = chromeExecutable;
  // On a server: the egress proxy and Chromium's sandbox, as in every engine.
  Object.assign(engineOptions, browserProfile.underServerPolicy(engineOptions));

  // Compute backstop output paths
  const backstopPaths = runId && outPaths.bitmapsReference ? {
    bitmaps_reference: isCrossEnv
      ? path.relative(projectRoot, outPaths.bitmapsTest)
      : path.relative(projectRoot, outPaths.bitmapsReference),
    bitmaps_test:  path.relative(projectRoot, outPaths.bitmapsTest),
    engine_scripts: 'engines/visual/runtime',
    html_report:   runId ? path.relative(projectRoot, outPaths.htmlReportDir) : 'backstop_data/html_report',
    ci_report:     runId ? path.relative(projectRoot, outPaths.ciReportDir) : 'backstop_data/ci_report',
  } : {
    bitmaps_reference: 'backstop_data/bitmaps_reference',
    bitmaps_test:      'backstop_data/bitmaps_test',
    engine_scripts:    'engines/visual/runtime',
    html_report:       'backstop_data/html_report',
    ci_report:         'backstop_data/ci_report',
  };

  const backstopConfig = {
    id:                   `vqa_${siteSlug}`,
    viewports:            backstopViewports,
    scenarios,
    paths: backstopPaths,
    report:               ['browser'],
    engine:               'playwright',
    contextOptionsScript: 'runtime-context.js',
    comparison:           visualComparison(formData),
    maskSelectors:        formData.maskSelectors || [],
    stabilization:        {timeout:20000,quietMs:500,scrollLazy:true,strict:true},
    engineOptions: {
      browser:            'chromium',
      headless:           'new',
      ...engineOptions,
      gotoParameters: { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS },
      waitTimeout: NAV_TIMEOUT_MS,
      // Playwright-specific: browser-like UA to avoid CDN/WAF blocking
      launchOptions: {
        ignoreDefaultArgs: ['--disable-component-update'],
      },
      contextOptions: browserProfile.contextOptions(),
    },
    asyncCaptureLimit:    resolveCaptureLimit(formData),
    asyncCompareLimit:    ASYNC_COMPARE_LIMIT,
    debug:                true,
    debugWindow:          false,
  };

  // Strip resembleOutputOptions (especially errorType: 'movement')
  delete backstopConfig.resembleOutputOptions;

  // ── Write files ────────────────────────────────────────────────────────────
  // A run's configuration lives in its own run folder; only runs without a
  // run id (older scripts) still write to the project root.
  const runtimeDir = (options && options.runtimeDir) || outPaths.run || projectRoot;
  const runtimeConfigPath  = path.join(runtimeDir, 'runtime-config.json');
  const backstopConfigPath = path.join(runtimeDir, 'runtime-backstop.json');

  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.writeFileSync(runtimeConfigPath,  JSON.stringify(runtimeConfig,  null, 2), 'utf8');
  fs.writeFileSync(backstopConfigPath, JSON.stringify(backstopConfig, null, 2), 'utf8');

  // Cross-env: Backstop writes reference PNGs into this run's bitmaps_test/ (same
  // path as runtime-backstop.json paths.bitmaps_reference). Baseline mode uses
  // the persistent projects/<slug>/reference/bitmaps_reference/ folder.
  const effectiveReferenceDir = runId
    ? (isCrossEnv ? outPaths.bitmapsTest : outPaths.bitmapsReference)
    : null;

  return {
    runtimeDir,
    backstopConfigPath,
    runtimeConfigPath,
    scenarios,
    runtimeConfig,
    // Surface output paths so the server can resolve per-project directories
    runDir:         outPaths.run        ? path.relative(projectRoot, outPaths.run)        : null,
    referenceDir:   effectiveReferenceDir ? path.relative(projectRoot, effectiveReferenceDir) : null,
    testDir:        outPaths.bitmapsTest     ? path.relative(projectRoot, outPaths.bitmapsTest)      : null,
    htmlReportDir:  outPaths.htmlReportDir    ? path.relative(projectRoot, outPaths.htmlReportDir)    : null,
    linkDataDir:    outPaths.linkDataDir      ? path.relative(projectRoot, outPaths.linkDataDir)      : null,
    linkReport:     outPaths.linkReport       ? path.relative(projectRoot, outPaths.linkReport)       : null,
    imageDataDir:   outPaths.imageDataDir     ? path.relative(projectRoot, outPaths.imageDataDir)     : null,
    imageReport:    outPaths.imageReport      ? path.relative(projectRoot, outPaths.imageReport)      : null,
    consoleDataDir: outPaths.consoleDataDir   ? path.relative(projectRoot, outPaths.consoleDataDir)   : null,
    consoleReport:  outPaths.consoleReport    ? path.relative(projectRoot, outPaths.consoleReport)    : null,
    consoleExcel:   outPaths.consoleExcel     ? path.relative(projectRoot, outPaths.consoleExcel)     : null,
    lighthouseDir:  outPaths.lighthouseDir    ? path.relative(projectRoot, outPaths.lighthouseDir)    : null,
    auditReport:    outPaths.auditReport      ? path.relative(projectRoot, outPaths.auditReport)      : null,
    linkscanDir:    outPaths.linkscanDir      ? path.relative(projectRoot, outPaths.linkscanDir)      : null,
  };
}

function cleanupRuntimeFiles(projectRoot) {
  ['runtime-config.json', 'runtime-backstop.json'].forEach(f => {
    const p = path.join(projectRoot, f);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  });
}

// ── Chrome candidate paths moved to top ──────────────────────────────────────────

function resolveTestUrl(liveUrl, siteGroups, testBaseUrl) {
  try {
    const liveHost = new URL(liveUrl).hostname.replace(/^www\./i, '').toLowerCase();
    if (Array.isArray(siteGroups)) {
      for (const grp of siteGroups) {
        const origin = grp.compareOrigin || '';
        if (!origin) continue;
        const hosts = Array.isArray(grp.hosts) ? grp.hosts.map(h => String(h || '').replace(/^www\./i, '').toLowerCase()) : [];
        if (hosts.some(h => liveHost === h || liveHost.endsWith('.' + h) || h.endsWith('.' + liveHost)))
          return mapToTestUrl(liveUrl, origin);
      }
    }
  } catch (_) { /* fall through */ }
  return testBaseUrl ? mapToTestUrl(liveUrl, testBaseUrl) : liveUrl;
}

function detectReferenceConfigId(refDir, labels) {
  if (!refDir || !fs.existsSync(refDir)) return null;
  let files = [];
  try { files = fs.readdirSync(refDir).filter(f => f.toLowerCase().endsWith('.png')); } catch (_) { return null; }
  if (!files.length) return null;
  // configId is everything before the first label underscore group
  const labelSet = new Set((labels || []).filter(Boolean));
  for (const f of files) {
    const base = f.replace(/\.png$/i, '');
    for (const lbl of labelSet) {
      const idx = base.indexOf('_' + lbl + '_');
      if (idx >= 0) return base.slice(0, idx);
    }
  }
  // Fallback: common prefix of all files before the first known pattern
  const first = files[0].replace(/\.png$/i, '');
  const underscoreChunks = ['document', 'home', 'page'];
  for (const chunk of underscoreChunks) {
    const idx = first.indexOf('_' + chunk + '_');
    if (idx >= 0) return first.slice(0, idx);
  }
  // Last resort: take the prefix before the last underscore-number pattern
  const m = first.match(/^(.+?)_\d+_\d+_/);
  return m ? m[1] : null;
}

function groupSitesFromUrls(urls) {
  const groups = [];
  const seen = new Map();
  for (const u of urls) {
    try {
      const parsed = new URL(u);
      let host = parsed.hostname.replace(/^www\./i, '');
      const parts = host.split('.');
      const domain = parts.length >= 3 && parts[parts.length - 2].length <= 3
        ? parts.slice(-3).join('.') : parts.slice(-2).join('.');
      if (!seen.has(domain)) {
        seen.set(domain, { key: domain, domain, hosts: new Set(), urls: [], suggestedName: domain.split('.')[0] || domain });
        groups.push(seen.get(domain));
      }
      const grp = seen.get(domain);
      grp.hosts.add(host);
      grp.urls.push(u);
    } catch (_) { /* skip */ }
  }
  return groups.map(g => ({
    key: g.key, domain: g.domain,
    hosts: Array.from(g.hosts),
    urls: g.urls,
    suggestedName: g.suggestedName,
  }));
}

module.exports = {
  generateRuntimeConfigs,
  cleanupRuntimeFiles,
  parseUrls,
  stripUrlCredentials,
  stripUrlCredentialsFromText,
  sanitizeFormDataUrls,
  urlToLabel,
  parseSelectors,
  parseCustomViewports,
  mapToTestUrl,
  buildGateSteps,
  presetToComponents,
  ENGINE_ARGS,
  browserExecutable,
  securitySettings,
  visualComparison,
  VISUAL_SENSITIVITY,
  CHROME_CANDIDATES,
  firstExistingPath,
  resolveTestUrl,
  detectReferenceConfigId,
  groupSitesFromUrls,
};
