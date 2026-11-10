'use strict';

/**
 * engines/image/collector.js
 *
 * Runs INSIDE the Playwright page (via page.evaluate) to:
 *  - collectImages: harvest every <img src> element with metadata.
 *  - verifyImages: for same-origin images, check naturalWidth/naturalHeight
 *    and fetch status via HEAD/GET from the authenticated browser context.
 */

async function collectImages(page) {
  return page.evaluate(() => {
    const isBrokenPlaceholder = (img) => {
      if (img.naturalWidth === 0 && img.naturalHeight === 0) return true;
      if (img.getAttribute('src') && /placeholder|spacer|blank|1x1|pixel/i.test(img.getAttribute('src'))) return false;
      return false;
    };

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
          if (siblings.length > 1) {
            part += `:nth-of-type(${siblings.indexOf(node) + 1})`;
          }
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

    const map = new Map();
    document.querySelectorAll('img[src]').forEach((img) => {
      const rawSrc = img.getAttribute('src');
      if (!rawSrc) return;

      let href;
      try { href = new URL(rawSrc, window.location.href).href; }
      catch (_) { return; }

      const isDataURI = /^data:/i.test(href);
      const isSVG = /\.svg(\?|$)/i.test(href);

      if (map.has(href)) { map.get(href).count += 1; return; }

      const rect = img.getBoundingClientRect();
      map.set(href, {
        rawSrc,
        href,
        alt: img.getAttribute('alt') || '',
        selector: uniqueSelector(img),
        section: nearestHeading(img),
        count: 1,
        naturalWidth: img.naturalWidth || 0,
        naturalHeight: img.naturalHeight || 0,
        clientWidth: img.clientWidth || Math.round(rect.width) || 0,
        clientHeight: img.clientHeight || Math.round(rect.height) || 0,
        rectWidth: Math.round(rect.width) || 0,
        rectHeight: Math.round(rect.height) || 0,
        brokenInDOM: isBrokenPlaceholder(img),
        isDataURI,
        isSVG,
      });
    });

    return { pageUrl: window.location.href, images: Array.from(map.values()) };
  });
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

    const fetchStatus = async (href) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), tmo);
      try {
        const res = await fetch(href, { method: 'HEAD', redirect: 'follow', credentials: 'include', signal: controller.signal });
        const status = res.status;
        const finalUrl = res.url || href;
        const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
        return { status, finalUrl, contentType: ct };
      } catch (_) {
        return { status: 0, finalUrl: href, error: 'fetch-failed' };
      } finally {
        clearTimeout(timer);
      }
    };

    const TRANSIENT = new Set([502, 503, 504]);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    const checkOne = async (href) => {
      try {
        let r = await fetchStatus(href);
        if ([403, 405, 501].includes(r.status)) {
          r = await (async () => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), tmo);
            try {
              const res = await fetch(href, { method: 'GET', redirect: 'follow', credentials: 'include', signal: controller.signal });
              const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
              return { status: res.status, finalUrl: res.url || href, contentType: ct };
            } catch (_) {
              return { status: 0, finalUrl: href, error: 'fetch-failed' };
            } finally { clearTimeout(timer); }
          })();
        }
        if (TRANSIENT.has(r.status)) {
          await sleep(800);
          r = await (async () => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), tmo);
            try {
              const res = await fetch(href, { method: 'GET', redirect: 'follow', credentials: 'include', signal: controller.signal });
              const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
              return { status: res.status, finalUrl: res.url || href, contentType: ct };
            } catch (_) {
              return { status: 0, finalUrl: href, error: 'fetch-failed' };
            } finally { clearTimeout(timer); }
          })();
        }
        results[href] = r;
      } catch (e) {
        results[href] = { status: 0, finalUrl: href, error: (e && e.message) || 'fetch-failed' };
      }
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

module.exports = { collectImages, verifyInternalImages };
