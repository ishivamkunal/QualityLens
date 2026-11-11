'use strict';

/**
 * engines/link/collector.js
 *
 * Runs INSIDE the Puppeteer page (via page.evaluate) to:
 *  - collectLinks: harvest every <a href>, deduped by resolved href, with
 *    locator metadata (unique CSS selector + nearest preceding heading).
 *  - verifyInternalLinks: for SAME-ORIGIN hrefs, run fetch() from the
 *    authenticated browser context (beats CDN bot-protection) and return
 *    real status / finalUrl per href with page <title> detection.
 */

async function collectLinks(page) {
  return page.evaluate(() => {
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
    document.querySelectorAll('a[href]').forEach((a) => {
      const rawHref = a.getAttribute('href');
      if (!rawHref) return;
      if (/^(javascript:|mailto:|tel:|#)/i.test(rawHref.trim())) return;

      let href;
      try { href = new URL(rawHref, window.location.href).href; }
      catch (_) { return; }

      if (!/^https?:$/i.test(new URL(href).protocol)) return;

      // The fragment never changes which document is fetched.
      const target = href.split('#')[0];
      const img = a.querySelector('img[alt]');
      const text = (a.innerText || a.getAttribute('aria-label') || (img && img.getAttribute('alt')) || '')
        .replace(/\s+/g, ' ').trim().slice(0, 200);

      // Key by destination AND visible text. One destination is often reached
      // from several distinct anchors (a nav item, a card, a footer link);
      // keying by href alone kept only the first label and hid the rest.
      const key = target + '\n' + text;
      if (map.has(key)) { map.get(key).count += 1; return; }

      const rect = a.getBoundingClientRect();
      const style = window.getComputedStyle(a);
      map.set(key, {
        rawHref,
        href: target,
        fragment: href.includes('#') ? href.slice(href.indexOf('#')) : '',
        text,
        title: a.getAttribute('title') || '',
        selector: uniqueSelector(a),
        section: nearestHeading(a),
        visible: rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none',
        newTab: a.getAttribute('target') === '_blank',
        count: 1,
      });
    });

    return { pageUrl: window.location.href, links: Array.from(map.values()) };
  });
}

async function verifyInternalLinks(page, hrefs, opts = {}) {
  const concurrency = opts.concurrency || 6;
  const timeoutMs = opts.timeoutMs || 12000;

  return page.evaluate(async ({ hrefList, conc, tmo }) => {
    const origin = window.location.origin;
    const internal = hrefList.filter((h) => {
      try { return new URL(h).origin === origin; } catch (_) { return false; }
    });

    const results = {};

    const fetchWithTitle = async (href, method) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), tmo);
      try {
        const res = await fetch(href, { method, redirect: 'follow', credentials: 'include', signal: controller.signal });
        let title = '';
        if (method === 'GET' && res.status >= 200 && res.status < 400) {
          title = await readTitle(res);
        }
        return { status: res.status, finalUrl: res.url || href, title };
      } finally {
        clearTimeout(timer);
      }
    };

    const TRANSIENT = new Set([502, 503, 504]);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    const readTitle = async (res) => {
      try {
        const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
        if (!/html/i.test(ct)) return '';
        const grab = (html) => {
          const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 200) : '';
        };
        if (!res.body || !res.body.getReader) return grab(await res.text());
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let html = '';
        while (html.length < 65536) {
          const { done, value } = await reader.read();
          if (done) break;
          html += dec.decode(value, { stream: true });
          const t = grab(html);
          if (t) { try { reader.cancel(); } catch (_) { /* ignore */ } return t; }
        }
        try { reader.cancel(); } catch (_) { /* ignore */ }
        return grab(html);
      } catch (_) { return ''; }
    };

    const checkOne = async (href) => {
      try {
        let r = await fetchWithTitle(href, 'HEAD');
        if ([403, 405, 501].includes(r.status)) {
          r = await fetchWithTitle(href, 'GET');
        }
        if (TRANSIENT.has(r.status)) {
          await sleep(800);
          r = await fetchWithTitle(href, 'GET');
        }
        results[href] = { status: r.status, finalUrl: r.finalUrl, title: r.title };
      } catch (e) {
        results[href] = { error: (e && e.message) || 'fetch-failed' };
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

module.exports = { collectLinks, verifyInternalLinks };
