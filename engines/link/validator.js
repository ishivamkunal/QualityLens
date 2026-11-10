'use strict';

/**
 * engines/link/validator.js
 *
 * Server-side link resolution and classification — called by `node cli.js links`
 * after link JSON files are written by the visual engine's collector.
 *
 * Same-origin links were already verified in-browser (collector.js
 * verifyInternalLinks) — those results (browserStatus / browserError /
 * browserFinalUrl) are trusted and skip the server-side fetch.
 *
 * External links are resolved here with proper browser-like headers,
 * TLS-lenient retries for self-signed preview origins, and a Googlebot fallback
 * for WAF/CDN bot walls.
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const log = require('../../utils/logger');

// ── Helpers ─────────────────────────────────────────────────────────────────

const DEFAULT_UA = require('../../utils/browser-profile').USER_AGENT;

const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

const TLS_ERROR_CODES = new Set([
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
]);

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

function hostMatches(host, leakHosts) {
  if (!host || !leakHosts || !leakHosts.length) return false;
  const h = String(host).toLowerCase();
  return leakHosts.some((raw) => {
    const lh = String(raw).toLowerCase().trim().replace(/^\.*/, '');
    if (!lh) return false;
    if (lh.includes('.')) return h === lh || h.endsWith(`.${lh}`);
    const esc = lh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[.-])' + esc).test(h);
  });
}

function buildHeaders(userAgent) {
  const ua = userAgent || DEFAULT_UA;
  const headers = {
    'User-Agent': ua,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  // Browser-like Sec-CH-* and Sec-Fetch-* headers so CDN/WAF bot rules
  // are less likely to 403 (skipped for Googlebot retry).
  if (!/bot|crawler|spider/i.test(ua)) {
    headers['sec-ch-ua'] = '"Chromium";v="122", "Not(A:Brand";v="24", "Google Chrome";v="122"';
    headers['sec-ch-ua-mobile'] = '?0';
    headers['sec-ch-ua-platform'] = '"Windows"';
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
    const req = lib.request(
      target,
      { method, headers, rejectUnauthorized, timeout: timeoutMs || 15000 },
      (res) => {
        res.resume(); // drain
        resolve({ status: res.statusCode, location: res.headers.location || null });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.on('error', (err) => resolve({ error: err.message, code: err.code }));
    req.end();
  });
}

/**
 * Resolve a URL: follow redirects, HEAD→GET fallback, TLS-relax retry,
 * Googlebot retry on bot walls.
 */
async function resolveUrl(urlStr, opts = {}) {
  const userAgent = opts.userAgent || DEFAULT_UA;
  const timeoutMs = opts.timeoutMs || 15000;

  const headers = buildHeaders(userAgent);
  try {
    const origin = new URL(urlStr).origin;
    headers.Referer = origin + '/';
    if (headers['Sec-Fetch-Site']) headers['Sec-Fetch-Site'] = 'same-origin';
  } catch (_) { /* ignore */ }

  let currentUrl = urlStr;
  let redirects = 0;
  let tlsRelaxed = false;
  const MAX_REDIRECTS = 10;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let method = 'HEAD';
    let res = requestOnce(currentUrl, { method, headers, rejectUnauthorized: true, timeoutMs });

    // TLS leniency retry
    res = await res;
    if (res.error && (TLS_ERROR_CODES.has(res.code) || /certificate|altname|self.signed/i.test(res.error || ''))) {
      tlsRelaxed = true;
      res = await requestOnce(currentUrl, { method, headers, rejectUnauthorized: false, timeoutMs });
    }

    // GET fallback when HEAD is not honored
    if (!res.error && [403, 405, 501].includes(res.status)) {
      method = 'GET';
      res = await requestOnce(currentUrl, { method, headers: buildHeaders(userAgent), rejectUnauthorized: !tlsRelaxed, timeoutMs });
    }

    // Still bots-walled (CDN bot detection) — retry as Googlebot
    if (!res.error && res.status === 403 && userAgent !== GOOGLEBOT_UA) {
      res = await requestOnce(currentUrl, { method: 'GET', headers: buildHeaders(GOOGLEBOT_UA), rejectUnauthorized: !tlsRelaxed, timeoutMs });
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

    return { status: res.status, finalUrl: currentUrl, redirects, tlsRelaxed };
  }

  return { status: 310, finalUrl: currentUrl, redirects, tlsRelaxed, detail: 'too-many-redirects' };
}

// ── Classification ──────────────────────────────────────────────────────────

function classify(href, pageHost, httpResult, leakHosts) {
  let host = '';
  try { host = new URL(href).hostname; } catch (_) { /* ignore */ }
  if (!host) return { category: 'skipped', status: null, detail: 'unparseable' };

  // Highest priority: declared env-leak hosts (even on error)
  if (hostMatches(host, leakHosts)) {
    return { category: 'env-leak', status: httpResult && httpResult.status, detail: 'declared leak host' };
  }
  if (httpResult && httpResult.finalUrl) {
    let finalHost = '';
    try { finalHost = new URL(httpResult.finalUrl).hostname; } catch (_) { /* ignore */ }
    if (finalHost && hostMatches(finalHost, leakHosts)) {
      return { category: 'env-leak', status: httpResult.status, detail: 'redirects to leak host' };
    }
  }

  if (httpResult && httpResult.error) {
    return { category: 'broken', status: null, detail: httpResult.error };
  }

  const status = httpResult ? httpResult.status : null;

  if ([401, 403, 429].includes(status)) {
    if (registrableDomain(host) !== registrableDomain(pageHost)) {
      return { category: 'external', status, detail: `external, not verified (HTTP ${status})` };
    }
    return { category: 'blocked', status, detail: 'access-restricted' };
  }
  if (status && status >= 400) {
    return { category: 'broken', status, detail: `HTTP ${status}` };
  }

  if (registrableDomain(host) !== registrableDomain(pageHost)) {
    return { category: 'external', status, detail: 'external domain' };
  }

  let finalHost = host;
  if (httpResult && httpResult.finalUrl) {
    try { finalHost = new URL(httpResult.finalUrl).hostname; } catch (_) { /* ignore */ }
  }
  if (finalHost !== pageHost && registrableDomain(finalHost) === registrableDomain(pageHost)) {
    return { category: 'env-leak', status, detail: `internal host changed to ${finalHost}` };
  }

  if (httpResult && httpResult.redirects > 0) {
    return { category: 'redirect', status, detail: `${httpResult.redirects} redirect(s)` };
  }
  return { category: 'ok', status, detail: 'ok' };
}

// ── Main validation ────────────────────────────────────────────────────────

async function validateLinks(linkDataDir, opts = {}) {
  const leakHosts = opts.leakHosts || [];
  const outputPath = opts.outputPath || '';

  // Read all per-page link JSON files
  let allLinks = [];
  if (fs.existsSync(linkDataDir)) {
    const files = fs.readdirSync(linkDataDir).filter(f => f.endsWith('.json'));
    for (const file of files) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(linkDataDir, file), 'utf8'));
        allLinks.push(data);
      } catch (_) { /* skip corrupt */ }
    }
  }

  if (!allLinks.length) {
    log.warn('No link data found in ' + linkDataDir);
    return { pages: [], summary: {}, resultsPath: '' };
  }

  // Gather external URLs that need server-side resolution.
  // Same-origin links with browser-verified results (browserStatus/browserError)
  // are trusted and skip the server fetch — they were already checked inside the
  // authenticated browser context, beating CDN bot protection.
  const externalUrls = new Set();
  const inBrowserResults = new Map();
  const pageHosts = new Map();

  for (const page of allLinks) {
    let pageHost = '';
    try { pageHost = new URL(page.pageUrl).hostname; } catch (_) { /* ignore */ }
    pageHosts.set(page.pageUrl, pageHost);

    if (!Array.isArray(page.links)) continue;
    for (const link of page.links) {
      if (!link.href) continue;

      // If the link was verified in-browser, trust that result
      if (link.verifiedInBrowser && typeof link.browserStatus === 'number') {
        inBrowserResults.set(link.href, {
          status: link.browserStatus,
          finalUrl: link.browserFinalUrl || link.href,
          redirects: 0,
          tlsRelaxed: false,
        });
        continue;
      }
      if (link.verifiedInBrowser && link.browserError) {
        inBrowserResults.set(link.href, {
          error: link.browserError,
          finalUrl: link.href,
          redirects: 0,
          tlsRelaxed: false,
        });
        continue;
      }

      // Transient 5xx from in-browser — re-verify server-side
      if (link.verifiedInBrowser && [502, 503, 504].includes(link.browserStatus)) {
        externalUrls.add(link.href);
        continue;
      }

      // External link — resolve server-side
      let linkHost = '';
      try { linkHost = new URL(link.href).hostname; } catch (_) { /* ignore */ }
      if (linkHost && registrableDomain(linkHost) !== registrableDomain(pageHost)) {
        externalUrls.add(link.href);
      } else if (!link.verifiedInBrowser) {
        // Same-origin but never verified (shouldn't happen, but handle gracefully)
        externalUrls.add(link.href);
      }
    }
  }

  // Resolve external URLs in parallel with concurrency
  log.info(`Validating ${externalUrls.size} external links (${inBrowserResults.size} handled in-browser)...`);
  const results = new Map(inBrowserResults);
  const urls = Array.from(externalUrls);
  let done = 0;

  const workers = [];
  const concurrency = Math.min(8, urls.length || 1);
  const pool = urls.slice();
  let idx = 0;

  for (let w = 0; w < concurrency; w++) {
    workers.push((async () => {
      while (idx < pool.length) {
        const href = pool[idx];
        idx += 1;
        try {
          results.set(href, await resolveUrl(href));
        } catch (e) {
          results.set(href, { error: e.message, finalUrl: href, redirects: 0, tlsRelaxed: false });
        }
        done++;
        if (done % 50 === 0) log.info(`  ...${done}/${pool.length} resolved`);
      }
    })());
  }
  await Promise.all(workers);

  // Classify each link across all pages
  const pageResults = [];
  for (const page of allLinks) {
    const pageHost = pageHosts.get(page.pageUrl) || '';
    const classified = [];
    if (Array.isArray(page.links)) {
      for (const link of page.links) {
        const httpResult = results.get(link.href) || { error: 'unresolved' };
        const cls = classify(link.href, pageHost, httpResult, leakHosts);
        classified.push({ ...link, ...cls });
      }
    }
    pageResults.push({ pageUrl: page.pageUrl, links: classified });
  }

  // Build summary
  const summary = { ok: 0, broken: 0, blocked: 0, external: 0, redirect: 0, 'env-leak': 0, skipped: 0 };
  for (const page of pageResults) {
    for (const link of page.links) {
      const cat = link.category || 'ok';
      summary[cat] = (summary[cat] || 0) + 1;
    }
  }

  // Write results JSON
  let resultsPath = '';
  if (outputPath) {
    const output = { summary, pages: pageResults, validatedAt: new Date().toISOString() };
    fs.writeFileSync(outputPath, JSON.stringify(output, null, 2), 'utf8');
    resultsPath = outputPath;
  }

  return { summary, pages: pageResults, resultsPath };
}

module.exports = { validateLinks, classify, resolveUrl, hostMatches, registrableDomain };
