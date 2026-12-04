'use strict';

const http = require('http');
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const browserProfile = require('../../utils/browser-profile');

/**
 * engines/link/sitemap.js
 *
 * Fetch and parse sitemaps (XML, HTML, plain-text) and return a clean,
 * de-duplicated list of page URLs. Document URLs (.pdf, .docx, ...) are
 * excluded by default.
 *
 * Supports: <urlset>, <sitemapindex> recursion, gzipped/brotli sitemaps,
 * auto-probing of common paths from a bare site root, TLS-lenient retries
 * for self-signed preview origins, and Basic Auth for Shield-protected stages.
 */

const DEFAULT_UA = browserProfile.USER_AGENT;

const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

const DEFAULT_DOC_EXTENSIONS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip'];

const COMMON_SITEMAP_PATHS = [
  '/sitemap.xml',
  '/sitemap_index.xml',
  '/sitemap-index.xml',
  '/sitemap.xml.gz',
];

const TLS_ERROR_CODES = new Set([
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
]);

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_CHILD_SITEMAPS = 50;

function buildHeaders(auth, userAgent) {
  const ua = userAgent || DEFAULT_UA;
  const isBot = /bot|crawler|spider/i.test(ua);
  const headers = {
    'User-Agent': ua,
    Accept: 'application/xml,text/xml,application/xhtml+xml,text/html;q=0.9,*/*;q=0.8',
    'Accept-Encoding': 'gzip, deflate, br',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  if (!isBot) {
    headers['sec-ch-ua'] = '"Chromium";v="122", "Not(A:Brand";v="24", "Google Chrome";v="122"';
    headers['sec-ch-ua-mobile'] = '?0';
    headers['sec-ch-ua-platform'] = '"Windows"';
    headers['Sec-Fetch-Dest'] = 'document';
    headers['Sec-Fetch-Mode'] = 'navigate';
    headers['Sec-Fetch-Site'] = 'none';
    headers['Sec-Fetch-User'] = '?1';
    headers['Upgrade-Insecure-Requests'] = '1';
  }
  if (auth && auth.username) {
    const token = Buffer.from(`${auth.username}:${auth.password || ''}`).toString('base64');
    headers.Authorization = `Basic ${token}`;
  }
  return headers;
}

function requestBody(urlStr, { headers, rejectUnauthorized, timeoutMs }) {
  return new Promise((resolve) => {
    let target;
    try { target = new URL(urlStr); }
    catch (_) { resolve({ error: 'invalid-url' }); return; }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(
      target,
      { method: 'GET', headers, rejectUnauthorized, timeout: timeoutMs || 15000 },
      (res) => {
        const status = res.statusCode;
        const location = res.headers.location || null;
        if (status >= 300 && status < 400 && location) {
          res.resume();
          resolve({ status, location, body: '' });
          return;
        }
        const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
        const isGzUrl = /\.gz($|\?)/i.test(urlStr);
        const chunks = [];
        let total = 0;
        let aborted = false;
        res.on('data', (chunk) => {
          if (aborted) return;
          total += chunk.length;
          if (total > MAX_BYTES) {
            aborted = true;
            req.destroy();
            resolve({ error: 'sitemap-too-large' });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (aborted) return;
          let buf = Buffer.concat(chunks);
          try {
            if (encoding === 'br') buf = zlib.brotliDecompressSync(buf);
            else if (encoding === 'gzip' || (isGzUrl && encoding !== 'deflate')) buf = zlib.gunzipSync(buf);
            else if (encoding === 'deflate') buf = zlib.inflateSync(buf);
          } catch (_) { /* not compressed */ }
          resolve({ status, location, body: buf.toString('utf8') });
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ error: 'timeout' }); });
    req.on('error', (err) => resolve({ error: err.message, code: err.code }));
    req.end();
  });
}

async function fetchFollow(urlStr, opts = {}) {
  const timeoutMs = opts.timeoutMs || 15000;
  // Credentials belong to the origin the user asked about, not to any origin
  // a redirect or a sitemap index happens to point at. A different port is a
  // different service even when the hostname is the same.
  let authOrigin = '';
  try { authOrigin = new URL(urlStr).origin; } catch (_) { /* invalid URL is reported below */ }
  let currentUrl = urlStr;

  for (let hop = 0; hop <= 10; hop += 1) {
    // Rebuild headers per hop so nothing crosses to another origin and nothing
    // survives into the certificate-lenient retry.
    const headers = buildHeaders(null, opts.userAgent);
    try {
      const target = new URL(currentUrl);
      headers.Referer = target.origin + '/';
      if (headers['Sec-Fetch-Site']) headers['Sec-Fetch-Site'] = 'same-origin';
      if (opts.auth && opts.auth.username && target.origin === authOrigin) {
        const token = Buffer.from(`${opts.auth.username}:${opts.auth.password || ''}`).toString('base64');
        headers.Authorization = `Basic ${token}`;
      }
    } catch (_) { /* ignore */ }
    let res = await requestBody(currentUrl, { headers, rejectUnauthorized: true, timeoutMs });
    if (res.error && res.code && TLS_ERROR_CODES.has(res.code)) {
      delete headers.Authorization;
      res = await requestBody(currentUrl, { headers, rejectUnauthorized: false, timeoutMs });
    }
    if (res.error) return { error: res.error, code: res.code, finalUrl: currentUrl };

    if (res.status >= 300 && res.status < 400 && res.location) {
      try { currentUrl = new URL(res.location, currentUrl).href; }
      catch (_) { return { error: 'bad-redirect', finalUrl: currentUrl }; }
      continue;
    }
    return { status: res.status, finalUrl: currentUrl, body: res.body || '' };
  }
  return { error: 'too-many-redirects', finalUrl: currentUrl };
}

function decodeXmlEntities(str) {
  return String(str)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      try { return String.fromCharCode(parseInt(n, 10)); } catch (_) { return ''; }
    });
}

function extractLocs(xml) {
  const out = [];
  const re = /<loc\b[^>]*>([\s\S]*?)<\/loc>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const val = decodeXmlEntities(m[1].trim());
    if (val) out.push(val);
  }
  return out;
}

const NON_PAGE_URL_RE = /(sitemaps\.org\/schemas|w3\.org\/|\.xsl($|\?)|\.xml(\.gz)?($|\?)|\/schemas\/sitemap|google\.com\/schemas|drupal\.org)/i;

function extractAnchors(html) {
  const out = [];
  const re = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const v = decodeXmlEntities(m[1].trim());
    if (/^https?:\/\//i.test(v)) out.push(v);
  }
  return out;
}

function extractGenericUrls(text) {
  const out = [];
  const re = /https?:\/\/[^\s"'<>)\]}]+/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    out.push(decodeXmlEntities(m[0].replace(/[.,;]+$/, '')));
  }
  return out;
}

function harvestPageUrls(body) {
  const locs = extractLocs(body);
  if (locs.length) return { urls: locs, method: 'loc' };
  const anchors = extractAnchors(body).filter((u) => !NON_PAGE_URL_RE.test(u));
  if (anchors.length) return { urls: anchors, method: 'anchor' };
  const generic = extractGenericUrls(body).filter((u) => !NON_PAGE_URL_RE.test(u));
  return { urls: generic, method: 'generic' };
}

function registrableDomain(host) {
  if (!host) return '';
  const parts = String(host).toLowerCase().replace(/\.$/, '').split('.');
  if (parts.length <= 2) return parts.join('.');
  const ccSld = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'me']);
  const last = parts[parts.length - 1];
  const secondLast = parts[parts.length - 2];
  if (last.length === 2 && ccSld.has(secondLast)) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

function sameSiteFilter(urls, sourceUrl) {
  let base;
  try { base = registrableDomain(new URL(sourceUrl).hostname); } catch (_) { return urls; }
  if (!base) return urls;
  return urls.filter((u) => {
    try { return registrableDomain(new URL(u).hostname) === base; } catch (_) { return false; }
  });
}

function isSitemapIndex(xml) {
  return /<sitemapindex[\s>]/i.test(xml);
}

function urlExtension(urlStr) {
  try {
    const p = new URL(urlStr).pathname;
    const base = p.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
  } catch (_) { return ''; }
}

function matchesDocExtension(urlStr, extSet) {
  let seg = '';
  try {
    const p = new URL(urlStr).pathname.replace(/\/+$/, '');
    seg = (p.split('/').pop() || '').toLowerCase();
  } catch (_) { return false; }
  if (!seg) return false;
  for (const e of extSet) {
    if (seg.endsWith('.' + e) || seg.endsWith('_' + e)) return true;
  }
  return false;
}

function filterUrls(rawUrls, { excludeExtensions } = {}) {
  const exts = (excludeExtensions && excludeExtensions.length ? excludeExtensions : DEFAULT_DOC_EXTENSIONS)
    .map((e) => String(e).toLowerCase().replace(/^\./, '').trim())
    .filter(Boolean);
  const extSet = new Set(exts);

  const seen = new Set();
  const urls = [];
  let excludedDocs = 0;
  let duplicates = 0;
  let skipped = 0;

  for (const raw of rawUrls) {
    const u = String(raw || '').trim();
    if (!/^https?:\/\//i.test(u)) { skipped += 1; continue; }
    if (matchesDocExtension(u, extSet)) { excludedDocs += 1; continue; }
    let key = u;
    try { const parsed = new URL(u); parsed.hash = ''; key = parsed.href; } catch (_) { /* raw */ }
    if (seen.has(key)) { duplicates += 1; continue; }
    seen.add(key);
    urls.push(u);
  }
  return { urls, excludedDocs, duplicates, skipped };
}

function parseSitemapXml(xml, opts = {}) {
  const body = String(xml || '');
  if (isSitemapIndex(body)) {
    const childSitemaps = extractLocs(body);
    return { isIndex: true, childSitemaps, method: 'loc', ...filterUrls([], opts), urls: [] };
  }
  const harvested = harvestPageUrls(body);
  return { isIndex: false, childSitemaps: [], method: harvested.method, ...filterUrls(harvested.urls, opts) };
}

async function fetchSitemapPlaywright(urlStr, opts = {}) {
  let browser = null;
  try {
    let execPath = undefined;
    try {
      const configPath = require('../../src/utils/project-paths').runtimeConfigPath();
      if (fs.existsSync(configPath)) {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (config.output && config.output.executablePath) {
          execPath = config.output.executablePath;
        }
      }
    } catch (_) {}

    browser = await chromium.launch(browserProfile.launchOptions({
      headless: true,
      executablePath: execPath || undefined,
      channel: execPath ? undefined : 'msedge',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        `--user-agent=${browserProfile.USER_AGENT}`,
      ],
    }));
    const context = await browser.newContext({
      ...browserProfile.contextOptions(),
      ...(opts.auth?.username ? { httpCredentials: {username: opts.auth.username, password: opts.auth.password || '', origin: new URL(urlStr).origin} } : {}),
    });
    await browserProfile.prepareContext(context);

    const page = await context.newPage();
    const response = await page.goto(urlStr, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs || 30000 });
    if (!response) {
      return { error: 'No response received from browser', finalUrl: urlStr };
    }
    const status = response.status();
    const body = await response.text();
    return { status, finalUrl: page.url(), body };
  } catch (e) {
    return { error: e.message, finalUrl: urlStr };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

async function fetchSitemap(inputUrl, opts = {}) {
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const raw = String(inputUrl || '').trim();
  if (!raw) return { ok: false, error: 'No URL provided.' };

  let candidates = [];
  let normalized = raw;
  if (!/^https?:\/\//i.test(normalized)) normalized = `https://${normalized}`;
  const explicit = /\.xml(\.gz)?($|\?)/i.test(normalized) || /sitemap/i.test(normalized);
  if (explicit) {
    candidates = [normalized];
  } else {
    let origin = normalized;
    try { origin = new URL(normalized).origin; } catch (_) { /* keep as-is */ }
    candidates = COMMON_SITEMAP_PATHS.map((p) => origin + p);
  }

  let lastError = 'Sitemap not found.';
  for (const candidate of candidates) {
    onProgress(`Fetching ${candidate}...`);
    let res = await fetchFollow(candidate, { auth: opts.auth, timeoutMs: opts.timeoutMs });
    if (!res.error && res.status === 403) {
      onProgress(`${candidate} — HTTP 403 (bot wall); retrying as Googlebot...`);
      res = await fetchFollow(candidate, { auth: null, timeoutMs: opts.timeoutMs, userAgent: GOOGLEBOT_UA });
    }
    if (res.error || res.status !== 200 || !res.body) {
      onProgress(`${candidate} — HTTP ${res.status || 'Error'} (${res.error || 'blocked/empty'}); retrying via Playwright...`);
      const pwRes = await fetchSitemapPlaywright(candidate, { auth: opts.auth, timeoutMs: opts.timeoutMs });
      if (!pwRes.error && pwRes.status === 200 && pwRes.body) {
        res = pwRes;
      } else {
        lastError = `${candidate} — ${pwRes.error || `HTTP ${pwRes.status}`}`;
        continue;
      }
    }

    const isXmlSitemap = /<(urlset|sitemapindex)[\s>]/i.test(res.body);
    if (!isXmlSitemap && !explicit) {
      lastError = `${candidate} — not a sitemap (no <urlset>/<sitemapindex>)`;
      continue;
    }

    const sitemapUrl = res.finalUrl || candidate;

    // Sitemap INDEX: recurse into children (one level)
    if (isSitemapIndex(res.body)) {
      const childSitemaps = extractLocs(res.body).slice(0, MAX_CHILD_SITEMAPS);
      onProgress(`Sitemap index: ${childSitemaps.length} child sitemap(s).`);
      const allUrls = [];
      let fetched = 0;
      for (const child of childSitemaps) {
        onProgress(`Fetching child ${fetched + 1}/${childSitemaps.length}...`);
        let c = await fetchFollow(child, { auth: opts.auth, timeoutMs: opts.timeoutMs });
        if (!c.error && c.status === 403) {
          c = await fetchFollow(child, { auth: null, timeoutMs: opts.timeoutMs, userAgent: GOOGLEBOT_UA });
        }
        if (c.error || c.status !== 200 || !c.body) {
          onProgress(`Child sitemap fetch failed; retrying child via Playwright...`);
          const pwRes = await fetchSitemapPlaywright(child, { auth: opts.auth, timeoutMs: opts.timeoutMs });
          if (!pwRes.error && pwRes.status === 200 && pwRes.body) {
            c = pwRes;
          }
        }
        fetched += 1;
        if (c.error || c.status !== 200 || !c.body) continue;
        if (!isSitemapIndex(c.body)) allUrls.push(...harvestPageUrls(c.body).urls);
      }
      const filtered = filterUrls(allUrls, { excludeExtensions: opts.excludeExtensions });
      return {
        ok: true, sitemapUrl, method: 'loc', childCount: childSitemaps.length,
        urls: filtered.urls, excludedDocs: filtered.excludedDocs, duplicates: filtered.duplicates,
      };
    }

    // Single document: <urlset> XML, HTML sitemap, or plain text
    const harvested = harvestPageUrls(res.body);
    const pageUrls = harvested.method === 'loc'
      ? harvested.urls
      : sameSiteFilter(harvested.urls, sitemapUrl);
    if (!pageUrls.length) { lastError = `${candidate} — no page URLs found`; continue; }
    const filtered = filterUrls(pageUrls, { excludeExtensions: opts.excludeExtensions });
    return {
      ok: true, sitemapUrl, method: harvested.method, childCount: 0,
      urls: filtered.urls, excludedDocs: filtered.excludedDocs, duplicates: filtered.duplicates,
    };
  }

  return { ok: false, error: lastError };
}

module.exports = {
  fetchSitemap, parseSitemapXml, filterUrls, extractLocs, extractAnchors,
  extractGenericUrls, harvestPageUrls, sameSiteFilter, isSitemapIndex,
  urlExtension, DEFAULT_DOC_EXTENSIONS,
};
