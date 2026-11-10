'use strict';

/**
 * studio/templates.js
 * Site profiles. resolveTemplate(id, userOverrides) merges the dashboard's
 * {cookieConsent, gateConfirm, faq} handler toggles over the template defaults.
 */

const DEFAULT_VIEWPORTS = [
  { label: 'desktop', width: 1440, height: 1015 },
  { label: 'phone', width: 390, height: 844 },
  { label: 'iPad', width: 768, height: 1024 },
];

const DESKTOP_ONLY = [{ label: 'desktop', width: 1440, height: 1015 }];

// ---- Built-in selector defaults --------------------------------------------

const CONSENT_SELECTORS = [
  'button.save-preference-btn-handler.onetrust-close-btn-handler',
  '#onetrust-accept-btn-handler',
];

const ACCESS_GATE_SELECTORS = ['button.ui-button.ui-corner-all.ui-widget'];

// Sticky elements + cookie banner leftover chrome. Two distinct jobs:
//   - Clicking "Accept" (consent/gate handler) sets the consent cookie and
//     lets the consent manager tear itself down naturally — that is the source of truth.
//   - These CSS-hide selectors are the visual CLEANUP net: they remove the
//     sticky elements and any cookie remnant (banner shell, floating button,
//     and the dark page-dimming BACKDROP) so a missed/late accept click can
//     never leave a "shadow" over the capture. Hiding runs AFTER the click.
const STICKY_HIDE_SELECTORS = [
  '.ot-floating-button',
  '#onetrust-banner-sdk',
  '#onetrust-consent-sdk',
  '.onetrust-pc-dark-filter',
  '.ot-sdk-overlay',
];

const TEMPLATES = {
  'cookie-banner': {
    id: 'cookie-banner',
    description: 'Cookie-banner sites: consent dismissal, FAQ handling, and animation stabilization.',
    cookieConsent: true, gateConfirm: false, faq: true, gsap: true,
    delay: 150,
    postInteractionWait: 1500,
    misMatchThreshold: 2,
    viewports: DEFAULT_VIEWPORTS,
    selectors: {
      cookieConsent: CONSENT_SELECTORS.slice(),
      gateConfirm: ACCESS_GATE_SELECTORS.slice(),
      gateConfirmText: 'yes',
      stickyHide: STICKY_HIDE_SELECTORS.slice(),
    },
  },
  'access-gate': {
    id: 'access-gate',
    description: 'Access-gated sites: confirmation gate, cookie dismissal, and FAQ handling. Uses zero delay for redirecting gates.',
    cookieConsent: true, gateConfirm: true, faq: true, gsap: true,
    delay: 0, // mandatory — gate auto-redirects before onReadyScript if delay > 0
    postInteractionWait: 2000,
    misMatchThreshold: 2,
    viewports: DEFAULT_VIEWPORTS,
    selectors: {
      cookieConsent: CONSENT_SELECTORS.slice(),
      gateConfirm: ACCESS_GATE_SELECTORS.slice(),
      gateConfirmText: 'yes',
      stickyHide: STICKY_HIDE_SELECTORS.slice(),
    },
  },
  minimal: {
    id: 'minimal',
    description: 'Static sites: no popups, desktop only, tight threshold.',
    cookieConsent: false, gateConfirm: false, faq: false, gsap: false,
    delay: 200,
    postInteractionWait: 500,
    misMatchThreshold: 1,
    viewports: DESKTOP_ONLY,
    selectors: { cookieConsent: [], gateConfirm: [], gateConfirmText: 'yes', stickyHide: [] },
  },
  custom: {
    id: 'custom',
    description: 'Manual control — toggle handlers yourself.',
    cookieConsent: false, gateConfirm: false, faq: false, gsap: true,
    delay: 150,
    postInteractionWait: 1000,
    misMatchThreshold: 2,
    viewports: DEFAULT_VIEWPORTS,
    selectors: {
      cookieConsent: CONSENT_SELECTORS.slice(),
      gateConfirm: ACCESS_GATE_SELECTORS.slice(),
      gateConfirmText: 'yes',
      stickyHide: STICKY_HIDE_SELECTORS.slice(),
    },
  },
};

function resolveTemplate(id, userOverrides = {}) {
  const base = TEMPLATES[id] || TEMPLATES.custom;
  const merged = { ...base };
  // Deep-copy selectors so per-run mutation never leaks into the shared profile.
  const sel = base.selectors || {};
  merged.selectors = {
    cookieConsent: (sel.cookieConsent || []).slice(),
    gateConfirm: (sel.gateConfirm || []).slice(),
    gateConfirmText: sel.gateConfirmText || 'yes',
    stickyHide: (sel.stickyHide || []).slice(),
  };
  // Dashboard handler toggles override template defaults when provided.
  if (typeof userOverrides.cookieConsent === 'boolean') merged.cookieConsent = userOverrides.cookieConsent;
  if (typeof userOverrides.gateConfirm === 'boolean') merged.gateConfirm = userOverrides.gateConfirm;
  if (typeof userOverrides.faq === 'boolean') merged.faq = userOverrides.faq;
  return merged;
}

// ---- Entry-gate presets (multi-site batch) ---------------------------------

const GATE_PRESETS = {
  'none': {
    id: 'none', label: 'No gate (page loads directly)',
    description: 'This site shows no cookie banner or interstitial — capture the page directly. No entry steps run for it.',
    fields: [],
  },
  'cookie-only': {
    id: 'cookie-only', label: 'Cookie banner only',
    description: 'Accept the cookie consent banner. Nothing else.',
    fields: [
      { key: 'cookie', type: 'selector', optional: true, multiline: true,
        label: 'Cookie accept selector(s)', placeholder: '#onetrust-accept-btn-handler', default: CONSENT_SELECTORS },
    ],
  },
  'gate-confirm': {
    id: 'gate-confirm', label: 'Cookie + Access gate confirm',
    description: 'Accept cookie, then click the access gate confirmation button.',
    fields: [
      { key: 'cookie', type: 'selector', optional: true, multiline: true,
        label: 'Cookie accept selector(s)', placeholder: '#onetrust-accept-btn-handler', default: CONSENT_SELECTORS },
      { key: 'gate', type: 'selector', optional: false, multiline: true,
        label: 'Access gate confirm button selector', placeholder: 'button.ui-button.ui-corner-all.ui-widget', default: ACCESS_GATE_SELECTORS },
    ],
  },
  'region-role': {
    id: 'region-role', label: 'Cookie + Region + Role + Submit',
    description: 'Accept cookie, choose a region and role, then submit.',
    fields: [
      { key: 'cookie', type: 'selector', optional: true, multiline: true,
        label: 'Cookie accept selector(s)', placeholder: '#onetrust-accept-btn-handler', default: CONSENT_SELECTORS },
      { key: 'region', type: 'select', optional: false, settleMs: 400,
        label: 'Region dropdown', selectorPlaceholder: '#region', valuePlaceholder: 'California' },
      { key: 'role', type: 'select', optional: false, settleMs: 400,
        label: 'Role dropdown', selectorPlaceholder: '#role', valuePlaceholder: 'Licensed User' },
      { key: 'submit', type: 'selector', optional: false, multiline: true, settleMs: 600,
        label: 'Submit button selector', placeholder: 'button[type="submit"]', default: [] },
    ],
  },
  'country-select': {
    id: 'country-select', label: 'Cookie + Country select + Submit',
    description: 'Accept cookie, select a country for self-authentication, then submit.',
    fields: [
      { key: 'cookie', type: 'selector', optional: true, multiline: true,
        label: 'Cookie accept selector(s)', placeholder: '#onetrust-accept-btn-handler', default: CONSENT_SELECTORS },
      { key: 'country', type: 'select', optional: false, settleMs: 500,
        label: 'Country dropdown', selectorPlaceholder: '#country', valuePlaceholder: 'Canada' },
      { key: 'submit', type: 'selector', optional: false, multiline: true, settleMs: 600,
        label: 'Submit button selector', placeholder: 'button[type="submit"]', default: [] },
    ],
  },
};

// Composable entry-gate COMPONENTS — the building blocks the dashboard exposes
// as per-site checkboxes. config-generator.buildGateSteps assembles the runtime
// steps from the enabled ones IN THIS ARRAY ORDER.
const GATE_COMPONENTS = [
  { key: 'cookie', type: 'selector', optional: true, multiline: true,
    label: 'Cookie banner', placeholder: '#onetrust-accept-btn-handler', default: CONSENT_SELECTORS,
    description: 'Accept the cookie consent banner.' },
  { key: 'openGate', type: 'selector', optional: true, multiline: false, settleMs: 600,
    label: 'Open gate/login modal', placeholder: '[data-modal-open="login-popup"]', default: [],
    description: 'Click a control that OPENS a modal holding the gate form (e.g. a "Login" link). Runs before dropdowns.' },
  { key: 'region', type: 'select', optional: false, settleMs: 400,
    label: 'Region dropdown', selectorPlaceholder: '#region', valuePlaceholder: 'California',
    description: 'Choose a region (then enable Submit).' },
  { key: 'role', type: 'select', optional: false, settleMs: 400,
    label: 'Role dropdown', selectorPlaceholder: '#role', valuePlaceholder: 'Licensed User',
    description: 'Choose a role (then enable Submit).' },
  { key: 'provider', type: 'select', optional: false, settleMs: 400,
    label: 'User type dropdown', selectorPlaceholder: '#user-type', valuePlaceholder: 'Verified User',
    description: 'Choose a user type (then enable Submit).' },
  { key: 'country', type: 'select', optional: false, settleMs: 500,
    label: 'Country dropdown', selectorPlaceholder: '#country', valuePlaceholder: 'Canada',
    description: 'Select a country for self-authentication (then enable Submit).' },
  { key: 'license', type: 'text', optional: false, settleMs: 300,
    label: 'Licence / text field', selectorPlaceholder: '#edit-access-code', valuePlaceholder: 'licence number',
    description: 'Type a value into a free-text gate field (e.g. access code in self-verification form).' },
  { key: 'gate', type: 'selector', optional: false, multiline: true,
    label: 'Access gate confirm button', placeholder: 'button.ui-button.ui-corner-all.ui-widget', default: ACCESS_GATE_SELECTORS,
    description: 'Click the access gate "Yes / I confirm" button. Affirmative is auto-detected.' },
  { key: 'submit', type: 'selector', optional: false, multiline: true, settleMs: 600,
    label: 'Submit button', placeholder: 'button[type="submit"]', default: [],
    description: 'Submit the gate form (after the dropdowns above).' },
];

module.exports = {
  TEMPLATES,
  resolveTemplate,
  DEFAULT_VIEWPORTS,
  DESKTOP_ONLY,
  CONSENT_SELECTORS,
  ACCESS_GATE_SELECTORS,
  STICKY_HIDE_SELECTORS,
  GATE_PRESETS,
  GATE_COMPONENTS,
};
