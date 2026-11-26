"use strict";
const assertPageAccess = require('./page-access');
const scrollLazy = require('./lazy-load');
module.exports = async function stabilize(page, options = {}) {
  const access = await assertPageAccess(page);
  if (options === false) return { enabled: false, access };
  const timeout = Math.max(500, Math.min(45000, options.timeout || 20000));
  const quiet = Math.max(100, Math.min(2000, options.quietMs || 500));
  const start = Date.now();
  let lazy = null;
  if (options.scrollLazy !== false) {
    const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0));
    const previous = page.__qualityLensLazy;
    lazy = previous?.url === page.url() && previous.reachedBottom && previous.height === height
      ? previous
      : await scrollLazy(page, { timeout: Math.min(12000, timeout * 0.6), dwellMs: options.scrollDwellMs || 200 });
  }
  // Keep animation names: animation:none can strand scroll-reveal content at
  // opacity:0, and prevents its animation completion handlers from running.
  await page.addStyleTag({ content: '*,*::before,*::after{animation-duration:0.001ms!important;animation-delay:0ms!important;transition-duration:0ms!important;transition-delay:0ms!important;caret-color:transparent!important}html{scroll-behavior:auto!important}' });
  const remaining = Math.max(1, timeout - (Date.now() - start));
  const evidence = await page.evaluate(async ({ timeout, quiet, ignoreSelectors }) => {
    const deadline = Date.now() + timeout;
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const ignored = element => ignoreSelectors.some(selector => element?.closest(selector));
    const visible = element => {
      if (ignored(element)) return false;
      const r = element.getBoundingClientRect(), style = getComputedStyle(element);
      return r.width > 0 && r.height > 0 && r.right > 0 && r.left < innerWidth && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const bounded = async promise => {
      let timer;
      try { return await Promise.race([promise.then(() => true, () => false), new Promise(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())); })]); }
      finally { clearTimeout(timer); }
    };
    let lastMutation = Date.now();
    const observer = new MutationObserver(records => {
      if (records.some(record => !ignored(record.target.nodeType === 1 ? record.target : record.target.parentElement))) lastMutation = Date.now();
    });
    observer.observe(document.documentElement, { attributes: true, childList: true, subtree: true, characterData: true });
    let fonts = false, images = false, backgrounds = true;
    const backgroundImages = new Map();
    let pendingImages = [], brokenImages = [], domQuiet = false, decoded = false;
    try {
      fonts = await bounded(document.fonts?.ready || Promise.resolve());
      while (Date.now() < deadline) {
        const candidates = [...document.images].filter(visible);
        pendingImages = candidates.filter(img => !img.complete);
        brokenImages = candidates.filter(img => img.complete && img.naturalWidth === 0);
        // Include CSS hero/background assets rather than only eager <img>s.
        for (const element of document.querySelectorAll('*')) {
          if (!visible(element)) continue;
          for (const match of getComputedStyle(element).backgroundImage.matchAll(/url\(["']?(.+?)["']?\)/g)) {
            if (backgroundImages.has(match[1])) continue;
            const img = new Image(); img.src = match[1]; backgroundImages.set(match[1], img);
          }
        }
        const pendingBackgrounds = [...backgroundImages.values()].filter(img => !img.complete);
        backgrounds = pendingBackgrounds.length === 0;
        images = pendingImages.length === 0;
        fonts = document.fonts?.status !== 'loading';
        domQuiet = Date.now() - lastMutation >= quiet;
        if (fonts && images && backgrounds && domQuiet) {
          decoded = await bounded(Promise.all([...candidates, ...backgroundImages.values()].filter(img => img.naturalWidth > 0).map(img => img.decode?.().catch(() => {}))));
          break;
        }
        await sleep(75);
      }
    } finally { observer.disconnect(); }
    return { fonts, images, backgrounds, decoded, domQuiet, pendingImages: pendingImages.map(img => img.currentSrc || img.src), brokenImages: brokenImages.length, pendingBackgrounds: [...backgroundImages.values()].filter(img => !img.complete).map(img => img.src) };
  }, { timeout: remaining, quiet, ignoreSelectors: options.ignoreSelectors || [] });
  const result = { enabled: true, access, lazy, ...evidence, elapsedMs: Date.now() - start };
  result.ready = result.fonts && result.images && result.backgrounds && result.decoded && result.domQuiet && (!lazy || lazy.reachedBottom);
  if (options.strict !== false && !result.ready) throw new Error('Page did not stabilize within the capture budget: ' + JSON.stringify(result));
  return result;
};
