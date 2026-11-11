'use strict';

/**
 * engines/image/collector.js
 *
 * Runs INSIDE the page (via page.evaluate) to:
 *  - collectImages: harvest every image the page can show — <img src>, the
 *    browser-chosen currentSrc, every srcset / <picture><source> candidate,
 *    and lazy images whose real URL still sits in a data-* attribute.
 *  - verifyInternalImages: fetch same-origin images from the authenticated
 *    browser context and return real status + content-type.
 *
 * classifyImage() turns that evidence into one verdict per image.
 */

const LAZY_ATTRS = ['data-src', 'data-lazy-src', 'data-original', 'data-lazy', 'data-srcset', 'data-lazy-srcset', 'data-bg'];

async function collectImages(page) {
  return page.evaluate((lazyAttrs) => {
    const uniqueSelector = (el) => {
      if (el.id) return `#${CSS.escape(el.id)}`;
      const parts = [];
      let node = el;
      while (node && node.nodeType === 1 && parts.length < 5) {
        let part = node.nodeName.toLowerCase();
        if (node.className && typeof node.className === 'string') {
          const cls = node.className.trim().split(/\s+/).filter(Boolean).slice(0, 2);
          if (cls.length) part += '.' + cls.map((c) => CSS.escape(c)).join('.');
        }
        const parent = node.parentNode;
        if (parent && parent.nodeType === 1) {
          const siblings = Array.from(parent.children).filter((c) => c.nodeName === node.nodeName);
          if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
        }
        parts.unshift(part);
        node = node.parentNode;
      }
      return parts.join(' > ');
    };

    const nearestHeading = (el) => {
      let node = el;
      const headingTags = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'];
      while (node) {
        let sib = node.previousElementSibling;
        while (sib) {
          if (headingTags.includes(sib.nodeName)) return (sib.innerText || '').trim().slice(0, 120);
          const inner = sib.querySelector && sib.querySelector('h1,h2,h3,h4,h5,h6');
          if (inner) return (inner.innerText || '').trim().slice(0, 120);
          sib = sib.previousElementSibling;
        }
        node = node.parentElement;
      }
      return '';
    };

    const resolve = (raw) => {
      try { return new URL(String(raw).trim(), window.location.href).href; } catch (_) { return ''; }
    };
    const srcsetUrls = (value) => String(value || '')
      .split(',')
      .map((part) => part.trim().split(/\s+/)[0])
      .filter(Boolean);

    const map = new Map();
    const add = (href, record) => {
      if (!href) return;
      const existing = map.get(href);
      if (existing) {
        existing.count += 1;
        // The rendered element is stronger evidence than a srcset candidate.
        if (record.source === 'img' && existing.source !== 'img') Object.assign(existing, record, { count: existing.count });
        return;
      }
      map.set(href, {
        href,
        count: 1,
        isDataURI: /^data:/i.test(href),
        isSVG: /\.svg(\?|#|$)/i.test(href) || /^data:image\/svg/i.test(href),
        ...record,
      });
    };

    document.querySelectorAll('img').forEach((img) => {
      const rect = img.getBoundingClientRect();
      const style = window.getComputedStyle(img);
      const hasAlt = img.hasAttribute('alt');
      const hidden = img.getAttribute('aria-hidden') === 'true' || img.getAttribute('role') === 'presentation' || img.getAttribute('role') === 'none';
      const base = {
        alt: img.getAttribute('alt') || '',
        // alt="" is a valid decorative image; a missing attribute is the defect.
        missingAlt: !hasAlt && !hidden,
        selector: uniqueSelector(img),
        section: nearestHeading(img),
        clientWidth: img.clientWidth || Math.round(rect.width) || 0,
        clientHeight: img.clientHeight || Math.round(rect.height) || 0,
        rectWidth: Math.round(rect.width) || 0,
        rectHeight: Math.round(rect.height) || 0,
        rendered: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
        loading: img.getAttribute('loading') || '',
      };

      const rawSrc = img.getAttribute('src') || '';
      // An empty src resolves to the page itself; that is not an image.
      const shown = img.currentSrc || (rawSrc.trim() ? resolve(rawSrc) : '');
      if (shown) {
        add(shown, {
          ...base,
          rawSrc: rawSrc || shown,
          source: 'img',
          complete: img.complete,
          naturalWidth: img.naturalWidth || 0,
          naturalHeight: img.naturalHeight || 0,
        });
      }

      // Candidates the browser did not pick on this viewport still ship to users.
      const candidates = new Set();
      if (rawSrc) candidates.add(resolve(rawSrc));
      srcsetUrls(img.getAttribute('srcset')).forEach((u) => candidates.add(resolve(u)));
      if (img.parentElement && img.parentElement.tagName === 'PICTURE') {
        img.parentElement.querySelectorAll('source').forEach((source) => {
          srcsetUrls(source.getAttribute('srcset')).forEach((u) => candidates.add(resolve(u)));
        });
      }
      lazyAttrs.forEach((attr) => {
        const value = img.getAttribute(attr);
        if (!value) return;
        (attr.includes('srcset') ? srcsetUrls(value) : [value]).forEach((u) => candidates.add(resolve(u)));
      });
      candidates.forEach((href) => {
        if (!href || href === shown) return;
        add(href, { ...base, rawSrc: href, source: 'candidate', complete: null, naturalWidth: null, naturalHeight: null });
      });
    });

    return { pageUrl: window.location.href, images: Array.from(map.values()) };
  }, LAZY_ATTRS);
}

async function verifyInternalImages(page, hrefs, opts = {}) {
  const concurrency = opts.concurrency || 6;
  const timeoutMs = opts.timeoutMs || 10000;

  return page.evaluate(async ({ hrefList, conc, tmo }) => {
    const origin = window.location.origin;
    const internal = hrefList.filter((h) => {
      try { return new URL(h).origin === origin; } catch (_) { return false; }
    });
    const results = {};
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    const request = async (href, method) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), tmo);
      try {
        const res = await fetch(href, { method, redirect: 'follow', credentials: 'include', signal: controller.signal });
        const contentType = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
        try { if (method === 'GET' && res.body && res.body.cancel) await res.body.cancel(); } catch (_) { /* ignore */ }
        return { status: res.status, finalUrl: res.url || href, contentType };
      } catch (e) {
        return { status: 0, finalUrl: href, error: (e && e.name === 'AbortError') ? 'timeout' : 'fetch-failed' };
      } finally {
        clearTimeout(timer);
      }
    };

    const checkOne = async (href) => {
      let r = await request(href, 'HEAD');
      // Some servers reject or mis-answer HEAD; a 200 HEAD with an HTML type
      // is re-checked with GET before it is called a soft-404.
      if (r.status === 0 || [403, 405, 501].includes(r.status) || (r.status === 200 && /text\/html/i.test(r.contentType))) {
        r = await request(href, 'GET');
      }
      if ([502, 503, 504].includes(r.status)) {
        await sleep(800);
        r = await request(href, 'GET');
      }
      results[href] = r;
    };

    let index = 0;
    const workers = new Array(Math.min(conc, internal.length)).fill(0).map(async () => {
      while (index < internal.length) {
        const current = internal[index];
        index += 1;
        await checkOne(current);
      }
    });
    await Promise.all(workers);
    return results;
  }, { hrefList: hrefs, conc: concurrency, tmo: timeoutMs });
}

/**
 * Merge HTTP evidence into an image record and decide its verdict.
 *
 *   broken    HTTP 4xx/5xx, network failure, or a soft-404 (200 that is HTML)
 *   blocked   401/403/429 — reachable but guarded; review, not counted broken
 *   ok        loaded
 *   unchecked no HTTP evidence and not rendered
 *   data      inline data: URI, never fetched
 */
function classifyImage(img, http) {
  const out = { ...img };
  if (out.isDataURI) {
    out.category = 'data';
    out.broken = out.complete === true && out.naturalWidth === 0 && !out.isSVG && out.rendered === true;
    if (out.broken) { out.category = 'broken'; out.reason = 'inline image data could not be decoded'; }
    return out;
  }

  if (http) {
    out.verified = true;
    out.verifiedInBrowser = !!http.inBrowser;
    if (typeof http.status === 'number' && http.status > 0) {
      out.httpStatus = http.status;
      out.httpFinalUrl = http.finalUrl || out.href;
      out.contentType = http.contentType || '';
    } else {
      out.httpError = http.error || 'fetch-failed';
    }
  }

  const status = out.httpStatus;
  if (out.httpError) {
    out.category = 'broken';
    out.reason = out.httpError === 'timeout' ? 'request timed out' : 'could not be reached';
  } else if ([401, 403, 429].includes(status)) {
    out.category = 'blocked';
    out.reason = `access restricted (HTTP ${status})`;
  } else if (status >= 400) {
    out.category = 'broken';
    out.reason = `HTTP ${status}`;
  } else if (status && /text\/html/i.test(out.contentType || '')) {
    out.category = 'broken';
    out.softNotFound = true;
    out.reason = 'soft 404 — the server answered with an HTML page instead of an image';
  } else if (out.source === 'img' && out.complete === true && out.naturalWidth === 0 && !out.isSVG && out.rendered) {
    // A valid image that merely renders 0×0 (hidden icon) is not broken; an
    // element with a visible box whose image failed to decode is.
    out.category = 'broken';
    out.dimBroken = true;
    out.reason = 'the browser could not decode this image';
  } else if (status || (out.source === 'img' && out.naturalWidth > 0)) {
    out.category = 'ok';
  } else {
    out.category = 'unchecked';
  }

  out.broken = out.category === 'broken';
  out.httpBroken = out.broken && !out.dimBroken;
  return out;
}

module.exports = { collectImages, verifyInternalImages, classifyImage, LAZY_ATTRS };
