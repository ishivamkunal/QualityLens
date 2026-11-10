'use strict';
const { USER_AGENT } = require('./utils/browser-profile');

console.error(`[stealth-patch] Loaded in process ${process.pid} (${process.title || 'node'})`);

try {
  const playwright = require('playwright');
  console.error(`[stealth-patch] Playwright found, applying patch...`);
  const originalLaunch = playwright.chromium.launch;
  playwright.chromium.launch = async function (options = {}) {
    // Force standard stealth flags in launch arguments
    const originalArgs = options.args || [];
    const stealthArgs = [
      '--disable-blink-features=AutomationControlled',
      `--user-agent=${USER_AGENT}`,
    ];
    options.args = [...new Set([...originalArgs, ...stealthArgs])];

    const browser = await originalLaunch.call(playwright.chromium, options);
    
    // Monkey-patch newContext to inject userAgent and disable navigator.webdriver
    const originalNewContext = browser.newContext;
    browser.newContext = async function (contextOptions = {}) {
      contextOptions.userAgent = contextOptions.userAgent || USER_AGENT;
      
      const context = await originalNewContext.call(browser, contextOptions);
      
      // Inject navigator.webdriver = false
      await context.addInitScript(() => {
        const descriptor = Object.getOwnPropertyDescriptor(navigator, 'webdriver');
        if (!descriptor || descriptor.configurable) {
          Object.defineProperty(navigator, 'webdriver', { get: () => false, configurable: true });
        }
      });
      
      return context;
    };
    return browser;
  };
} catch (_) {
  // If playwright is not available in the requiring process, fail silently
}
