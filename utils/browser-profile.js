'use strict';
// One browser identity for every engine. This is a consistent, current
// profile, not an assurance that a site's bot protection will grant access:
// for a site you own, the reliable route is to allowlist QualityLens there
// (for example with a request header, see siteHeaders below).
const fs = require('fs');
const path = require('path');

/** The Chromium version Playwright ships, so the identity never goes stale. */
function bundledChromiumVersion() {
  try {
    const dir = path.dirname(require.resolve('playwright-core/package.json'));
    const entry = JSON.parse(fs.readFileSync(path.join(dir, 'browsers.json'), 'utf8')).browsers.find((b) => b.name === 'chromium');
    if (entry && /^\d+\./.test(entry.browserVersion)) return entry.browserVersion;
  } catch (_) { /* fall through */ }
  return '149.0.0.0';
}

const FULL_VERSION = bundledChromiumVersion();
const MAJOR = FULL_VERSION.split('.')[0];
// [user-agent token, client-hint platform, navigator.platform, platform version]
const OS = {
  win32: ['Windows NT 10.0; Win64; x64', 'Windows', 'Win32', '10.0.0'],
  darwin: ['Macintosh; Intel Mac OS X 10_15_7', 'macOS', 'MacIntel', '14.0.0'],
  linux: ['X11; Linux x86_64', 'Linux', 'Linux x86_64', '6.0.0'],
}[process.platform] || ['X11; Linux x86_64', 'Linux', 'Linux x86_64', '6.0.0'];

// Reduced user-agent, as Chrome itself sends it: major version only, no
// "HeadlessChrome", platform of the machine actually running the browser.
const USER_AGENT = `Mozilla/5.0 (${OS[0]}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${MAJOR}.0.0.0 Safari/537.36`;
const HEADERS = { 'Accept-Language': 'en-US,en;q=0.9' };

/** Client-hint values matching USER_AGENT, for non-browser HTTP checkers. */
const CLIENT_HINTS = {
  'sec-ch-ua': `"Chromium";v="${MAJOR}", "Not)A;Brand";v="24"`,
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': `"${OS[1]}"`,
};

// TLS errors are ignored by default because staging and preview sites often
// use self-signed certificates; `strictTls` (Settings → per run) enforces them.
// bypassCSP: the stabiliser injects <style> rules (freeze animations, hide
// sticky bars, render content-visibility sections). A strict site CSP
// (validation: www.gov.uk, style-src 'self') blocked them and failed the
// capture outright. Test browsers routinely bypass the page's CSP; the page
// still renders the same, and nothing here is persisted.
const contextOptions = (opts = {}) => ({ userAgent: USER_AGENT, locale: 'en-US', extraHTTPHeaders: { ...HEADERS }, ignoreHTTPSErrors: !opts.strictTls, bypassCSP: true });
const launchOptions = (options = {}) => underServerPolicy({
  ...options,
  headless: true,
  ignoreDefaultArgs: [...new Set([...(options.ignoreDefaultArgs || []), '--headless'])],
  args: [...new Set([...(options.args || []).filter(arg => !arg.startsWith('--headless')), '--headless=new'])],
});

/**
 * On a QualityLens server the pages come from anyone and the machine is
 * shared, so two things a personal computer does without are added:
 *   QL_EGRESS_PROXY        every connection goes through server/egress-proxy.js,
 *                          loopback included, and WebRTC may not go around it
 *   QL_BROWSER_SANDBOX=1   Chromium's own sandbox stays on
 * Without those variables the options are returned untouched.
 */
function underServerPolicy(options, env = process.env) {
  const egress = env.QL_EGRESS_PROXY;
  const sandbox = env.QL_BROWSER_SANDBOX === '1';
  if (!egress && !sandbox) return options;
  let args = [...(options.args || [])];
  const out = { ...options };
  if (sandbox) {
    args = args.filter((a) => !/^--(no-sandbox|disable-setuid-sandbox)$/.test(a));
    out.chromiumSandbox = true;
  }
  if (egress) {
    args = args.filter((a) => !/^--(proxy-|no-proxy)/.test(a));
    args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic');
    out.proxy = { server: egress, bypass: '<-loopback>' };
  }
  return { ...out, args: [...new Set(args)] };
}

// ── Site headers ────────────────────────────────────────────────────────────
// Extra request headers for the site under test only (an allowlist token a
// CDN or bot manager checks, a preview-environment key). Passed by the
// dashboard per run in QL_SITE_HEADERS, never written to setups or reports,
// and never sent to any other host: third-party scripts and CDNs on the page
// do not see them.
const FORBIDDEN_HEADER = /^(host|content-length|connection|transfer-encoding|upgrade|keep-alive|te|trailer|proxy-.*)$/i;

function siteHeaders(env = process.env) {
  let parsed;
  try { parsed = JSON.parse(env.QL_SITE_HEADERS || 'null'); } catch (_) { return { headers: {}, hosts: [] }; }
  if (!parsed || typeof parsed !== 'object') return { headers: {}, hosts: [] };
  const headers = {};
  for (const [name, value] of Object.entries(parsed.headers || {})) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(name) || FORBIDDEN_HEADER.test(name)) continue;
    if (typeof value !== 'string' || /[\r\n\0]/.test(value) || value.length > 4096) continue;
    headers[name] = value;
  }
  const hosts = [...new Set((parsed.hosts || []).map((h) => String(h).toLowerCase()).filter(Boolean))];
  return { headers, hosts };
}

/** Site headers that apply to one URL ({} for every other host). */
function siteHeadersFor(url, env = process.env) {
  const { headers, hosts } = siteHeaders(env);
  if (!Object.keys(headers).length) return {};
  try { return hosts.includes(new URL(url).hostname.toLowerCase()) ? headers : {}; } catch (_) { return {}; }
}

// ── Consistent identity in the browser ──────────────────────────────────────
// Playwright's userAgent option changes the User-Agent string only; Chrome
// still announces "HeadlessChrome" and its real version in the sec-ch-ua
// client hints and navigator.userAgentData. Bot managers read the mismatch
// as automation. Setting the override with matching metadata per page fixes
// both. Measured 2026-11-27 with Chromium 149.
const identified = new WeakMap();

function alignVersion(ua) {
  return String(ua || USER_AGENT).replace(/HeadlessChrome\//, 'Chrome/').replace(/Chrome\/[\d.]+/, `Chrome/${MAJOR}.0.0.0`);
}

function identify(page, ua) {
  if (identified.has(page)) return identified.get(page);
  const job = (async () => {
    const context = page.context();
    const browser = context.browser();
    if (browser && browser.browserType().name() !== 'chromium') return;
    const full = (browser && browser.version()) || FULL_VERSION;
    const major = full.split('.')[0];
    const agent = alignVersion(ua).replace(/Chrome\/\d+\.0\.0\.0/, `Chrome/${major}.0.0.0`);
    const mobile = /Mobile|Android/.test(agent);
    const session = await context.newCDPSession(page);
    // The session stays open for the page's life: closing it drops the override.
    await session.send('Network.setUserAgentOverride', {
      userAgent: agent,
      acceptLanguage: HEADERS['Accept-Language'],
      platform: mobile ? 'Linux armv81' : OS[2],
      userAgentMetadata: {
        brands: [{ brand: 'Chromium', version: major }, { brand: 'Not)A;Brand', version: '24' }],
        fullVersionList: [{ brand: 'Chromium', version: full }, { brand: 'Not)A;Brand', version: '24.0.0.0' }],
        fullVersion: full,
        platform: mobile ? 'Android' : OS[1],
        platformVersion: mobile ? '13.0.0' : OS[3],
        architecture: mobile ? '' : 'x86',
        bitness: mobile ? '' : '64',
        model: '',
        mobile,
      },
    });
  })().catch(() => { /* identity is best effort; the capture still runs */ });
  identified.set(page, job);
  return job;
}

/**
 * Apply the identity to every page of a context (new tabs and popups too)
 * and route the site headers to the site's own hosts. Call right after
 * creating the context, before the first page navigates.
 * @param {import('playwright').BrowserContext} context
 * @param {{userAgent?: string}} [opts] a device's user-agent, when emulating one
 */
async function prepareContext(context, opts = {}) {
  if (!context || context.__qlPrepared) return context;
  context.__qlPrepared = true;
  const ua = opts.userAgent || USER_AGENT;
  const newPage = context.newPage.bind(context);
  context.newPage = async (...args) => { const page = await newPage(...args); await identify(page, ua); return page; };
  context.on('page', (page) => { identify(page, ua); });
  await Promise.all(context.pages().map((page) => identify(page, ua)));

  const { headers, hosts } = siteHeaders();
  if (Object.keys(headers).length && hosts.length) {
    const hostSet = new Set(hosts);
    // Routing turns off the HTTP cache for this context; it is installed only
    // when site headers were given.
    await context.route((url) => hostSet.has(url.hostname.toLowerCase()), (route) =>
      route.continue({ headers: { ...route.request().headers(), ...headers } }).catch(() => {}));
  }
  return context;
}

module.exports = { USER_AGENT, HEADERS, CLIENT_HINTS, FULL_VERSION, contextOptions, launchOptions, underServerPolicy, prepareContext, identify, siteHeaders, siteHeadersFor, alignVersion };
