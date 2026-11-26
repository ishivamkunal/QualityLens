"use strict";
// Yield on every viewport so IntersectionObserver and deferred widgets can run.
module.exports = async function scrollLazy(page, options = {}) {
  const result = await page.evaluate(async ({ timeout, dwellMs }) => {
    const started = Date.now();
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const height = () => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
    const originalBehavior = document.documentElement.style.scrollBehavior;
    const originalPriority = document.documentElement.style.getPropertyPriority('scroll-behavior');
    document.documentElement.style.setProperty('scroll-behavior', 'auto', 'important');
    let steps = 0, reachedBottom = false;
    try {
      for (let y = 0; Date.now() - started < timeout; ) {
        const bottom = Math.max(0, height() - innerHeight);
        window.scrollTo(0, Math.min(y, bottom));
        steps++;
        await sleep(dwellMs);
        if (scrollY + innerHeight >= height() - 2) {
          await sleep(dwellMs);
          if (scrollY + innerHeight >= height() - 2) { reachedBottom = true; break; }
        }
        y = Math.min(scrollY + Math.max(200, Math.floor(innerHeight * 0.75)), Math.max(0, height() - innerHeight));
      }
    } finally {
      window.scrollTo(0, 0);
      await sleep(dwellMs);
      if (originalBehavior) document.documentElement.style.setProperty('scroll-behavior', originalBehavior, originalPriority);
      else document.documentElement.style.removeProperty('scroll-behavior');
    }
    return { reachedBottom, steps, height: height(), elapsedMs: Date.now() - started };
  }, { timeout: Math.max(250, options.timeout || 12000), dwellMs: Math.max(100, options.dwellMs || 200) });
  page.__qualityLensLazy = { ...result, url: page.url() };
  return result;
};
