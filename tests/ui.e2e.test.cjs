'use strict';

// The dashboard end to end, in real Chromium against a real studio server on
// a throwaway data folder: the motion setting, what each screen says, where
// files are, triage with undo, toasts, the New scan form, page fades, the
// history chart, a real scan (pause, completion dialog, focus), phone width
// and axe. Nothing here touches the user's own runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { listenSafe, UNSAFE } = require('./helpers/listen.cjs');

const ROOT = path.join(__dirname, '..');
const { chromium } = require(path.join(ROOT, 'node_modules', 'playwright'));
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js', { paths: [ROOT] }), 'utf8');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  for (let i = 0; i < 20; i += 1) {
    const s = net.createServer();
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    const { port } = s.address();
    await new Promise((r) => s.close(r));
    if (!UNSAFE.has(port)) return port;
  }
  throw new Error('no free port');
}

// ── Fixture runs, written the way the engines write them ─────────────────
function writeRun(dataDir, slug, runId, { siteName, finishedAt, links, pageUrl }) {
  const dir = path.join(dataDir, 'projects', slug, 'runs', runId);
  fs.mkdirSync(dir, { recursive: true });
  const j = (f, v) => fs.writeFileSync(path.join(dir, f), JSON.stringify(v));
  j('run-summary.json', { runId, siteName, finishedAt, startedAt: finishedAt, durationMs: 12000, outcome: 'issues-found', action: 'test', checks: { links: true }, pages: 1, viewports: ['desktop'], findings: { links: links.length } });
  j('run-plan.json', { pages: [{ label: 'home', url: pageUrl }], viewports: [{ label: 'desktop', width: 1440, height: 900 }], checks: { links: true } });
  j('link-results.json', { pages: [{ pageUrl, pageLabel: 'home', links: links.map(([href, category, status]) => ({ href, category, status, text: href.split('/').pop(), devices: ['desktop'] })) }] });
}

function seed(dataDir) {
  // A calm site: one blocked link only (minor).
  writeRun(dataDir, 'calm-site', '20261201-100000', { siteName: 'Calm site', finishedAt: '2026-12-01T10:00:00.000Z', pageUrl: 'https://calm.test/', links: [['https://calm.test/private', 'blocked', 401]] });
  // A busy site with history: a broken link fixed, one kept, one new.
  writeRun(dataDir, 'busy-site', '20261202-100000', { siteName: 'Busy site', finishedAt: '2026-12-02T10:00:00.000Z', pageUrl: 'https://busy.test/', links: [['https://busy.test/a', 'broken', 404], ['https://busy.test/b', 'broken', 404]] });
  writeRun(dataDir, 'busy-site', '20261203-100000', { siteName: 'Busy site', finishedAt: '2026-12-03T10:00:00.000Z', pageUrl: 'https://busy.test/', links: [['https://busy.test/b', 'broken', 404], ['https://busy.test/c', 'broken', 500], ['https://busy.test/d', 'broken', 410], ['https://busy.test/e', 'blocked', 403]] });
}

let dataDir; let configsDir; let server; let base; let site; let siteUrl; let browser;

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-ui-'));
  configsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-ui-cfg-'));
  seed(dataDir);
  // A tiny website to scan: one page with a working and a broken link.
  site = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html lang="en"><head><title>Fixture</title></head><body><main><h1>Fixture shop</h1><p>Hello.</p><a href="/ok">Fine</a> <a href="/gone">Gone</a></main></body></html>');
    } else if (req.url === '/ok') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>ok</title><h1>ok</h1>'); }
    else if (/^\/p\d$/.test(req.url)) {
      // Slow enough that a pause lands while pages are still being inspected.
      setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(`<!doctype html><html lang="en"><title>${req.url}</title><main><h1>Page ${req.url}</h1><a href="/">home</a></main></html>`); }, 400);
    } else { res.writeHead(404); res.end('not found'); }
  });
  await listenSafe(site);
  siteUrl = `http://127.0.0.1:${site.address().port}/`;
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['-e', "require('./cli.js')"], {
    cwd: ROOT,
    env: { ...process.env, STUDIO_PORT: String(port), VQA_SKIP_OPEN: '1', QL_BACKSTOP_DATA_DIR: dataDir, QL_SAVED_CONFIGS_DIR: configsDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i += 1) {
    try { const r = await fetch(`${base}/health`); if (r.ok) break; } catch (_) { /* starting */ }
    if (server.exitCode !== null) throw new Error(`studio exited: ${log.slice(-2000)}`);
    await sleep(250);
  }
  browser = await chromium.launch();
});

test.after(async () => {
  await browser?.close();
  if (server && server.exitCode === null) { server.kill(); await new Promise((r) => server.once('exit', r)); }
  await new Promise((r) => site?.close(r));
  for (const d of [dataDir, configsDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* windows file locks */ } }
});

async function open(hash, { reduced = false, colorScheme = 'light', width = 1440, init = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: reduced ? 'reduce' : 'no-preference', colorScheme });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/${hash}`);
  await settled(page);
  return { ctx, page, errors };
}
// The app keeps a live event stream open, so "network idle" never comes: wait
// for the view to have rendered something real instead.
async function settled(page) {
  await page.waitForLoadState('load');
  await page.waitForFunction(() => { const v = document.querySelector('#view'); const h = v && v.querySelector(':scope > .route-host'); return h && h.children.length && !h.querySelector(':scope > .skeleton, .run-body > .skeleton'); }, null, { timeout: 15000 }).catch(() => {});
}
const html = (page, attr) => page.evaluate((a) => document.documentElement.getAttribute(a), attr);
const cssVar = (page, name) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

test('motion follows the system, the in-app setting overrides it, and both update live', async () => {
  let o = await open('#/');
  assert.equal(await html(o.page, 'data-motion'), 'full');
  assert.equal(await cssVar(o.page, '--move'), '1');
  // The OS switch changes while the app is open.
  await o.page.emulateMedia({ reducedMotion: 'reduce' });
  await o.page.waitForFunction(() => document.documentElement.dataset.motion === 'reduced');
  assert.equal(await cssVar(o.page, '--move'), '0');
  assert.equal(await cssVar(o.page, '--dur-ring'), '0ms');
  assert.deepEqual(o.errors, []);
  await o.ctx.close();

  o = await open('#/', { reduced: true });
  assert.equal(await html(o.page, 'data-motion'), 'reduced', 'system reduce is honoured before any setting');
  await o.ctx.close();

  o = await open('#/', { reduced: true, init: () => localStorage.setItem('ql.motion', 'full') });
  assert.equal(await html(o.page, 'data-motion'), 'full', 'the in-app setting beats the system');
  await o.ctx.close();

  o = await open('#/', { init: () => localStorage.setItem('ql.motion', 'reduced') });
  assert.equal(await html(o.page, 'data-motion'), 'reduced');
  await o.ctx.close();

  o = await open('#/', { init: () => localStorage.setItem('ql.motion', 'banana') });
  assert.equal(await html(o.page, 'data-motion'), 'full', 'an unknown value means follow the system');
  await o.ctx.close();

  // The Settings control.
  o = await open('#/settings');
  const btn = (v) => o.page.locator(`[data-motion-pref="${v}"]`);
  assert.equal(await btn('system').getAttribute('aria-pressed'), 'true');
  await btn('reduced').click();
  assert.equal(await html(o.page, 'data-motion'), 'reduced');
  assert.equal(await o.page.evaluate(() => localStorage.getItem('ql.motion')), 'reduced');
  assert.equal(await btn('reduced').getAttribute('aria-pressed'), 'true');
  assert.equal(await btn('system').getAttribute('aria-pressed'), 'false');
  await o.page.reload();
  assert.equal(await html(o.page, 'data-motion'), 'reduced', 'kept across reloads');
  await o.page.locator('[data-motion-pref="system"]').click();
  assert.equal(await o.page.evaluate(() => localStorage.getItem('ql.motion')), null);
  assert.equal(await html(o.page, 'data-motion'), 'full');
  assert.deepEqual(o.errors, []);
  await o.ctx.close();
});

test('reduced motion keeps fades but drops movement', async () => {
  const o = await open('#/', { reduced: true });
  const frames = await o.page.evaluate(async () => {
    const { enter } = await import('/app/js/motion.js');
    const el = document.createElement('div'); el.textContent = 'x'; document.body.append(el);
    enter(el, { rise: 8, scale: 0.98 });
    const a = el.getAnimations()[0];
    return a ? a.effect.getKeyframes().map((k) => Object.keys(k).filter((x) => !['offset', 'easing', 'composite', 'computedOffset'].includes(x))) : null;
  });
  assert.ok(frames, 'a fade still runs');
  assert.ok(frames.every((keys) => !keys.includes('transform')), `no movement: ${JSON.stringify(frames)}`);
  // Helpers never reject, even on a detached element or a hidden page.
  const results = await o.page.evaluate(async () => {
    const m = await import('/app/js/motion.js');
    const detached = document.createElement('div');
    return Promise.all([m.enter(detached), m.exit(null), m.tint(detached), m.drawLine(null), m.play(detached, [{ opacity: 0 }, { opacity: 1 }], { dur: 0 })]).then((r) => r.length);
  });
  assert.equal(results, 5);
  await o.ctx.close();
});

test('Overview and run pages: calm words for minor issues, urgency for real ones', async () => {
  const o = await open('#/');
  assert.match(await o.page.locator('h1').innerText(), /^Start with Busy site/);
  const calmRow = o.page.locator('tr', { hasText: 'Calm site' }).first();
  assert.match(await calmRow.innerText(), /Minor issues only/);
  const busyRow = o.page.locator('.sites-table tr', { hasText: 'Busy site' }).first();
  assert.match(await busyRow.innerText(), /Issues found/);
  assert.equal(await o.page.locator('.ledger-row').evaluateAll((rows) => rows.filter((r) => r.getAnimations().length).length), 0);

  await o.page.goto(`${base}/#/run/calm-site/20261201-100000`);
  await o.page.waitForSelector('.run-head h1');
  assert.match(await o.page.locator('.run-head h1').innerText(), /Looks good: 1 minor issue left\. Review them\./);
  assert.match(await o.page.locator('.run-site').innerText(), /Minor issues only/);
  // The checks ledger appears at once on every visit.
  assert.equal(await o.page.evaluate(() => [...document.querySelectorAll('.ledger-row')].filter((r) => r.getAnimations().length).length), 0);
  // Where the files are.
  await o.page.waitForFunction(() => document.querySelector('#files .folder-path')?.textContent !== '…');
  const shown = await o.page.locator('#files .folder-path').innerText();
  assert.equal(path.normalize(shown), path.join(dataDir, 'projects', 'calm-site', 'runs', '20261201-100000'));
  assert.deepEqual(o.errors, []);
  await o.ctx.close();
});

test('the storage and open-folder API refuses anything but plain names', async () => {
  const get = (q) => fetch(`${base}/api/storage${q}`).then((r) => r.json());
  assert.equal(path.normalize((await get('')).sites), path.join(dataDir, 'projects'));
  assert.equal((await get('?site=calm-site&run=20261201-100000')).exists, true);
  assert.equal((await get('?site=calm-site&run=29991231-000000')).exists, false);
  for (const q of ['?site=..', '?site=.', '?site=..%2F..', '?site=a%2Fb', '?site=a%5Cb', '?site=calm-site&run=..', `?site=${'x'.repeat(121)}`]) {
    assert.equal((await get(q)).folder, null, q);
  }
  const reveal = (body) => fetch(`${base}/api/reveal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status);
  for (const body of [{ site: '..' }, { site: 'a/b' }, { site: 'calm-site', run: '../..' }, { site: 42 }, { site: 'C:\\Windows' }]) {
    assert.equal(await reveal(body), 400, JSON.stringify(body));
  }
  // Cross-site requests are refused before anything opens.
  const cross = await fetch(`${base}/api/reveal`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
  assert.equal(cross.status, 403);
});

test('triage: the row leaves, focus moves on, Undo and Ctrl+Z bring it back, failures roll back', async () => {
  const o = await open('#/findings/busy-site/20261203-100000');
  const { page } = o;
  await page.waitForSelector('.finding');
  const fps = () => page.locator('#list .finding').evaluateAll((els) => els.map((e) => e.dataset.fp));
  const before = await fps();
  assert.ok(before.length >= 3, `fixture has issues: ${before.length}`);

  // New since the last run: a soft tint once per session, beside the badge.
  const tinted = await page.evaluate(() => [...document.querySelectorAll('.finding')].filter((e) => e.getAnimations().length).length);
  assert.ok(tinted >= 1, 'new issues are tinted on the first visit');

  // Pointer: the Ignore button in the detail pane.
  const first = before[0];
  await page.locator(`.finding[data-fp="${first}"]`).click();
  await page.locator('#detail [data-triage="ignored"]').click();
  await page.waitForFunction((fp) => !document.querySelector(`#list .finding[data-fp="${fp}"]`), first);
  const afterIgnore = await fps();
  assert.equal(afterIgnore.length, before.length - 1);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.fp), afterIgnore[0], 'focus is on the next issue');
  const undo = page.locator('.toast .toast-action', { hasText: 'Undo' }).last();
  await undo.waitFor();
  await undo.click();
  await page.waitForFunction((fp) => !!document.querySelector(`#list .finding[data-fp="${fp}"]`), first);
  assert.deepEqual(await fps(), before, 'Undo restores the list in order');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.fp), first, 'and selects the restored issue');

  // Keyboard: i ignores with no animation; Ctrl+Z undoes.
  await page.locator(`.finding[data-fp="${first}"]`).focus();
  await page.keyboard.press('i');
  await page.waitForFunction((fp) => !document.querySelector(`#list .finding[data-fp="${fp}"]`), first);
  assert.equal(await page.evaluate(() => document.getAnimations().filter((a) => a.effect?.target?.classList?.contains('finding') && a.playState === 'running' && a.effect.getKeyframes().some((k) => 'transform' in k)).length), 0, 'no FLIP after a keyboard triage');
  await page.keyboard.press('Control+z');
  await page.waitForFunction((fp) => !!document.querySelector(`#list .finding[data-fp="${fp}"]`), first);

  // The server refuses: everything goes back and the error is announced.
  await page.route('**/triage', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'disk full' }) }));
  await page.locator(`.finding[data-fp="${first}"]`).click();
  await page.locator('#detail [data-triage="accepted"]').click();
  await page.locator('.toast[role="alert"]', { hasText: 'disk full' }).waitFor();
  await page.waitForFunction((fp) => !!document.querySelector(`#list .finding[data-fp="${fp}"]`), first);
  assert.deepEqual(await fps(), before);
  await page.unroute('**/triage');
  // Nothing was left triaged on disk.
  const triageFile = path.join(dataDir, 'projects', 'busy-site', 'triage.json');
  const saved = fs.existsSync(triageFile) ? JSON.parse(fs.readFileSync(triageFile, 'utf8')) : {};
  assert.equal(Object.values(saved).filter(Boolean).length, 0, JSON.stringify(saved));

  // Undo belongs to the list: leaving the page takes its toast away.
  await page.locator(`.finding[data-fp="${first}"]`).click();
  await page.locator('#detail [data-triage="ignored"]').click();
  await page.locator('.toast .toast-action').last().waitFor();
  await page.evaluate(() => { location.hash = '#/settings'; });
  await page.waitForFunction(() => document.querySelector('#view h1')?.textContent === 'Settings');
  await page.waitForFunction(() => !document.querySelector('.toast:not(.leaving) .toast-action'), null, { timeout: 2000 }).catch(async () => {
    throw new Error(`toasts left: ${await page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => `${t.className}: ${t.textContent}`).join(' | '))}`);
  });
  const clear = await fetch(`${base}/api/sites/busy-site/triage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fingerprint: first, state: null }) });
  assert.equal(clear.status, 200);
  await page.goto(`${base}/#/findings/busy-site/20261203-100000`);

  // Second visit in the same session: no tint.
  await page.reload();
  await page.waitForSelector('.finding');
  await settled(page);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.finding')].filter((e) => e.getAnimations().length).length), 0);
  assert.deepEqual(o.errors, []);
  await o.ctx.close();
});

test('every issue says what to do, and Copy as ticket includes it', async () => {
  const o = await open('#/findings/busy-site/20261203-100000');
  await o.page.waitForSelector('.finding');
  const n = await o.page.locator('#list .finding').count();
  for (let i = 0; i < n; i += 1) {
    await o.page.locator('#list .finding').nth(i).click();
    const text = await o.page.locator('#detail .fix-hint.advice p').innerText();
    assert.ok(text.length > 30, `issue ${i} has advice`);
  }
  await o.ctx.close();
});

test('toasts: at most three, held while hovered, actions run once', async () => {
  const o = await open('#/');
  const { page } = o;
  await page.evaluate(async () => { const { toast } = await import('/app/js/lib.js'); for (let i = 0; i < 6; i += 1) toast(`t${i}`); });
  await sleep(500);
  const showing = await page.locator('#toasts .toast:not(.leaving)').allInnerTexts();
  assert.deepEqual(showing, ['t3', 't4', 't5'], 'the oldest leave first');
  // Held while hovered.
  await page.evaluate(async () => { const { toast } = await import('/app/js/lib.js'); toast('hold me', '', { ms: 500 }); });
  const held = page.locator('#toasts .toast', { hasText: 'hold me' });
  await held.hover();
  await sleep(1200);
  assert.equal(await held.count(), 1, 'still there while the pointer is on it');
  await page.mouse.move(5, 5);
  await held.waitFor({ state: 'detached', timeout: 3000 });
  // An action runs exactly once and dismisses the toast.
  const runs = await page.evaluate(async () => {
    const { toast } = await import('/app/js/lib.js');
    window.__runs = 0;
    toast('act', '', { action: { label: 'Do it', run: () => { window.__runs += 1; } } });
    const b = [...document.querySelectorAll('.toast-action')].pop();
    b.click(); b.click();
    await new Promise((r) => setTimeout(r, 500));
    return [window.__runs, [...document.querySelectorAll('.toast')].filter((t) => t.textContent.includes('act')).length];
  });
  assert.deepEqual(runs, [1, 0]);
  await o.ctx.close();
});

test('New scan: addresses are completed, the name comes from the site, errors follow the form', async () => {
  const o = await open('#/launch', { init: () => localStorage.clear() });
  const { page } = o;
  const urls = page.locator('#urlsRaw');
  await urls.fill('example.com/pricing\nlocalhost:3000\n\n\n\nhttps://ok.example');
  await page.locator('#siteName').focus(); // blur the list
  assert.equal(await urls.inputValue(), 'https://example.com/pricing\nhttp://localhost:3000\n\nhttps://ok.example');
  assert.equal(await page.locator('#siteName').getAttribute('placeholder'), 'example.com');
  assert.match(await page.locator('#url-hint').innerText(), /3 pages on 3 websites/);
  // An error appears on launch and clears as soon as the form is fixed.
  await urls.fill('hello world');
  await page.locator('#launch-btn').click();
  assert.match(await page.locator('#form-error').innerText(), /isn't a web address/);
  assert.equal(await page.locator('#url-hint.is-bad').count(), 1);
  await urls.fill('example.com');
  assert.equal(await page.locator('#form-error').innerText(), '');
  await urls.fill('');
  await page.locator('#launch-btn').click();
  assert.match(await page.locator('#form-error').innerText(), /Add at least one page/);
  assert.match(await page.locator('#sum-unit').innerText(), /page views/);
  assert.equal(page.url().endsWith('#/launch'), true, 'nothing launched');
  await o.ctx.close();
});

test('the search palette opens at once even while Ask status is slow', async () => {
  const o = await open('#/runs');
  const { page } = o;
  // Make the optional Ask probe hang; the palette must not wait for it.
  await page.route('**/api/ask/status', async (route) => {
    await sleep(3000);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: false }) });
  });
  const started = Date.now();
  await page.locator('#top-search').click();
  await page.waitForSelector('.palette-wrap', { timeout: 1500 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1500, `the palette took ${elapsed}ms to open`);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('pal-input')), true, 'the search field has focus');
  // Built-in destinations are usable before sites and runs arrive.
  assert.match(await page.locator('.pal-list').innerText(), /Settings/);
  await page.locator('.pal-input').fill('settings');
  assert.match(await page.locator('.pal-list').innerText(), /Settings/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.palette-wrap').count(), 0);
  assert.deepEqual(o.errors, []);
  await o.ctx.close();
});

test('one address and Enter starts a scan; the whole website is discovered first', async () => {
  const o = await open('#/');
  const { page } = o;
  const sent = [];
  await page.route('**/api/run', (route) => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 202, contentType: 'application/json', body: '{"accepted":true}' }); });
  await page.route('**/api/crawl', (route) => { sent.push({ crawl: route.request().postDataJSON() }); return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, urls: ['https://shop.test/', 'https://shop.test/a', 'https://shop.test/b'], limitsHit: [], failed: 0, durationMs: 900 }) }); });

  // Not an address: said in place, nothing starts.
  await page.locator('#quick-url').fill('hello world');
  await page.keyboard.press('Enter');
  assert.match(await page.locator('#quick-note').innerText(), /isn't a web address/);
  await page.locator('#quick-url').fill('');
  await page.keyboard.press('Enter');
  assert.match(await page.locator('#quick-note').innerText(), /Type the address/);
  assert.equal(sent.length, 0);

  // One page.
  await page.locator('#quick-url').fill('shop.test');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash === '#/live');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].urlsRaw, 'https://shop.test');
  assert.deepEqual([sent[0].checkHealth, sent[0].checkLinks, sent[0].checkImages, sent[0].checkConsole, sent[0].checkA11y, sent[0].checkLayout, sent[0].runAudit, sent[0].checkVisual], [true, true, true, true, true, false, false, false]);
  assert.deepEqual(sent[0].viewportLabels, ['desktop', 'phone']);
  assert.equal(sent[0].siteGroups.length, 1, 'cookie banners are handled as in the full form');

  // Back does not scan again.
  await page.goBack();
  await page.waitForSelector('#launch-form');
  await sleep(500);
  assert.equal(sent.length, 1, 'Back shows the form, it does not relaunch');

  // The whole website: pages are found, then all are scanned.
  await page.goto(`${base}/#/`);
  await page.locator('#quick-url').fill('shop.test');
  await page.locator('[data-scope="site"]').click();
  await page.locator('#quick button[type="submit"]').click();
  await page.waitForFunction(() => location.hash === '#/live');
  assert.equal(sent[1].crawl.maxPages, 25);
  assert.equal(sent[2].urlsRaw.split('\n').length, 3);

  // Discovery fails: nothing is scanned behind the person's back.
  await page.unroute('**/api/crawl');
  await page.route('**/api/crawl', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":false,"error":"blocked"}' }));
  await page.goto(`${base}/#/`);
  await page.locator('#quick-url').fill('shop.test');
  await page.locator('[data-scope="site"]').click();
  await page.locator('#quick button[type="submit"]').click();
  await page.waitForFunction(() => /could not be found/.test(document.querySelector('#form-error')?.textContent || ''));
  assert.equal(sent.length, 3);
  assert.deepEqual(o.errors, []);
  await o.ctx.close();
});

test('New scan: one choice of depth sets checks and screens, and shows when they are your own mix', async () => {
  const o = await open('#/launch', { init: () => localStorage.clear() });
  const { page } = o;
  const picked = () => page.locator('[name="depth"]:checked').evaluateAll((els) => els.map((e) => e.value));
  assert.deepEqual(await picked(), ['standard']);
  assert.equal(await page.locator('#customise').getAttribute('open'), null, 'the switches start folded');
  await page.locator('#urlsRaw').fill('example.com');
  assert.match(await page.locator('[data-time="quick"]').innerText(), /^about \d+ (s|min)$/);
  await page.locator('[name="depth"][value="full"]').check({ force: true });
  assert.match(await page.locator('#customise-note').innerText(), /8 checks, 3 screens/);
  await page.locator('#customise > summary').click();
  assert.equal(await page.locator('#checkVisual').isChecked(), true);
  await page.locator('#checkVisual').uncheck({ force: true });
  assert.deepEqual(await picked(), []);
  assert.match(await page.locator('#customise-note').innerText(), /Your own mix: 7 checks/);
  // Everything off is refused, and the folded part it is about opens.
  await page.locator('#customise > summary').click();
  await page.evaluate(() => { for (const c of document.querySelectorAll('.check-card input:checked')) c.click(); });
  await page.locator('#launch-btn').click();
  assert.match(await page.locator('#form-error').innerText(), /at least one thing/);
  assert.notEqual(await page.locator('#customise').getAttribute('open'), null);
  await o.ctx.close();
});

test('dialogs: Enter in a field confirms, Escape and Cancel do not, danger is never focused', async () => {
  const o = await open('#/');
  const { page } = o;
  const ask = (code) => page.evaluate(async (c) => { const l = await import('/app/js/lib.js'); window.__a = 'open'; (c === 'text' ? l.askText('Name it', 'Name', 'First', 'Save') : l.askConfirm('Delete?', 'For good.', 'Delete', { danger: true })).then((v) => { window.__a = v; }); }, code);
  await ask('text');
  await page.keyboard.type('Second');
  await page.keyboard.press('Enter');
  await page.waitForFunction((v) => window.__a === v, 'Second', { timeout: 2000 });
  await ask('text');
  await page.keyboard.press('Escape');
  await page.waitForFunction((v) => window.__a === v, null, { timeout: 2000 });
  await ask('confirm');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Cancel');
  await page.keyboard.press('Enter');
  await page.waitForFunction((v) => window.__a === v, false, { timeout: 2000 });
  await ask('confirm');
  await page.locator('#ask-ok').click();
  await page.waitForFunction((v) => window.__a === v, true, { timeout: 2000 });
  assert.equal(await page.locator('dialog').count(), 0);
  await o.ctx.close();
});

test('deleting a run asks first, removes only that run, and every list follows at once', async () => {
  writeRun(dataDir, 'scrap-site', '20261101-100000', { siteName: 'Scrap site', finishedAt: '2026-11-01T10:00:00.000Z', pageUrl: 'https://scrap.test/', links: [['https://scrap.test/a', 'broken', 404]] });
  writeRun(dataDir, 'scrap-site', '20261102-100000', { siteName: 'Scrap site', finishedAt: '2026-11-02T10:00:00.000Z', pageUrl: 'https://scrap.test/', links: [['https://scrap.test/a', 'broken', 404]] });
  const issues = () => fetch(`${base}/api/runs/scrap-site/20261102-100000/issues`).then((r) => r.json());
  assert.equal((await issues()).issues[0].status, 'ongoing', 'seen in the earlier run');
  // Triage changes the answer although the run did not change.
  const fp = (await issues()).issues[0].fingerprint;
  await fetch(`${base}/api/sites/scrap-site/triage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fingerprint: fp, state: 'ignored' }) });
  assert.equal((await issues()).issues[0].triage.state, 'ignored', 'remembered answers follow triage');

  const o = await open('#/run/scrap-site/20261101-100000');
  const { page } = o;
  await page.locator('#delete-run').click();
  await page.locator('dialog.ask .btn', { hasText: 'Cancel' }).click();
  assert.equal(fs.existsSync(path.join(dataDir, 'projects', 'scrap-site', 'runs', '20261101-100000')), true);
  await page.locator('#delete-run').click();
  await page.locator('#ask-ok').click();
  await page.waitForFunction(() => location.hash === '#/runs');
  assert.equal(fs.existsSync(path.join(dataDir, 'projects', 'scrap-site', 'runs', '20261101-100000')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'projects', 'scrap-site', 'runs', '20261102-100000')), true);
  assert.equal((await issues()).issues[0].status, 'new', 'its history is recomputed without the deleted run');
  const del = (p) => fetch(base + p, { method: 'DELETE' }).then((r) => r.status);
  for (const p of ['/api/runs/scrap-site/..', '/api/sites/..%2F..', '/api/sites/nope', '/api/runs/scrap-site/20991231-000000', '/api/sites/.']) assert.equal(await del(p), 404, p);
  assert.equal(await del('/api/sites/scrap-site'), 200);
  assert.equal(fs.existsSync(path.join(dataDir, 'projects', 'scrap-site')), false);
  const names = (await fetch(`${base}/api/sites`).then((r) => r.json())).map((s) => s.slug);
  assert.ok(!names.includes('scrap-site') && names.includes('busy-site'));
  await o.ctx.close();
});

test('pages fade in on a click, not from the keyboard, and not between tabs of one run', async () => {
  const o = await open('#/');
  const { page } = o;
  await page.evaluate(() => { window.__faded = false; const v = document.querySelector('#view'); const orig = v.animate.bind(v); v.animate = (...a) => { window.__faded = true; return orig(...a); }; });
  await page.locator('#nav-links a[href="#/runs"]').click();
  await page.waitForFunction(() => location.hash === '#/runs' && document.querySelector('#view h1'));
  await page.waitForFunction(() => window.__faded === true, null, { timeout: 3000 });
  await page.evaluate(() => Promise.all(document.querySelector('#view').getAnimations().map((a) => a.finished)));
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#view')).opacity), '1', 'ends fully visible');
  await page.evaluate(() => { window.__faded = false; });
  await page.locator('#nav-links a[href="#/settings"]').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash === '#/settings' && document.querySelector('#view h1'));
  await sleep(50);
  assert.equal(await page.evaluate(() => window.__faded), false, 'keyboard navigation is instant');
  // Tabs inside one run: instant.
  await page.goto(`${base}/#/run/busy-site/20261203-100000`);
  await page.waitForFunction(() => location.hash.startsWith('#/run/') && document.querySelector('.tabs a') && document.querySelector('.ledger-row'));
  await page.locator('.tabs a[href^="#/findings/"]').click({ timeout: 5000 }).catch(async (e) => {
    throw new Error(`${e.message.split(/\r?\n/)[0]} | now at ${await page.evaluate(() => location.hash + ' :: ' + document.querySelector('#view').innerText.slice(0, 160))}`);
  });
  await page.waitForFunction(() => location.hash.startsWith('#/findings/') && document.querySelector('.finding, .empty'));
  await page.evaluate(() => { window.__faded = false; const v = document.querySelector('#view'); const orig = v.animate.bind(v); v.animate = (...a) => { window.__faded = true; return orig(...a); }; });
  await page.locator('.tabs a[href^="#/run/"]').click({ timeout: 5000 });
  await page.waitForFunction(() => location.hash.startsWith('#/run/') && document.querySelector('.ledger-row'));
  await sleep(50);
  assert.equal(await page.evaluate(() => window.__faded), false, 'switching tabs inside a run is instant');
  assert.deepEqual(o.errors, []);
  await o.ctx.close();
});

test('fast navigation: a slow page never paints over the one that replaced it', async () => {
  const o = await open('#/');
  const { page } = o;
  // Hold every API answer for a moment so pages are still loading when the next one starts.
  await page.route('**/api/**', async (route) => { await sleep(150); await route.continue(); });
  for (let round = 0; round < 3; round += 1) {
    await page.evaluate(async () => {
      for (const h of ['#/run/busy-site/20261203-100000', '#/findings/busy-site/20261203-100000', '#/site/busy-site', '#/settings']) {
        location.hash = h;
        await new Promise((r) => setTimeout(r, 20));
      }
    });
    await page.waitForFunction(() => document.querySelector('#view h1')?.textContent === 'Settings', null, { timeout: 10000 });
    await sleep(900); // longer than any held request: stale pages have finished by now
    assert.equal(await page.evaluate(() => document.querySelectorAll('#view > .route-host').length), 1);
    assert.equal(await page.evaluate(() => document.querySelector('#view h1').textContent), 'Settings');
    assert.equal(await page.title(), 'Settings · QualityLens');
    assert.equal(await page.locator('#view .finding, #view .ledger-row, #view svg.chart').count(), 0, 'nothing from the earlier pages');
  }
  // The Issues page's keyboard shortcuts were cleaned up with it: "i" here does nothing.
  await page.keyboard.press('i');
  assert.deepEqual(o.errors, []);
  await o.ctx.close();
});

test('the history chart draws once per session', async () => {
  const o = await open('#/site/busy-site');
  const { page } = o;
  await page.waitForSelector('svg.chart path.line');
  const drawing = await page.evaluate(() => [...document.querySelectorAll('svg.chart path.line')].filter((p) => p.getAnimations().length).length);
  assert.ok(drawing >= 1, 'lines draw on the first visit');
  await page.reload();
  await page.waitForSelector('svg.chart path.line');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('svg.chart path.line')].filter((p) => p.getAnimations().length).length), 0, 'and are simply there afterwards');
  // Reduced motion: no line sweeps.
  const r = await open('#/site/busy-site', { reduced: true });
  await r.page.waitForSelector('svg.chart path.line');
  const sweeps = await r.page.evaluate(() => document.getAnimations().filter((a) => a.effect.getKeyframes().some((k) => 'strokeDashoffset' in k)).length);
  assert.equal(sweeps, 0);
  await r.ctx.close();
  await o.ctx.close();
});

test('a real scan: named after its site, can be paused, finishes in an accessible dialog', { timeout: 240000 }, async () => {
  const o = await open('#/launch', { init: () => localStorage.clear() });
  const { page } = o;
  const host = siteUrl.replace(/^http:\/\//, '').replace(/\/$/, '');
  await page.locator('#urlsRaw').fill([`${host}/`, `${host}/p1`, `${host}/p2`, `${host}/p3`, `${host}/p4`].join('\n'));
  // Keep it quick: page health and links, desktop only.
  await page.locator('#customise > summary').click();
  for (const id of ['checkImages', 'checkConsole', 'checkA11y']) { const box = page.locator(`#${id}`); if (await box.isChecked()) await box.uncheck({ force: true }); }
  const phone = page.locator('[data-vp="phone"]');
  if ((await phone.getAttribute('aria-pressed')) === 'true') await phone.click();
  await page.locator('#launch-btn').click();
  await page.waitForFunction(() => location.hash === '#/live');
  await page.waitForSelector('#pause-btn');

  // Live view a11y: progress is announced at milestones, the log is not read line by line.
  assert.equal(await page.locator('#live-announce').getAttribute('role'), 'status');
  assert.equal(await page.locator('#console').getAttribute('aria-live'), 'off');
  assert.equal(await page.locator('#stage-label').getAttribute('aria-live'), null);

  // Pause freezes the screen; the scan carries on. Pause once a tile has
  // finished, so Resume has to repaint finished and unfinished tiles alike.
  await page.waitForFunction(() => document.querySelector('.tile[class*="v-"]'), null, { timeout: 60000 });
  await page.locator('#pause-btn').click();
  assert.equal(await page.locator('#pause-btn').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#paused-note').isVisible(), true);
  const t0 = await page.locator('#timer').innerText();
  await sleep(2200);
  if (await page.locator('#pause-btn').count()) assert.equal(await page.locator('#timer').innerText(), t0, 'the timer stops while paused');
  if (await page.locator('#pause-btn').count()) await page.locator('#pause-btn').click();

  // The completion dialog.
  const dialog = page.locator('.finale[role="dialog"]');
  await dialog.waitFor({ timeout: 180000 });
  assert.equal(await page.locator('#pause-btn').count(), 0, 'nothing to pause once finished');
  assert.equal(await page.evaluate(() => document.querySelector('.shell').hasAttribute('inert')), true, 'the app behind is inert');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('.finale')), true, 'focus is in the dialog');
  const score = page.locator('.finale-score b');
  if (await score.count()) {
    assert.match(await score.getAttribute('aria-label'), /^Score \d+ of 100$/);
    await page.waitForFunction(() => { const b = document.querySelector('.finale-score b'); return b && b.textContent === b.dataset.count; }, null, { timeout: 3000 });
  }
  for (let i = 0; i < 8; i += 1) await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('.finale')), true, 'Tab stays in the dialog');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('.finale')), true);
  // Every page view that was inspected (some while the screen was paused) shows as finished.
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.tile .wait')].map((w) => w.textContent)), [], 'no tile left waiting after pause and resume');
  assert.equal(await page.locator('.tile.has-img, .tile[class*="v-"]').count(), 5);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 2000 });
  assert.equal(await page.evaluate(() => document.querySelector('.shell').hasAttribute('inert')), false);

  // Named after the website.
  const runs = await fetch(`${base}/api/runs`).then((r) => r.json());
  assert.equal(runs[0].siteName, '127.0.0.1');
  assert.deepEqual(o.errors, []);
  await o.ctx.close();
});

test('no sideways scrolling at phone width, and axe finds nothing, light and dark', { timeout: 180000 }, async () => {
  const screens = ['#/', '#/launch', '#/settings', '#/help', '#/runs', '#/live', '#/run/busy-site/20261203-100000', '#/findings/busy-site/20261203-100000', '#/accessibility/busy-site/20261203-100000', '#/changes/busy-site/20261203-100000', '#/map/busy-site/20261203-100000', '#/monitors', '#/journeys', '#/api', '#/site/busy-site', '#/run/calm-site/20261201-100000'];
  const phone = await open('#/', { width: 375 });
  for (const hash of screens) {
    await phone.page.goto(`${base}/${hash}`);
    await settled(phone.page);
    const [sw, iw, wide] = await phone.page.evaluate(() => [document.documentElement.scrollWidth, innerWidth,
      [...document.querySelectorAll('body *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && !(el.parentElement && el.parentElement.getBoundingClientRect().right > innerWidth + 1); }).slice(0, 4).map((el) => `${el.tagName}.${el.className}`)]);
    assert.ok(sw <= iw, `${hash}: ${sw}px wide at ${iw}px: ${wide.join(', ')}`);
    // The compact run header pins actions to a second column on desktop; on a
    // phone that must not squeeze the title into a one-character strip.
    const [titleW, headW] = await phone.page.evaluate(() => [document.querySelector('.run-head .run-title')?.getBoundingClientRect().width || 0, document.querySelector('.run-head')?.getBoundingClientRect().width || 0]);
    if (headW) assert.ok(titleW > headW * 0.6, `${hash}: run title is ${Math.round(titleW)}px in a ${Math.round(headW)}px header`);
  }
  await phone.ctx.close();
  for (const colorScheme of ['light', 'dark']) {
    const o = await open('#/', { colorScheme });
    for (const hash of screens) {
      await o.page.goto(`${base}/${hash}`);
      await settled(o.page);
      await sleep(300);
      await o.page.evaluate(AXE);
      const v = await o.page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }).then((r) => r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')}`)));
      assert.deepEqual(v, [], `${colorScheme} ${hash}`);
    }
    assert.deepEqual(o.errors, []);
    await o.ctx.close();
  }
});
