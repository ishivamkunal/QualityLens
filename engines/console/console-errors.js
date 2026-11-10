'use strict';

/**
 * engines/console/console-errors.js
 *
 * Captures GENUINE browser errors per page during the visual capture pass:
 * uncaught JS exceptions, the site's own console.error() calls, and unhandled
 * promise rejections. Tuned to cut environment/proxy noise so results match what
 * a developer would call a real bug.
 */

/** Message patterns that are noise, not real JS errors (network / CORS / warnings). */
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
  /zscloud\.net|zscaler|code\.jquery\.com|googletagmanager|google-analytics|doubleclick|facebook\.net|hotjar|cookielaw|onetrust/i;

/**
 * App error messages to ignore. EMPTY by default.
 */
const IGNORE_MESSAGES = [];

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

/**
 * Attach the capture listeners to a page. Call BEFORE navigation.
 * Errors accumulate on page.__vqaConsoleErrors as [type, message, location].
 * Fully defensive — never throws.
 */
function attachConsoleCapture(page) {
  if (!page || page.__vqaConsoleAttached) return;
  page.__vqaConsoleAttached = true;
  const errors = [];
  page.__vqaConsoleErrors = errors;

  const add = (type, message, location = '') => {
    const text = (message || '').trim();
    if (!text || isNoise(text)) return;
    errors.push([type, text.slice(0, 1000), location]);
  };

  // Surface unhandled promise rejections via page.addInitScript (Playwright-compatible)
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

  // 1) Uncaught JS exceptions — with source from the stack.
  try {
    page.on('pageerror', (err) => {
      try { add('js-exception', (err && err.message) || String(err), firstFrame(err && err.stack)); } catch (_) {}
    });
  } catch (_) { /* ignore */ }

  // 2) console.error() from the site's OWN code + promise rejections.
  try {
    page.on('console', (msg) => {
      try {
        if (msg.type() !== 'error') return;
        const text = msg.text() || '';
        // Playwright's location() returns a JSHandle — use it directly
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
        // Ordinary console.error — drop third-party / analytics / consent origins.
        if (THIRD_PARTY.test(location) || THIRD_PARTY.test(text)) return;
        add('console.error', text, location);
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

module.exports = {
  attachConsoleCapture,
  collectConsoleErrors,
  isNoise,
  firstFrame,
  NOISE,
  THIRD_PARTY,
  IGNORE_MESSAGES,
};
