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
const { PROJECT_ROOT, projectPaths } = require('../src/utils/project-paths');
const { getDeviceDescriptor, isIOSDevice } = require('../src/device-presets');
const browserProfile = require('../utils/browser-profile');

// ── Chrome launch flags ─────────────────────────────────────────────────────────

const ENGINE_ARGS = [
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-dev-shm-usage',
  '--disable-web-security',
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
  '--disable-blink-features=AutomationControlled',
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

const ASYNC_CAPTURE_LIMIT = (() => {
  const n = parseInt(process.env.VQA_CAPTURE_CONCURRENCY || '', 10);
  if (Number.isFinite(n) && n >= 1) return Math.min(n, 12);
  return DEFAULTS.captureConcurrency;
})();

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

function parseUrls(rawText) {
  return (rawText || '').split('\n').map(u => u.trim()).filter(u => u.length > 0 && /^https?:\/\//i.test(u));
}

function parseSelectors(raw) {
  return (raw || '').split('\n').map(s => s.trim()).filter(s => s.length > 0 && !s.startsWith('//'));
}

function parseCustomViewports(raw) {
  return (raw || '').split('\n').map(l => l.trim()).filter(l => /^\d+x\d+$/i.test(l))
    .map(l => { const [w, h] = l.toLowerCase().split('x').map(Number); return { label: `${w}x${h}`, width: w, height: h }; });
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
      const selector = (raw && raw.selector) || field.selectorPlaceholder || '';
      const value = (raw && raw.value) || field.valuePlaceholder || '';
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
      const selector = (raw && raw.selector) || field.selectorPlaceholder || '';
      const value = (raw && raw.value) || field.valuePlaceholder || '';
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
    'gate-confirm':  ['cookie', 'gate'],
    'region-flow': ['cookie', 'region', 'role', 'submit'],
    'full-auth':    ['cookie', 'region', 'role', 'country', 'gate', 'submit'],
    'cookie-only':  ['cookie'],
  };
  return presets[presetId] || [];
}

//─────────────────────────────────────────────────────────────────────────────────
// Main generator
//─────────────────────────────────────────────────────────────────────────────────

function generateRuntimeConfigs(formData, projectRoot) {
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
      delay:                (formData.delay != null && !isNaN(parseInt(formData.delay, 10))) ? parseInt(formData.delay, 10) : tpl.delay,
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
          delay:                (formData.delay != null && !isNaN(parseInt(formData.delay, 10))) ? parseInt(formData.delay, 10) : tpl.delay,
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

  const scenarios = deviceScenarios.length ? standardScenarios.concat(deviceScenarios) : standardScenarios;

  // ── Resolve viewports ─────────────────────────────────────────────────────────
  const viewportLabels = formData.viewportLabels || ['desktop', 'phone', 'iPad'];
  // Profile defaults apply only when the user has not explicitly chosen devices.
  const viewportChoices = Array.isArray(formData.viewportLabels) ? DEFAULT_VIEWPORTS : tpl.viewports;
  let viewports = viewportChoices.filter(v => viewportLabels.includes(v.label));
  if (viewports.length === 0 && !(formData.devicePresets || []).length && !formData.customViewports)
    throw new Error('Select at least one viewport or device before starting a run.');

  const customVPs = parseCustomViewports(formData.customViewports);
  customVPs.forEach(vp => {
    if (!viewports.some(v => v.label === vp.label)) viewports.push(vp);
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
  const siteSlug = fs.existsSync(path.join(projectRoot, 'backstop_data', 'projects', legacySlug))
    ? legacySlug : (savedSlug || legacySlug);
  const isCrossEnv = formData.compareMode === 'cross-env';

  // Resolve output paths if runId provided
  const runId = formData._runId || '';
  let outPaths = {};
  if (runId) {
    outPaths = projectPaths(siteSlug, runId);
  }

  // ── Link check settings ───────────────────────────────────────────────────────
  const checkLinks = formData.checkLinks === true || formData.action === 'links-only';
  const linkLeakHosts = (formData.linkLeakHostsRaw || '').split('\n').map(s => s.trim()).filter(Boolean);

  // ── Image check settings ──────────────────────────────────────────────────────
  const checkImages = formData.checkImages === true;

  // ── Console error checking ────────────────────────────────────────────────────
  const checkConsole = formData.checkConsole === true;

  // ── Audit settings ────────────────────────────────────────────────────────────
  const runAudit = formData.runAudit === true;
  const auditCategories = Array.isArray(formData.auditCategories)
    ? formData.auditCategories
    : ['performance', 'accessibility', 'best-practices', 'seo'];
  const auditFormFactor = formData.auditFormFactor || 'desktop';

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
    gateConfirmText:       cs.gateConfirmRaw || '',

    // Entry gates
    entryGates,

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
    auditDismiss:         formData.auditDismiss !== false,

    // Layout Integrity Engine v2
    checkLayout:          formData.checkLayout !== false,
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
  const engineOptions = { args: [...ENGINE_ARGS] };
  if (formData.browser === 'edge') {
    const edgePath = formData.edgePath || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
    engineOptions.executablePath = edgePath;
  } else {
    const chromePath = firstExistingPath(CHROME_CANDIDATES);
    if (chromePath) {
      engineOptions.executablePath = chromePath;
    }
  }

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
    viewports,
    scenarios,
    paths: backstopPaths,
    report:               ['browser'],
    engine:               'playwright',
    contextOptionsScript: 'runtime-context.js',
    comparison:           formData.visualComparison || {mode:'pixel'},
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
    asyncCaptureLimit:    ASYNC_CAPTURE_LIMIT,
    asyncCompareLimit:    ASYNC_COMPARE_LIMIT,
    debug:                true,
    debugWindow:          false,
  };

  // Strip resembleOutputOptions (especially errorType: 'movement')
  delete backstopConfig.resembleOutputOptions;

  // ── Write files ────────────────────────────────────────────────────────────
  const runtimeConfigPath  = path.join(projectRoot, 'runtime-config.json');
  const backstopConfigPath = path.join(projectRoot, 'runtime-backstop.json');

  fs.mkdirSync(projectRoot, { recursive: true });
  fs.writeFileSync(runtimeConfigPath,  JSON.stringify(runtimeConfig,  null, 2), 'utf8');
  fs.writeFileSync(backstopConfigPath, JSON.stringify(backstopConfig, null, 2), 'utf8');

  // Cross-env: Backstop writes reference PNGs into this run's bitmaps_test/ (same
  // path as runtime-backstop.json paths.bitmaps_reference). Baseline mode uses
  // the persistent projects/<slug>/reference/bitmaps_reference/ folder.
  const effectiveReferenceDir = runId
    ? (isCrossEnv ? outPaths.bitmapsTest : outPaths.bitmapsReference)
    : null;

  return {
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
  urlToLabel,
  parseSelectors,
  parseCustomViewports,
  mapToTestUrl,
  buildGateSteps,
  presetToComponents,
  ENGINE_ARGS,
  CHROME_CANDIDATES,
  firstExistingPath,
  resolveTestUrl,
  detectReferenceConfigId,
  groupSitesFromUrls,
};
