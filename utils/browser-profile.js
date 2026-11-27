'use strict';
// Preserve the suite's existing compatibility identity in one place. This is
// a browser profile, not an assurance that a site's WAF will grant access.
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const HEADERS = { 'Accept-Language': 'en-US,en;q=0.9' };
// TLS errors are ignored by default because staging and preview sites often
// use self-signed certificates; `strictTls` (Settings → per run) enforces them.
// bypassCSP: the stabiliser injects <style> rules (freeze animations, hide
// sticky bars, render content-visibility sections). A strict site CSP
// (validation: www.gov.uk, style-src 'self') blocked them and failed the
// capture outright. Test browsers routinely bypass the page's CSP; the page
// still renders the same, and nothing here is persisted.
const contextOptions = (opts = {}) => ({ userAgent: USER_AGENT, locale: 'en-US', extraHTTPHeaders: { ...HEADERS }, ignoreHTTPSErrors: !opts.strictTls, bypassCSP: true });
const launchOptions = (options = {}) => ({
  ...options,
  headless: true,
  ignoreDefaultArgs: [...new Set([...(options.ignoreDefaultArgs || []), '--headless'])],
  args: [...new Set([...(options.args || []).filter(arg => !arg.startsWith('--headless')), '--headless=new'])],
});
module.exports = { USER_AGENT, HEADERS, contextOptions, launchOptions };
