'use strict';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Resolve with the navigation result, or null once `capMs` has passed. The
// underlying waiter keeps its own timeout and rejection handler.
function settleNavigation(navPromise, capMs) {
  if (!navPromise) return Promise.resolve(null);
  let timer;
  return Promise.race([
    navPromise,
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.max(250, capMs)); }),
  ]).finally(() => clearTimeout(timer));
}

// A gate applies to its host, that host's sub-domains, and environment
// variants of the same site name (brand.com also covers stage-brand.com).
function hostMatchesGate(host, gateHost) {
  const bare = (value) => String(value || '').replace(/^www\./i, '').toLowerCase();
  const h = bare(host);
  const g = bare(gateHost);
  if (!h || !g) return false;
  if (h === g || h.endsWith('.' + g) || g.endsWith('.' + h)) return true;
  const core = (value) => value.split('.').slice(0, -1).join('.');
  const hc = core(h);
  const gc = core(g);
  if (!hc || !gc || gc.length < 4) return false;
  const escaped = gc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[.-])' + escaped + '($|[.-])').test(hc);
}

// Known HTML tags in raw class lists are hints from copy-paste (devtools shows
// element+classes together). Strip them so the class-only selector matches any
// element regardless of tag — e.g. <a> vs <button> on jQuery UI access gates.
const KNOWN_TAGS = new Set([
  'a', 'abbr', 'article', 'aside', 'b', 'body', 'button', 'canvas', 'caption',
  'dd', 'div', 'dl', 'dt', 'em', 'fieldset', 'figcaption', 'figure', 'footer',
  'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'i', 'img', 'input',
  'label', 'legend', 'li', 'main', 'nav', 'ol', 'option', 'p', 'pre', 'section',
  'select', 'span', 'strong', 'table', 'tbody', 'td', 'textarea', 'th', 'thead',
  'tr', 'ul', 'video',
]);

function normalizeSelector(sel) {
  sel = (sel || '').trim();
  if (!sel) return '';
  // Raw space-separated tokens (no existing CSS syntax) —
  // auto-convert to a class-only selector.
  // e.g. "ui-button ui-corner-all ui-widget button" → ".ui-button.ui-corner-all.ui-widget"
  //      "coh-button accept coh-ce-..."              → ".coh-button.accept.coh-ce-..."
  if (sel.includes(' ') && !sel.includes('.') && !sel.includes('#') && !sel.includes('[') && !sel.includes('>')) {
    const parts = sel.split(/\s+/).filter(p => !KNOWN_TAGS.has(p.toLowerCase()));
    if (parts.length) return '.' + parts.join('.');
  }
  return sel;
}

/**
 * Core stabilization handlers shared across the runtime handler.
 * All functions are defensive — they must never throw in a way that blocks capture.
 */

/**
 * Stop every video on its first frame, and keep it there: videos that start
 * later (lazy-loaded, or autoplaying once scrolled into view) are paused and
 * rewound as they start. Validation found a footer background video caught on
 * a different frame in every capture, failing every comparison of the page.
 */
async function freezeMedia(page) {
  await page.evaluate(async () => {
    if (!window.__qlMediaFrozen) {
      window.__qlMediaFrozen = true;
      document.addEventListener('play', (e) => {
        const v = e.target;
        if (!(v instanceof HTMLMediaElement)) return;
        try { v.pause(); v.currentTime = 0; } catch (_) { /* ignore */ }
      }, true);
    }
    const seeks = [];
    document.querySelectorAll('video').forEach((video) => {
      try {
        video.autoplay = false;
        video.removeAttribute('autoplay');
        video.pause();
        if (video.currentTime > 0) {
          seeks.push(new Promise((resolve) => { video.addEventListener('seeked', resolve, { once: true }); setTimeout(resolve, 1500); }));
          video.currentTime = 0;
        }
      } catch (_) { /* ignore */ }
    });
    await Promise.all(seeks);
  });
}

// An animated SVG shown through <img> runs its own CSS or SMIL animation in a
// separate document the page's freeze style cannot reach. Validation found
// it was the remaining source of false alarms on a real site (a 2–12 px
// flicker every capture). Replace each such image with a still copy: the same
// SVG with animations settled (as freezeAnimations does) and SMIL removed.
// Images whose source cannot be read (cross-origin without CORS) are left.
async function freezeSvgImages(page) {
  return page.evaluate(async () => {
    const imgs = [...document.images].filter((i) => !i.dataset.qlSvgFrozen && /\.svg(\?|#|$)|^data:image\/svg/i.test(i.currentSrc || i.src || ''));
    let frozen = 0;
    await Promise.all(imgs.map(async (img) => {
      img.dataset.qlSvgFrozen = '1';
      try {
        const res = await fetch(img.currentSrc || img.src, { credentials: 'same-origin' });
        if (!res.ok) return;
        const text = await res.text();
        if (!/@keyframes|animation|<animate|<set[\s>]/i.test(text)) return;
        const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
        const svg = doc.documentElement;
        if (!svg || svg.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return;
        doc.querySelectorAll('animate, animateTransform, animateMotion, animateColor, set').forEach((n) => n.remove());
        const style = doc.createElementNS('http://www.w3.org/2000/svg', 'style');
        style.textContent = '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition-duration:0s!important;transition-delay:0s!important}';
        svg.appendChild(style);
        const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' }));
        img.removeAttribute('srcset');
        img.src = url;
        await img.decode().catch(() => {});
        frozen += 1;
      } catch (_) { /* unreadable source: leave it */ }
    }));
    return { frozen };
  });
}

// Sections with `content-visibility: auto` are skipped by the renderer while
// off screen, and a full-page screenshot captured them blank: validation on a
// real site found a whole section empty, so changes in it went unseen. Render
// everything. (Closed <details> stay closed: their content is a pseudo-element
// this rule does not match.)
async function renderSkippedContent(page) {
  await page.evaluate(() => {
    if (document.querySelector('style[data-vqa="render-skipped"]')) return;
    const style = document.createElement('style');
    style.setAttribute('data-vqa', 'render-skipped');
    style.textContent = '*, *::before, *::after { content-visibility: visible !important; }';
    (document.head || document.documentElement).appendChild(style);
  });
}

async function freezeAnimations(page) {
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.setAttribute('data-vqa', 'freeze-animations');
    style.textContent = `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        scroll-behavior: auto !important;
      }
    `;
    document.head.appendChild(style);

    document.querySelectorAll('[data-aos]').forEach((el) => {
      el.classList.add('aos-animate');
      el.style.opacity = '1';
      el.style.transform = 'none';
    });

    document.querySelectorAll('[style*="opacity:0"], [style*="opacity: 0"]').forEach((el) => {
      el.style.opacity = '1';
    });
  });

  await freezeMedia(page);
}

// ── Cookie Consent handler ─────────────────────────────────────────────────────

async function handleCookieConsentCustom(page, selectors, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) || 3000;
  const graceMs = Number(opts.graceMs) || 1000;
  const list = (selectors && selectors.length)
    ? (Array.isArray(selectors) ? selectors : [selectors])
    : ['button.save-preference-btn-handler.onetrust-close-btn-handler', '#onetrust-accept-btn-handler'];
  const normalizedList = list.map(normalizeSelector);

  const start = Date.now();
  const result = await page.evaluate(async ({ sels, deadlineMs, graceWindow }) => {
    const isVisible = (el) => {
      if (!el) return false;
      const s = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0;
    };
    const sdkPresent = () =>
      !!document.querySelector('#onetrust-consent-sdk, #onetrust-banner-sdk, .onetrust-pc-dark-filter')
      || !!window.OneTrust || !!window.Optanon || typeof window.OptanonWrapper === 'function';
    const selectorExists = () => sels.some((sel) => {
      try { return !!document.querySelector(sel); } catch (_) { return false; }
    });
    const begin = Date.now();
    const deadline = begin + deadlineMs;
    while (Date.now() < deadline) {
      for (const sel of sels) {
        let el = null;
        try { el = document.querySelector(sel); } catch (_) { continue; }
        if (isVisible(el)) {
          el.click();
          return { clicked: true, via: sel, absent: false };
        }
      }
      if (Date.now() - begin >= graceWindow && !sdkPresent() && !selectorExists()) {
        return { clicked: false, via: null, absent: true };
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    return { clicked: false, via: null, absent: false };
  }, { sels: normalizedList, deadlineMs: timeoutMs, graceWindow: graceMs });

  if (result.clicked) await sleep(600);
  return { ...result, ms: Date.now() - start };
}

async function handleCookieConsent(page) {
  return handleCookieConsentCustom(page, []);
}

// ── Access Gate Popup handler ────────────────────────────────────────────────────

const NEGATIVE = /\b(no|not|cancel|decline|leave|exit|close|reject|disagree)\b/i;
const AFFIRMATIVE = /\b(yes|confirm|continue|enter|agree|accept|proceed|i\s*am|verify|authorized)\b/i;

async function handleGateConfirm(page, selectors, confirmText, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) || 10000;
  const navTimeoutMs = Number(opts.navTimeoutMs) || (timeoutMs + 4000);
  const userList = (selectors && selectors.length)
    ? (Array.isArray(selectors) ? selectors : [selectors])
    : [];
  
  const defaultSelectors = [
    'button.ui-button.ui-corner-all.ui-widget',
    '.ui-dialog button',
    '#gate-modal button',
    '.gate-modal button',
    '.gate-popup button',
    'button[class*="gate"]',
    'a[class*="gate"]',
    'button[id*="gate"]',
    '.gate-confirm-btn',
    'button.confirm-gate',
    'a.gate-agree',
    '#gateConfirm',
    '[data-gate-confirm]',
    'a.close-popup',
    '.access-confirm-btn'
  ];

  const list = Array.from(new Set([...userList, ...defaultSelectors]));
  const normalizedList = list.map(normalizeSelector);
  const want = String(confirmText || 'yes').trim().toLowerCase();

  const start = Date.now();
  const navPromise = page
    .waitForNavigation({ waitUntil: 'domcontentloaded', timeout: navTimeoutMs })
    .catch(() => null);

  const result = await page.evaluate(async ({ sels, wanted, deadlineMs }) => {
    const NEGATIVE = /\b(no|not|cancel|decline|leave|exit|close|reject|disagree)\b/i;
    const AFFIRMATIVE = /\b(yes|confirm|continue|enter|agree|accept|proceed|i\s*am|verify|authorized)\b/i;

    const isVisible = (el) => {
      if (!el) return false;
      const s = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0;
    };
    const textOf = (el) => (el.innerText || el.textContent || '').trim();
    const hasPtr = typeof PointerEvent === 'function';
    const richClick = (el) => {
      const o = { bubbles: true, cancelable: true, view: window };
      try { el.scrollIntoView({ block: 'center' }); } catch (_) { /* ignore */ }
      if (hasPtr) try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (_) { /* ignore */ }
      try { el.dispatchEvent(new MouseEvent('mousedown', o)); } catch (_) { /* ignore */ }
      if (hasPtr) try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch (_) { /* ignore */ }
      try { el.dispatchEvent(new MouseEvent('mouseup', o)); } catch (_) { /* ignore */ }
      try { if (el.focus) el.focus(); } catch (_) { /* ignore */ }
      try { el.click(); } catch (_) { /* ignore */ }
    };
    const deadline = Date.now() + deadlineMs;

    while (Date.now() < deadline) {
      const candidates = [];
      for (const sel of sels) {
        let nodes = [];
        try { nodes = Array.from(document.querySelectorAll(sel)); } catch (_) { continue; }
        nodes.filter(isVisible).forEach((el) => candidates.push({ el, sel }));
      }

      if (candidates.length) {
        let pick = candidates.find((c) => textOf(c.el).toLowerCase() === wanted);
        let match = 'exact-text';
        if (!pick && wanted) {
          pick = candidates.find((c) => textOf(c.el).toLowerCase().includes(wanted));
          if (pick) match = 'contains-text';
        }
        if (!pick) {
          const nonNeg = candidates.filter((c) => !NEGATIVE.test(textOf(c.el)));
          const pos = nonNeg.filter((c) => AFFIRMATIVE.test(textOf(c.el)));
          if (pos.length) { pick = pos[0]; match = pos.length === 1 ? 'affirmative' : 'affirmative-first'; }
          else if (nonNeg.length === 1) { pick = nonNeg[0]; match = 'non-negative'; }
        }
        if (!pick && candidates.length === 1) { pick = candidates[0]; match = 'single-element'; }

        if (pick) {
          const txt = textOf(pick.el).slice(0, 40);
          richClick(pick.el);
          await new Promise((r) => setTimeout(r, 400));

          // Cleanup residual backdrop overlays & unlock scrollability immediately
          try {
            document.querySelectorAll('.ui-widget-overlay, .modal-backdrop, [class*="overlay"], [class*="backdrop"], .gate-overlay').forEach(b => {
              b.style.opacity = '0';
              b.style.display = 'none';
              b.remove();
            });
            document.body.style.overflow = 'auto';
            document.documentElement.style.overflow = 'auto';
          } catch (_) {}

          if (!isVisible(pick.el)) {
            return { clicked: true, via: pick.sel, text: txt, match };
          }
        }
      }
      await new Promise((r) => setTimeout(r, 120));
    }

    return { clicked: false, via: null, text: '', match: 'none', totalMatched: 0 };
  }, { sels: normalizedList, wanted: want, deadlineMs: timeoutMs }).catch(() => ({ clicked: false, via: null, text: '', match: 'error', interrupted: true }));

  // Only a click (or an evaluate torn down by the navigation it caused) can
  // start a navigation. Waiting otherwise cost the whole budget on every page.
  if (result.clicked || result.interrupted) {
    const navResult = await settleNavigation(navPromise, Number(opts.postClickNavMs) || 4000);
    if (navResult !== null) {
      if (!result.clicked) result.clicked = true;
      await sleep(800);
    }
  }
  return { ...result, ms: Date.now() - start };
}

// ── Entry gate step runner ───────────────────────────────────────────────

const gateLocks = new Map();

async function acquireGateLock(host) {
  while (gateLocks.get(host)) await sleep(200);
  gateLocks.set(host, true);
}

function releaseGateLock(host) {
  gateLocks.delete(host);
}

async function runEntryStep(page, step, opts = {}) {
  const timeoutMs = Number(step.timeoutMs) || Number(opts.timeoutMs) || 2000;
  const start = Date.now();
  const type = step && step.type;
  const finish = (ok, detail) => ({ ok, action: type, detail, ms: Date.now() - start });

  if (type === 'click') {
    const selectors = (step.selectors || []).filter(Boolean).map(normalizeSelector);
    const want = step.text ? String(step.text).trim().toLowerCase() : '';
    const navTimeoutMs = Number(step.navTimeoutMs) || 4000;
    const navPromise = step.awaitNav
      ? page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: timeoutMs + navTimeoutMs }).catch(() => null)
      : null;
    const graceMs = step.optional ? (Number(step.graceMs) || 500) : 0;
    const sdkGraceMs = step.optional ? (Number(step.sdkGraceMs) || 1200) : 0;
    const affirmative = !!step.affirmative;

    const res = await page.evaluate(async ({ sels, wanted, deadlineMs, graceWindow, isAffirm, sdkGraceWindow }) => {
      const NEGATIVE = /\b(no|not|cancel|decline|leave|exit|close|reject|disagree)\b/i;
      const AFFIRMATIVE = /\b(yes|confirm|continue|enter|agree|accept|proceed|i\s*am|verify|authorized)\b/i;

      const isVisible = (el) => {
        if (!el) return false;
        const s = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0;
      };
      const textOf = (el) => (el.innerText || el.textContent || '').trim();
      const hasPtr = typeof PointerEvent === 'function';
      const richClick = (el) => {
        const o = { bubbles: true, cancelable: true, view: window };
        try { el.scrollIntoView({ block: 'center' }); } catch (_) { /* ignore */ }
        if (hasPtr) try { el.dispatchEvent(new PointerEvent('pointerdown', o)); } catch (_) { /* ignore */ }
        try { el.dispatchEvent(new MouseEvent('mousedown', o)); } catch (_) { /* ignore */ }
        if (hasPtr) try { el.dispatchEvent(new PointerEvent('pointerup', o)); } catch (_) { /* ignore */ }
        try { el.dispatchEvent(new MouseEvent('mouseup', o)); } catch (_) { /* ignore */ }
        try { if (el.focus) el.focus(); } catch (_) { /* ignore */ }
        try { el.click(); } catch (_) { /* ignore */ }
      };
      const selectorExists = () => sels.some((sel) => {
        try { return !!document.querySelector(sel); } catch (_) { return false; }
      });
      const consentSdkLoading = () =>
        !!document.querySelector('#onetrust-consent-sdk, #onetrust-banner-sdk, .onetrust-pc-dark-filter, #CybotCookiebotDialog, #cookie-consent, #cookieConsent, [id*="cookie" i][class*="banner" i], [class*="cookie" i][class*="consent" i]')
        || !!window.OneTrust || !!window.Optanon || typeof window.OptanonWrapper === 'function' || !!window.Cookiebot;

      const begin = Date.now();
      const deadline = begin + deadlineMs;
      let loopCount = 0;
      let fallbackAttempted = false;
      while (Date.now() < deadline) {
        loopCount++;
        const candidates = [];
        for (const sel of sels) {
          let nodes = [];
          try { nodes = Array.from(document.querySelectorAll(sel)); } catch (_) { continue; }
          nodes.filter(isVisible).forEach((el) => candidates.push({ el, sel }));
        }

        // Affirmative fallback: if primary selectors found nothing after ~2s,
        // scan all visible buttons/links for an affirmative text match.
        if (!candidates.length && isAffirm && !fallbackAttempted && loopCount >= 20) {
          fallbackAttempted = true;
          const broad = Array.from(document.querySelectorAll('a, button, [role="button"], .btn, [class*="accept" i], [class*="confirm" i], [class*="yes" i], [class*="gate" i], [class*="access" i]'));
          broad.filter(isVisible).forEach((el) => candidates.push({ el, sel: 'broad-fallback' }));
        }
        if (candidates.length) {
          let target = null; let via = null;
          if (wanted) {
            const hit = candidates.find((c) => textOf(c.el).toLowerCase() === wanted)
              || candidates.find((c) => textOf(c.el).toLowerCase().includes(wanted));
            if (hit) { target = hit.el; via = hit.sel; }
          }
          if (!target && isAffirm) {
            const nonNeg = candidates.filter((c) => !NEGATIVE.test(textOf(c.el)));
            const pos = nonNeg.filter((c) => AFFIRMATIVE.test(textOf(c.el)));
            const hit = pos[0] || (nonNeg.length === 1 ? nonNeg[0] : null);
            if (hit) { target = hit.el; via = hit.sel; }
          }
          if (!target && !wanted && !isAffirm) {
            target = candidates[0].el; via = candidates[0].sel;
          }
          if (target) {
            richClick(target);
            await new Promise((r) => setTimeout(r, 500));
            if (!isVisible(target)) {
              return { clicked: true, via, absent: false };
            }
          }
        }
        const elapsed = Date.now() - begin;
        if (graceWindow && elapsed >= graceWindow && !selectorExists()) {
          const sdkBusy = consentSdkLoading();
          if (!sdkBusy || (sdkGraceWindow && elapsed >= sdkGraceWindow)) {
            return { clicked: false, via: null, absent: true };
          }
        }
        await new Promise((r) => setTimeout(r, 100));
      }


      return { clicked: false, via: null, absent: false };
    }, { sels: selectors, wanted: want, deadlineMs: timeoutMs, graceWindow: graceMs, isAffirm: affirmative, sdkGraceWindow: sdkGraceMs }).catch(() => ({ clicked: false, via: 'navigation', absent: false, interrupted: true }));

    if (navPromise && (res.clicked || res.interrupted)) {
      const navResult = await settleNavigation(navPromise, navTimeoutMs);
      if (navResult !== null && !res.clicked) res.clicked = true;
    }
    if (res.clicked && step.settleMs) await sleep(Number(step.settleMs));
    if (res.clicked) return finish(true, `clicked ${res.via}${step.awaitNav ? ' (navigated)' : ''}`);
    if (res.absent) return finish(!!step.optional, `not present [${selectors.join(', ')}]`);
    return finish(!!step.optional, `no match in [${selectors.join(', ')}]`);
  }

  if (type === 'chooseValue') {
    const sel = normalizeSelector(step.selector || '');
    const res = await page.evaluate(async ({ selector, value, deadlineMs }) => {
      const isVisible = (el) => {
        if (!el) return false;
        const s = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0;
      };
      const want = String(value).trim();
      const wantLc = want.toLowerCase();
      const textOf = (el) => (el.innerText || el.textContent || '').trim();
      const OPTION_SEL = 'li,[role="option"],.ms-list-option,option,a,button';

      const fireClick = (el) => {
        const opts = { bubbles: true, cancelable: true, view: window };
        const hasPtr = typeof PointerEvent === 'function';
        if (hasPtr) try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (_) { /* ignore */ }
        try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (_) { /* ignore */ }
        if (hasPtr) try { el.dispatchEvent(new PointerEvent('pointerup', opts)); } catch (_) { /* ignore */ }
        try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch (_) { /* ignore */ }
        try { el.dispatchEvent(new MouseEvent('click', opts)); } catch (_) { /* ignore */ }
      };

      const clickableFor = (leaf) => {
        let el = leaf;
        for (let i = 0; i < 6 && el; i += 1) {
          if (el.matches && el.matches(OPTION_SEL)) return el;
          el = el.parentElement;
        }
        return leaf;
      };

      const pickFromSelect = (selectEl) => {
        for (let i = 0; i < selectEl.options.length; i += 1) {
          const o = selectEl.options[i];
          const txt = (o.textContent || '').trim();
          if (o.value === want || txt === want || txt.toLowerCase() === wantLc || txt.toLowerCase().includes(wantLc)) {
            selectEl.selectedIndex = i;
            selectEl.dispatchEvent(new Event('input', { bubbles: true }));
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
            return (o.textContent || '').trim();
          }
        }
        return null;
      };

      const deadline = Date.now() + deadlineMs;
      let opened = false;
      while (Date.now() < deadline) {
        let nodes = [];
        try { nodes = Array.from(document.querySelectorAll(selector)); } catch (_) { nodes = []; }

        const selects = nodes.filter((n) => n.tagName === 'SELECT' && n.options);
        const selectEl = selects.find(isVisible) || selects[0];
        if (selectEl) {
          const picked = pickFromSelect(selectEl);
          if (picked != null) return { ok: true, mode: 'native', picked };
        }

        if (!opened) {
          const trigger = nodes.find(isVisible) || nodes[0];
          if (trigger) { fireClick(trigger); opened = true; }
        } else {
          const optionNodes = Array.from(document.querySelectorAll('li,[role="option"],.ms-list-option,.ms-dd-label,option')).filter(isVisible);
          const pool = optionNodes.length ? optionNodes : Array.from(document.querySelectorAll('a,button,span,div,p')).filter(isVisible);
          let leaf = pool.filter((el) => textOf(el).toLowerCase() === wantLc).sort((a, b) => textOf(a).length - textOf(b).length)[0];
          if (!leaf) leaf = pool.filter((el) => textOf(el).toLowerCase().includes(wantLc)).sort((a, b) => textOf(a).length - textOf(b).length)[0];
          if (leaf) {
            const target = clickableFor(leaf);
            try { target.scrollIntoView({ block: 'center' }); } catch (_) { /* ignore */ }
            fireClick(target);
            return { ok: true, mode: 'custom', picked: textOf(leaf).slice(0, 40) };
          }
        }
        await new Promise((r) => setTimeout(r, 120));
      }
      return { ok: false };
    }, { selector: sel, value: step.value, deadlineMs: timeoutMs }).catch(() => ({ ok: false }));

    if (res.ok && step.settleMs) await sleep(Number(step.settleMs));
    if (res.ok) return finish(true, `${sel} = ${res.picked} (${res.mode})`);
    return finish(!!step.optional, `could not choose "${step.value}" on ${sel}`);
  }

  if (type === 'typeValue') {
    const sel = normalizeSelector(step.selector || '');
    const val = step.value != null ? String(step.value) : '';
    if (!sel || !val) return finish(!!step.optional, `typeValue: missing ${sel ? 'value' : 'selector'}`);
    let there = false;
    try { await page.waitForSelector(sel, { state: 'visible', timeout: timeoutMs }); there = true; }
    catch (_) { there = false; }
    if (!there) return finish(!!step.optional, `typeValue: field not visible (${sel})`);
    try {
      await page.click(sel, { clickCount: 3 }).catch(() => {});
      await page.type(sel, val, { delay: 20 });
    } catch (_) { return finish(!!step.optional, `typeValue: could not fill ${sel}`); }
    if (step.settleMs) await sleep(Number(step.settleMs));
    return finish(true, `${sel} = (typed ${val.length} chars)`);
  }

  return finish(true, `unknown step type "${type}" skipped`);
}

async function runEntrySteps(page, steps, opts = {}) {
  const start = Date.now();
  const out = [];
  let ok = true;
  for (const step of (steps || [])) {
    const r = await runEntryStep(page, step, opts);
    out.push(r);
    if (!r.ok && !step.optional) { ok = false; break; }
  }
  return { ok, steps: out, ms: Date.now() - start };
}

// ── probeGatePresent (updated bimodal) ─────────────────────────────────────

async function probeGatePresent(page, signalSelectors, probeMs = 5000) {
  const list = (signalSelectors || []).filter(Boolean).map(normalizeSelector);
  if (!list.length) return { present: true, matched: 0, visible: 0, elapsed: 0, reason: 'no-signals' };
  const start = Date.now();
  const result = await page.evaluate(async ({ sels, deadlineMs }) => {
    const isVisible = (el) => {
      if (!el) return false;
      const s = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.visibility !== 'hidden' && s.display !== 'none' && r.width > 0 && r.height > 0;
    };
    const FAST_EXIT_GRACE_MS = 2500;
    const begin = Date.now();
    const deadline = begin + deadlineMs;
    let lastMatched = 0;
    while (Date.now() < deadline) {
      let anyInDom = false; let visibleCount = 0; let matchedCount = 0;
      for (const sel of sels) {
        let nodes = [];
        try { nodes = Array.from(document.querySelectorAll(sel)); } catch (_) { continue; }
        matchedCount += nodes.length;
        if (nodes.length) anyInDom = true;
        for (const n of nodes) if (isVisible(n)) visibleCount += 1;
      }
      lastMatched = matchedCount;
      if (visibleCount > 0) {
        return { present: true, matched: matchedCount, visible: visibleCount, elapsed: Date.now() - begin, reason: 'visible-found' };
      }
      const elapsed = Date.now() - begin;
      if (!anyInDom && elapsed >= FAST_EXIT_GRACE_MS) {
        return { present: false, matched: 0, visible: 0, elapsed, reason: 'fast-exit-no-dom' };
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return { present: false, matched: lastMatched, visible: 0, elapsed: Date.now() - begin, reason: lastMatched > 0 ? 'timeout-dom-no-visibility' : 'timeout-no-dom' };
  }, { sels: list, deadlineMs: probeMs }).catch((e) => ({ present: true, matched: 0, visible: 0, elapsed: Date.now() - start, reason: 'error:' + (e && e.message || 'unknown') }));
  return result;
}

function matchEntryGate(gates, scenarioUrl) {
  if (!Array.isArray(gates) || !gates.length) return null;
  let host = '';
  try { host = new URL(scenarioUrl).hostname.replace(/^www\./i, '').toLowerCase(); } catch (_) { host = ''; }
  if (!host) return null;
  return gates.find(g =>
    Array.isArray(g.hosts) && g.hosts.some(h => {
      const hh = String(h || '').toLowerCase();
      return hostMatchesGate(host, hh);
    })
  ) || null;
}

module.exports = {
  hostMatchesGate,
  settleNavigation,
  normalizeSelector,
  sleep,
  freezeMedia,
  freezeSvgImages,
  renderSkippedContent,
  freezeAnimations,
  handleCookieConsent,
  handleCookieConsentCustom,
  handleGateConfirm,
  runEntryStep,
  runEntrySteps,
  probeGatePresent,
  acquireGateLock,
  releaseGateLock,
  matchEntryGate,
};
