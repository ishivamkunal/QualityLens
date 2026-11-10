'use strict';

try {
  require('../../../stealth-patch.js');
} catch (_) {}

/**
 * engines/visual/runtime/session-login.js
 *
 * ONE-TIME inner-login for login-portal sites.
 *
 * Login-portal sites (e.g. external SSO providers) do NOT show an inline login form
 * on content pages — a gated URL simply returns "Access denied". Login can only
 * be started from a dedicated entry page, and the provider's redirect_uri is a
 * fixed landing page. Therefore a per-page login can never land on the right
 * content page.
 *
 * Correct model:
 *   1. Log in ONCE, up front.
 *   2. Save the resulting session cookies.
 *   3. Inject them before every scenario navigates (runtime-before.js), so each
 *      content URL loads already authenticated.
 *
 * Credentials arrive as function arguments (from the Studio server's in-memory
 * run payload) and are typed with real key events. They are NEVER written to
 * disk and NEVER logged. Only cookies are persisted.
 *
 * Fail-open: a failed login yields no cookies for that origin — capture proceeds
 * and the user sees the access-denied screen (honest signal), never a crash.
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const browserProfile = require('../../../utils/browser-profile');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sanitizeCookie(c) {
  const out = { name: c.name, value: c.value, domain: c.domain, path: c.path || '/' };
  if (typeof c.expires === 'number' && c.expires > 0) out.expires = c.expires;
  if (c.httpOnly) out.httpOnly = true;
  if (c.secure) out.secure = true;
  if (c.sameSite && ['Strict', 'Lax', 'None'].includes(c.sameSite)) out.sameSite = c.sameSite;
  return out;
}

async function looksGated(page) {
  try {
    return await page.evaluate(() => {
      const t = (document.title || '').toLowerCase();
      if (/access denied|kein zugriff|accès refusé|acces refuse|zugriff verweigert/.test(t)) return true;
      const h1 = (document.querySelector('h1') && document.querySelector('h1').innerText || '').toLowerCase();
      if (/kein zugriff|access denied|accès refusé|nicht autorisiert|not authorized|not authorised/.test(h1)) return true;
      if (document.querySelector('#email') && document.querySelector('#password')) return true;
      if (document.querySelector('#SignIn') && /\/login(\/|$|\?)/.test(location.pathname)) return true;
      return false;
    });
  } catch (_) { return false; }
}

/**
 * Perform ONE login against a single origin and return its app-origin cookies.
 */
async function loginOne(lg, { executablePath, engineArgs, say }) {
  const {
    credentialKey = '',
    appOrigin = '',
    loginStartUrl = '',
    verifyUrl = '',
    signInSelector = '',
    userSelector = '',
    passSelector = '',
    submitSelector = '',
    rememberMeSelector = '',
    user = '',
    pass = '',
    formTimeoutMs = 25000,
    navTimeoutMs = 30000,
  } = lg;

  // Resolve credential priority:
  // 1. Command line arguments of the running process
  // 2. Environment variables: LOGIN_EMAIL and LOGIN_PASSWORD
  // 3. config.json fallback (never saved to disk, read in-memory)
  let resolvedUser = process.argv[2] || process.env.LOGIN_EMAIL || user;
  let resolvedPass = process.argv[3] || process.env.LOGIN_PASSWORD || pass;

  if (!resolvedUser || !resolvedPass) {
    let configObj = {};
    const possiblePaths = [
      path.resolve(__dirname, '../../config.json'),
      path.resolve(__dirname, '../../../config.json'),
      path.resolve(process.cwd(), 'config.json')
    ];
    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        try {
          configObj = JSON.parse(fs.readFileSync(p, 'utf8'));
          break;
        } catch (_) {}
      }
    }
    if (!resolvedUser) resolvedUser = configObj.email || configObj.username || '';
    if (!resolvedPass) resolvedPass = configObj.password || '';
  }

  if (!resolvedUser) return { key: credentialKey, ok: false, reason: 'no credentials' };
  if (!loginStartUrl) return { key: credentialKey, ok: false, reason: 'no login start URL' };

  let browser = null;
  try {
    browser = await chromium.launch(browserProfile.launchOptions({
      headless: true,
      executablePath: executablePath || undefined,
      channel: executablePath ? undefined : 'msedge',
      args: engineArgs || [],
    }));
    const context = await browser.newContext(browserProfile.contextOptions());
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => false });
    });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(navTimeoutMs);
    await page.setViewportSize({ width: 1440, height: 900 });

    const seeSel = async (sel, ms) => {
      if (!sel) return false;
      try { await page.waitForSelector(sel, { state: 'visible', timeout: ms }); return true; }
      catch (_) { return false; }
    };
    const dbg = (m) => say(`[session-login:${credentialKey}] ${m}`);
    const appHost = (() => { try { return new URL(appOrigin || loginStartUrl).hostname.toLowerCase(); } catch (_) { return ''; } })();
    const curHost = () => { try { return new URL(page.url()).hostname.toLowerCase(); } catch (_) { return ''; } };

    const USEL = userSelector || '#email, input[type="email"], #username, #edit-name, input[name="username"], input[name="email"], input[name="login"]';
    const PSEL = passSelector || '#password, input[type="password"], #edit-pass, input[name="password"], input[name="pass"]';
    const SSEL = submitSelector || '#continue, #next, button[type="submit"], input[type="submit"], #edit-submit';

    // 1. Open the login entry point
    await page.goto(loginStartUrl, { waitUntil: 'networkidle', timeout: navTimeoutMs }).catch(() => {});
    dbg(`opened login page → ${curHost()}`);

    // 2. Accept cookie banner if present
    for (const sel of ['#onetrust-accept-btn-handler', '#accept-recommended-btn-handler']) {
      try { const b = await page.$(sel); if (b) { await b.click(); await sleep(800); dbg('cookie banner accepted'); break; } } catch (_) { /* ignore */ }
    }

    // 3. Reach the credential form
    let hasForm = await seeSel(PSEL, 2500);
    if (!hasForm && signInSelector && await seeSel(signInSelector, 6000)) {
      dbg('clicking sign-in → awaiting SSO redirect');
      await Promise.all([
        page.waitForLoadState('domcontentloaded', { timeout: navTimeoutMs }).catch(() => null),
        page.click(signInSelector).catch(() => {}),
      ]);
      hasForm = await seeSel(PSEL, formTimeoutMs);
    }
    if (!hasForm) return { key: credentialKey, ok: false, landed: page.url(), reason: `login form not reached (on ${curHost()})` };
    dbg(`credential form reached on ${curHost()}`);

    // 4. Fill credentials with real key events
    const clearAndType = async (sel, text) => {
      await page.click(sel).catch(() => {});
      await page.keyboard.down('Control'); await page.keyboard.press('A'); await page.keyboard.up('Control');
      await page.keyboard.press('Delete');
      await page.type(sel, text, { delay: 80 });
    };
    if (await seeSel(USEL, 2000)) await clearAndType(USEL, resolvedUser);
    if (await seeSel(PSEL, 2000)) await clearAndType(PSEL, resolvedPass);
    dbg('credentials entered');

    if (rememberMeSelector) {
      try {
        await page.$eval(rememberMeSelector, (el) => { if (el && !el.checked) el.click(); });
        dbg('remember-me selected');
      } catch (_) { /* not present → fine */ }
    }

    // 5. Submit and await multi-hop OAuth return
    dbg('submitting login');
    let submitted = false;
    if (await seeSel(SSEL, 2000)) {
      await Promise.all([
        page.waitForLoadState('load', { timeout: navTimeoutMs }).catch(() => null),
        page.click(SSEL).then(() => { submitted = true; }).catch(() => {}),
      ]);
    }
    if (!submitted) {
      try {
        await Promise.all([
          page.waitForLoadState('load', { timeout: navTimeoutMs }).catch(() => null),
          page.focus(PSEL).then(() => page.keyboard.press('Enter')).then(() => { submitted = true; }).catch(() => {}),
        ]);
      } catch (_) { /* ignore */ }
    }

    // 6. Wait to return to the app host
    const returnDeadline = Date.now() + navTimeoutMs;
    while (Date.now() < returnDeadline) {
      const h = curHost();
      if (h && appHost && (h === appHost || h.endsWith('.' + appHost.replace(/^www\./, '')))) break;
      await sleep(500);
    }
    dbg(`after submit, landed on ${curHost()} (${page.url().slice(0, 90)})`);
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    await sleep(2000);

    // 7. Verify by loading a real content URL
    if (verifyUrl) {
      await page.goto(verifyUrl, { waitUntil: 'load', timeout: navTimeoutMs }).catch(() => {});
      await sleep(1200);
      const gated = await looksGated(page);
      dbg(`verify ${verifyUrl.slice(0, 80)} → ${gated ? 'STILL GATED' : 'content OK'} (title="${(await page.title().catch(() => '')).slice(0, 60)}")`);
      if (gated) {
        return { key: credentialKey, ok: false, landed: page.url(), reason: `still access-denied after login on ${curHost()} (check credentials / MFA / bot-check)` };
      }
    }

    // 8. Collect app-origin cookies
    const urls = [appOrigin, verifyUrl].filter(Boolean);
    let raw = [];
    try { raw = await context.cookies(urls.length ? urls : undefined); }
    catch (_) { raw = await context.cookies().catch(() => []); }
    const cookies = raw.map(sanitizeCookie).filter((c) => c.name && c.domain);

    return { key: credentialKey, ok: cookies.length > 0, landed: page.url(), cookies, reason: cookies.length ? '' : 'no session cookies captured' };
  } catch (e) {
    return { key: credentialKey, ok: false, reason: (e && e.message ? e.message : 'login error').slice(0, 160) };
  } finally {
    if (browser) { try { await browser.close(); } catch (_) { /* ignore */ } }
  }
}

/**
 * Establish sessions for every login descriptor and write the merged cookie set
 * to `cookiePath` (BackstopJS format: a flat array of cookie objects).
 */
async function establishSessions({ logins, cookiePath, executablePath, engineArgs, log }) {
  const say = (m) => { try { if (log) log(m); } catch (_) { /* ignore */ } };
  const results = [];
  const all = [];
  for (const lg of (logins || [])) {
    const r = await loginOne(lg, { executablePath, engineArgs, say });
    results.push(r);
    if (r.ok && Array.isArray(r.cookies)) all.push(...r.cookies);
  }
  const seen = new Map();
  for (const c of all) seen.set(`${c.name}|${c.domain}|${c.path}`, c);
  const arr = Array.from(seen.values());
  try { fs.writeFileSync(cookiePath, JSON.stringify(arr, null, 2), 'utf8'); }
  catch (e) { say(`[session-login] could not write cookie file: ${e.message}`); }
  return { results, cookieCount: arr.length };
}

module.exports = { establishSessions, loginOne, sanitizeCookie };
