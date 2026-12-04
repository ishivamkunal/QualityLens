'use strict';

/**
 * engines/link/validator.js
 *
 * Server-side link resolution and classification — run by `node cli.js links`
 * after the scan runner has written one link file per page × viewport.
 *
 * Same-origin links were already verified inside the authenticated browser
 * (collector.verifyInternalLinks), which beats CDN bot protection; those
 * results are trusted. Everything else is resolved here with browser-like
 * headers, HEAD→GET fallback, TLS-lenient retries for self-signed preview
 * origins, and a crawler-UA retry for bot walls.
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const log = require('../../utils/logger');

const browserProfile = require('../../utils/browser-profile');
const DEFAULT_UA = browserProfile.USER_AGENT;
const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

const TLS_ERROR_CODES = new Set([
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
]);

const TRANSIENT_ERRORS = /timeout|ECONNRESET|socket hang up|EAI_AGAIN|ETIMEDOUT|EPIPE/i;
const TRANSIENT_STATUS = new Set([502, 503, 504]);

/** "Alive but guarded": bot protection, rate limits, LinkedIn's 999. */
const GUARDED_STATUS = new Set([401, 403, 429, 999]);

const CC_SLD = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'me']);

/** Host labels that mark a non-production environment. */
const ENV_TOKENS = ['stage', 'staging', 'stg', 'dev', 'develop', 'development', 'qa', 'uat', 'test', 'testing', 'preprod', 'pre-prod', 'preview', 'sandbox', 'sbx', 'integration', 'localhost'];

/** Platform origins that only ever host unreleased builds. */
const PLATFORM_HOSTS = /(\.acquia-sites\.com|\.pantheonsite\.io|\.azurewebsites\.net|\.herokuapp\.com|\.netlify\.app|\.vercel\.app|\.amplifyapp\.com|\.web\.app|\.ngrok(-free)?\.(io|app)|\.wpengine\.com|\.kinsta\.cloud|\.cloudwaysapps\.com)$/i;

function registrableDomain(host) {
  if (!host) return '';
  const parts = String(host).toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  const last = parts[parts.length - 1];
  const secondLast = parts[parts.length - 2];
  if (last.length === 2 && CC_SLD.has(secondLast)) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

/**
 * A dotted entry matches that host or any sub-domain. A bare token (uat,
 * test-) matches only on a host-label boundary, so the "uat" buried inside
 * "evaluation.com" is not a false positive.
 */
function hostMatches(host, leakHosts) {
  if (!host || !leakHosts || !leakHosts.length) return false;
  const h = String(host).toLowerCase();
  return leakHosts.some((raw) => {
    const lh = String(raw).toLowerCase().trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\.*/, '');
    if (!lh) return false;
    if (lh.includes('.')) return h === lh || h.endsWith(`.${lh}`);
    const esc = lh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[.-])' + esc).test(h);
  });
}

/** The environment token carried by a host, or '' for a production-looking one. */
function environmentToken(host) {
  const h = String(host || '').toLowerCase();
  if (!h) return '';
  if (PLATFORM_HOSTS.test(h)) return 'platform origin';
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return 'private address';
  const labels = h.split('.').slice(0, -1).join('.').split(/[.-]/);
  return ENV_TOKENS.find((token) => labels.includes(token)) || '';
}

function buildHeaders(userAgent) {
  const ua = userAgent || DEFAULT_UA;
  const headers = {
    'User-Agent': ua,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  // Client hints matching the user-agent (same version and platform as the
  // capture browser); a mismatch reads as automation to bot managers.
  if (!/bot|crawler|spider/i.test(ua)) {
    Object.assign(headers, browserProfile.CLIENT_HINTS);
    headers['Sec-Fetch-Dest'] = 'document';
    headers['Sec-Fetch-Mode'] = 'navigate';
    headers['Sec-Fetch-Site'] = 'none';
    headers['Upgrade-Insecure-Requests'] = '1';
  }
  return headers;
}

function requestOnce(urlStr, { method, headers, rejectUnauthorized, timeoutMs }) {
  return new Promise((resolve) => {
    let target;
    try { target = new URL(urlStr); }
    catch (_) { resolve({ error: 'invalid-url' }); return; }
    const lib = target.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    const req = lib.request(
      target,
      { method, headers, rejectUnauthorized, timeout: timeoutMs || 15000 },
      (res) => {
        done({
          status: res.statusCode,
          location: res.headers.location || null,
          contentType: res.headers['content-type'] || '',
        });
        // The verdict needs headers only; never download the body.
        res.destroy();
      },
    );
    req.on('timeout', () => { req.destroy(); done({ error: 'timeout' }); });
    req.on('error', (err) => done({ error: err.message, code: err.code }));
    req.end();
  });
}

/**
 * Resolve a URL: follow redirects, HEAD→GET fallback, TLS-relax retry,
 * crawler-UA retry on bot walls, one retry for transient failures.
 */
async function resolveUrl(urlStr, opts = {}) {
  const userAgent = opts.userAgent || DEFAULT_UA;
  const timeoutMs = opts.timeoutMs || 15000;

  let authOrigin = '';
  try { authOrigin = new URL(urlStr).origin; } catch (_) { /* invalid; requestOnce reports it */ }

  let currentUrl = urlStr;
  let redirects = 0;
  let tlsRelaxed = false;
  const MAX_REDIRECTS = 10;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    // Headers per hop: credentials and site headers belong to their own host
    // and are never carried across a redirect to another one.
    const headers = buildHeaders(userAgent);
    let hopOrigin = '';
    try {
      const target = new URL(currentUrl);
      hopOrigin = target.origin;
      headers.Referer = target.origin + '/';
      if (headers['Sec-Fetch-Site']) headers['Sec-Fetch-Site'] = 'same-origin';
    } catch (_) { /* ignore */ }
    if (!tlsRelaxed) Object.assign(headers, browserProfile.siteHeadersFor(currentUrl));
    if (opts.authorization && hopOrigin === authOrigin && !tlsRelaxed) headers.Authorization = opts.authorization;
    let method = opts.method || 'HEAD';
    let res = await requestOnce(currentUrl, { method, headers, rejectUnauthorized: !tlsRelaxed, timeoutMs });

    // Self-signed / mismatched certificates on preview origins: retry without
    // verification, unless the run asked for strict certificates. Credentials
    // are never sent over an unverified connection.
    if (!opts.strictTls && res.error && (TLS_ERROR_CODES.has(res.code) || /certificate|altname|self.signed/i.test(res.error || ''))) {
      tlsRelaxed = true;
      delete headers.Authorization;
      for (const name of Object.keys(browserProfile.siteHeadersFor(currentUrl))) delete headers[name];
      res = await requestOnce(currentUrl, { method, headers, rejectUnauthorized: false, timeoutMs });
    }

    // One retry for a transient network failure or gateway status.
    if ((res.error && TRANSIENT_ERRORS.test(res.error)) || TRANSIENT_STATUS.has(res.status)) {
      await new Promise((r) => setTimeout(r, 700));
      method = 'GET';
      res = await requestOnce(currentUrl, { method, headers, rejectUnauthorized: !tlsRelaxed, timeoutMs });
    }

    // HEAD is not honoured everywhere.
    if (!res.error && method === 'HEAD' && [400, 403, 404, 405, 501].includes(res.status)) {
      method = 'GET';
      res = await requestOnce(currentUrl, { method, headers, rejectUnauthorized: !tlsRelaxed, timeoutMs });
    }

    // Still bot-walled — retry as a well-known crawler.
    if (!res.error && res.status === 403 && userAgent !== GOOGLEBOT_UA) {
      const retry = await requestOnce(currentUrl, { method: 'GET', headers: buildHeaders(GOOGLEBOT_UA), rejectUnauthorized: !tlsRelaxed, timeoutMs });
      if (!retry.error && retry.status < 400) res = retry;
    }

    if (res.error) {
      return { error: res.error, finalUrl: currentUrl, redirects, tlsRelaxed };
    }

    if (res.status >= 300 && res.status < 400 && res.location) {
      try { currentUrl = new URL(res.location, currentUrl).href; }
      catch (_) { return { status: res.status, finalUrl: currentUrl, redirects, tlsRelaxed }; }
      redirects += 1;
      continue;
    }

    return { status: res.status, finalUrl: currentUrl, redirects, tlsRelaxed, contentType: res.contentType || '' };
  }

  return { status: 310, finalUrl: currentUrl, redirects, tlsRelaxed, detail: 'too-many-redirects' };
}

// ── Classification ──────────────────────────────────────────────────────────

/**
 * Order is deliberate:
 *   skipped → env-leak (declared host) → broken (network) → blocked / guarded
 *   → broken (HTTP >= 400) → external → env-leak (environment host on a
 *   production page) → redirect → ok
 */
function classify(href, pageHost, httpResult, leakHosts) {
  let host = '';
  try { host = new URL(href).hostname; } catch (_) { /* ignore */ }
  if (!host) return { category: 'skipped', status: null, detail: 'unparseable' };

  const status = httpResult && typeof httpResult.status === 'number' ? httpResult.status : null;
  let finalHost = host;
  if (httpResult && httpResult.finalUrl) {
    try { finalHost = new URL(httpResult.finalUrl).hostname; } catch (_) { /* ignore */ }
  }

  // Highest priority: hosts the user declared as leaks (even when unreachable).
  if (hostMatches(host, leakHosts)) {
    return { category: 'env-leak', status, detail: 'declared leak host' };
  }
  if (finalHost !== host && hostMatches(finalHost, leakHosts)) {
    return { category: 'env-leak', status, detail: 'redirects to a declared leak host' };
  }

  const sameSite = registrableDomain(host) === registrableDomain(pageHost);

  if (httpResult && httpResult.error) {
    if (!sameSite && TRANSIENT_ERRORS.test(httpResult.error)) {
      return { category: 'external', status: null, detail: `external, not verified (${httpResult.error})` };
    }
    return { category: 'broken', status: null, detail: httpResult.error };
  }

  if (GUARDED_STATUS.has(status)) {
    if (!sameSite) return { category: 'external', status, detail: `external, not verified (HTTP ${status})` };
    return { category: 'blocked', status, detail: 'access-restricted' };
  }
  if (status && status >= 400) {
    return { category: 'broken', status, detail: `HTTP ${status}` };
  }

  // A production page linking to a non-production build of the same site.
  const pageEnv = environmentToken(pageHost);
  const linkEnv = environmentToken(host) || (finalHost !== host ? environmentToken(finalHost) : '');
  if (linkEnv && !pageEnv && (sameSite || linkEnv === 'platform origin' || linkEnv === 'private address')) {
    return { category: 'env-leak', status, detail: `points to a non-production host (${linkEnv})` };
  }

  if (!sameSite) {
    return { category: 'external', status, detail: 'external domain' };
  }

  if (httpResult && httpResult.redirects > 0) {
    return { category: 'redirect', status, detail: `${httpResult.redirects} redirect(s)` };
  }
  if (finalHost !== host) {
    return { category: 'redirect', status, detail: `redirects to ${finalHost}` };
  }
  return { category: 'ok', status, detail: 'ok' };
}

// ── Multi-device merge ──────────────────────────────────────────────────────

/**
 * The scan runner writes one file per page × viewport. Fold them into one
 * record per page, deduped by destination AND text, and tag each link with
 * the device(s) it appeared on so the report can show "mobile only".
 */
function mergePageFiles(files) {
  const pages = new Map();
  for (const data of files) {
    if (!data || !Array.isArray(data.links)) continue;
    const key = data.pageLabel || data.requestedUrl || data.pageUrl;
    if (!pages.has(key)) {
      pages.set(key, {
        pageUrl: data.requestedUrl || data.pageUrl,
        finalUrl: data.pageUrl,
        pageLabel: data.pageLabel || '',
        devices: [],
        links: new Map(),
      });
    }
    const page = pages.get(key);
    const device = data.viewport || 'desktop';
    if (!page.devices.includes(device)) page.devices.push(device);
    for (const link of data.links) {
      if (!link || !link.href) continue;
      const linkKey = link.href + '\n' + (link.text || '');
      const existing = page.links.get(linkKey);
      if (existing) {
        if (!existing.devices.includes(device)) existing.devices.push(device);
        existing.count = Math.max(existing.count || 1, link.count || 1);
        // Keep whichever copy carries in-browser evidence.
        if (!existing.verifiedInBrowser && link.verifiedInBrowser) Object.assign(existing, link, { devices: existing.devices });
      } else {
        page.links.set(linkKey, { ...link, devices: [device] });
      }
    }
  }
  return Array.from(pages.values()).map((page) => ({
    pageUrl: page.pageUrl,
    finalUrl: page.finalUrl,
    pageLabel: page.pageLabel,
    devices: page.devices,
    links: Array.from(page.links.values()).map((link) => ({
      ...link,
      deviceScope: link.devices.length === page.devices.length ? 'all' : link.devices.join(' + ') + ' only',
    })),
  }));
}

function readLinkFiles(linkDataDir) {
  const files = [];
  if (!fs.existsSync(linkDataDir)) return files;
  for (const file of fs.readdirSync(linkDataDir).filter((f) => f.endsWith('.json')).sort()) {
    try { files.push(JSON.parse(fs.readFileSync(path.join(linkDataDir, file), 'utf8'))); }
    catch (_) { /* skip corrupt */ }
  }
  return files;
}

// ── Main validation ────────────────────────────────────────────────────────

async function validateLinks(linkDataDir, opts = {}) {
  const leakHosts = opts.leakHosts || [];
  const outputPath = opts.outputPath || '';
  const emptySummary = { ok: 0, broken: 0, blocked: 0, external: 0, redirect: 0, 'env-leak': 0, skipped: 0 };

  const allPages = mergePageFiles(readLinkFiles(linkDataDir));
  if (!allPages.length) {
    log.warn('No link data found in ' + linkDataDir);
    return { pages: [], summary: emptySummary, resultsPath: '' };
  }

  // Trust in-browser evidence for one URL everywhere it appears. A transient
  // gateway status from the browser is re-verified here instead.
  const results = new Map();
  const toResolve = new Set();

  for (const page of allPages) {
    for (const link of page.links) {
      if (results.has(link.href)) continue;
      if (link.verifiedInBrowser && typeof link.browserStatus === 'number' && !TRANSIENT_STATUS.has(link.browserStatus)) {
        results.set(link.href, {
          status: link.browserStatus,
          finalUrl: link.browserFinalUrl || link.href,
          redirects: link.browserFinalUrl && link.browserFinalUrl.split('#')[0] !== link.href ? 1 : 0,
          tlsRelaxed: false,
          inBrowser: true,
        });
      }
    }
  }
  for (const page of allPages) {
    for (const link of page.links) {
      if (!results.has(link.href)) toResolve.add(link.href);
    }
  }

  log.info(`Validating ${toResolve.size} link(s) server-side (${results.size} already verified in-browser)...`);
  const pool = Array.from(toResolve);
  const authorization = opts.authorization || '';
  const authHosts = new Set((opts.authHosts || []).map((h) => String(h).toLowerCase()));
  let idx = 0;
  let done = 0;
  const worker = async () => {
    while (idx < pool.length) {
      if (opts.isCancelled && opts.isCancelled()) return;
      const href = pool[idx];
      idx += 1;
      let host = '';
      try { host = new URL(href).hostname.toLowerCase(); } catch (_) { /* ignore */ }
      try {
        // Credentials go only to the hosts they belong to.
        results.set(href, await resolveUrl(href, { authorization: authHosts.has(host) ? authorization : '', strictTls: opts.strictTls === true }));
      } catch (e) {
        results.set(href, { error: e.message, finalUrl: href, redirects: 0, tlsRelaxed: false });
      }
      done += 1;
      if (done % 50 === 0) log.info(`  ...${done}/${pool.length} resolved`);
    }
  };
  await Promise.all(new Array(Math.min(8, pool.length || 1)).fill(0).map(worker));

  const pageResults = allPages.map((page) => {
    let pageHost = '';
    try { pageHost = new URL(page.finalUrl || page.pageUrl).hostname; } catch (_) { /* ignore */ }
    const links = page.links.map((link) => {
      const httpResult = results.get(link.href) || { error: 'unresolved' };
      const cls = classify(link.href, pageHost, httpResult, leakHosts);
      return {
        ...link,
        ...cls,
        finalUrl: httpResult.finalUrl || link.href,
        tlsRelaxed: !!httpResult.tlsRelaxed,
        verifiedInBrowser: !!httpResult.inBrowser,
      };
    });
    return { pageUrl: page.pageUrl, pageLabel: page.pageLabel, pageHost, devices: page.devices, links };
  });

  const summary = { ...emptySummary };
  for (const page of pageResults) {
    for (const link of page.links) {
      const cat = link.category || 'ok';
      summary[cat] = (summary[cat] || 0) + 1;
    }
  }

  let resultsPath = '';
  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify({ summary, pages: pageResults, validatedAt: new Date().toISOString() }, null, 2), 'utf8');
    resultsPath = outputPath;
  }

  return { summary, pages: pageResults, resultsPath };
}

module.exports = {
  validateLinks,
  classify,
  resolveUrl,
  hostMatches,
  registrableDomain,
  environmentToken,
  mergePageFiles,
  GUARDED_STATUS,
};
