'use strict';

/**
 * engines/console/console-errors.js
 *
 * Captures the browser problems a developer would call a real bug, per page:
 *
 *   js-exception       uncaught JavaScript exception
 *   promise-rejection  unhandled promise rejection
 *   console.error      the site's own console.error() calls
 *   http-error         a first-party request answered 4xx / 5xx
 *   network-failure    a first-party request that never completed
 *
 * Third-party analytics / consent noise is dropped so the result stays
 * actionable. Attach BEFORE navigation: load-time errors fire during the
 * initial document load.
 */

/** Message patterns that are noise, not real JS errors. Failed requests are
 *  reported from the network layer with a status and URL instead. */
const NOISE = [
  /Failed to load resource/i,
  /blocked by CORS/i,
  /Access-Control-Allow-Origin/i,
  /CORS policy/i,
  /\bpreflight\b/i,
  /favicon\.ico/i,
  /preloaded using link preload/i,
  /\bdeprecat/i,
  /third-party cookie/i,
];

/** Third-party / analytics / consent hosts whose errors are environment noise. */
const THIRD_PARTY =
  /zscloud\.net|zscaler|code\.jquery\.com|googletagmanager|google-analytics|analytics\.google|doubleclick|googlesyndication|facebook\.net|facebook\.com\/tr|hotjar|cookielaw|onetrust|clarity\.ms|linkedin\.com\/px|bat\.bing|segment\.(io|com)|sentry\.io|newrelic|nr-data|datadoghq|fullstory|optimizely|adobedtm|demdex|omtrdc/i;

/** App error messages to ignore. EMPTY by default. */
const IGNORE_MESSAGES = [];

/** Aborted requests are normal (navigation, cancelled prefetch, beacons). */
const BENIGN_NETWORK = /ERR_ABORTED|NS_BINDING_ABORTED|ERR_BLOCKED_BY_CLIENT|ERR_CACHE_MISS|frame was detached/i;

const CC_SLD = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'me']);

function registrableDomain(host) {
  if (!host) return '';
  const parts = String(host).toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  const last = parts[parts.length - 1];
  const secondLast = parts[parts.length - 2];
  if (last.length === 2 && CC_SLD.has(secondLast)) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

const isNoise = (text) =>
  NOISE.some((re) => re.test(text)) || IGNORE_MESSAGES.some((re) => re.test(text));

/** Returns the first source location (url:line:col) found in an error stack. */
function firstFrame(stack) {
  if (!stack) return '';
  for (const line of String(stack).split('\n')) {
    const m = line.match(/(https?:\/\/[^\s)]+)/);
    if (m) return m[1].slice(0, 250);
  }
  return '';
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return ''; }
}

/**
 * Attach the capture listeners to a page. Call BEFORE navigation.
 * Errors accumulate on page.__vqaConsoleErrors as [type, message, location].
 * Fully defensive — never throws.
 *
 * @param {object} page
 * @param {{pageUrl?:string, network?:boolean}} options
 *   pageUrl   the page being tested; decides what counts as first-party
 *   network   set false to skip request-level capture
 */
function attachConsoleCapture(page, options = {}) {
  if (!page || page.__vqaConsoleAttached) return;
  page.__vqaConsoleAttached = true;
  const errors = [];
  const seen = new Set();
  page.__vqaConsoleErrors = errors;
  const firstPartyDomain = registrableDomain(hostOf(options.pageUrl || ''));

  const add = (type, message, location = '') => {
    const text = (message || '').trim();
    if (!text) return;
    if (type !== 'http-error' && type !== 'network-failure' && isNoise(text)) return;
    const key = `${type}\n${text}\n${location}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (errors.length < 500) errors.push([type, text.slice(0, 1000), location]);
  };

  const isFirstParty = (url) => {
    if (!firstPartyDomain) return true;
    return registrableDomain(hostOf(url)) === firstPartyDomain;
  };

  // Unhandled promise rejections, surfaced through console.error.
  try {
    if (typeof page.addInitScript === 'function') {
      page.addInitScript(() => {
        window.addEventListener('unhandledrejection', (e) => {
          const r = e && e.reason;
          const msg = (r && (r.message || String(r))) || 'unknown';
          console.error('[unhandled-rejection] ' + msg);
        });
      }).catch(() => {});
    }
  } catch (_) { /* ignore */ }

  // 1) Uncaught JS exceptions, with a source location from the stack.
  try {
    page.on('pageerror', (err) => {
      try {
        const location = firstFrame(err && err.stack);
        if (location && THIRD_PARTY.test(location)) return;
        add('js-exception', (err && err.message) || String(err), location);
      } catch (_) { /* ignore */ }
    });
  } catch (_) { /* ignore */ }

  // 2) console.error() from the site's own code, and promise rejections.
  try {
    page.on('console', (msg) => {
      try {
        if (msg.type() !== 'error') return;
        const text = msg.text() || '';
        let location = '';
        try {
          const loc = msg.location();
          if (loc && loc.url) location = `${loc.url}:${loc.lineNumber || 0}:${loc.columnNumber || 0}`;
        } catch (_) { /* location may not be available */ }

        if (text.startsWith('[unhandled-rejection]')) {
          add('promise-rejection', text.replace('[unhandled-rejection] ', ''), location);
          return;
        }
        if (/^Uncaught \(in promise\)/i.test(text)) {
          add('promise-rejection', text, location);
          return;
        }
        if (THIRD_PARTY.test(location) || THIRD_PARTY.test(text)) return;
        add('console.error', text, location);
      } catch (_) { /* ignore */ }
    });
  } catch (_) { /* ignore */ }

  if (options.network === false) return;

  // 3) First-party requests answered with an error status.
  try {
    page.on('response', (response) => {
      try {
        const status = response.status();
        if (status < 400) return;
        const url = response.url();
        if (THIRD_PARTY.test(url) || !isFirstParty(url) || /favicon\.ico/i.test(url)) return;
        let kind = '';
        try { kind = response.request().resourceType(); } catch (_) { /* ignore */ }
        add('http-error', `HTTP ${status} ${kind ? '(' + kind + ') ' : ''}${url.slice(0, 400)}`, url.slice(0, 250));
      } catch (_) { /* ignore */ }
    });
  } catch (_) { /* ignore */ }

  // 4) First-party requests that never completed (DNS, TLS, refused, reset).
  try {
    page.on('requestfailed', (request) => {
      try {
        const url = request.url();
        const failure = (request.failure() && request.failure().errorText) || 'request failed';
        if (BENIGN_NETWORK.test(failure) || /^(data|blob|chrome-extension):/i.test(url)) return;
        if (THIRD_PARTY.test(url) || !isFirstParty(url)) return;
        add('network-failure', `${failure} ${url.slice(0, 400)}`, url.slice(0, 250));
      } catch (_) { /* ignore */ }
    });
  } catch (_) { /* ignore */ }
}

/**
 * Read the errors captured on this page. Returns
 * [{ type, message, location }]. Cross-page dedup happens in the reporter.
 */
function collectConsoleErrors(page) {
  const raw = (page && page.__vqaConsoleErrors) || [];
  return raw.map(([type, message, location]) => ({ type, message, location }));
}

/** Types that mean the page is functionally broken, not merely noisy. */
const BLOCKING_TYPES = new Set(['js-exception', 'promise-rejection', 'http-error']);

module.exports = {
  attachConsoleCapture,
  collectConsoleErrors,
  isNoise,
  firstFrame,
  registrableDomain,
  NOISE,
  THIRD_PARTY,
  IGNORE_MESSAGES,
  BLOCKING_TYPES,
};
