'use strict';

// The score, findings and site map the app shows are derived from the files a
// run leaves behind. These tests build a run folder by hand and check each.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scoreRun, buildFindings, buildGraph, readPlan, thumbName } = require('../engines/report/insights');

function makeRun() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-run-'));
  const runDir = path.join(dir, '20261111-120000');
  fs.mkdirSync(path.join(runDir, 'scan-thumbs'), { recursive: true });
  const write = (name, data) => fs.writeFileSync(path.join(runDir, name), JSON.stringify(data));
  write('run-plan.json', {
    pages: [{ label: 'home', url: 'https://shop.test/' }, { label: 'about', url: 'https://shop.test/about' }],
    viewports: [{ label: 'desktop' }, { label: 'phone' }],
  });
  fs.writeFileSync(path.join(runDir, 'scan-thumbs', thumbName('home', 'desktop')), 'jpg');
  write('health-results.json', { pages: [
    { pageUrl: 'https://shop.test/', pageLabel: 'home', verdict: 'healthy', checks: [{ viewport: 'desktop', verdict: 'healthy' }] },
    { pageUrl: 'https://shop.test/about', pageLabel: 'about', verdict: 'down', checks: [{ viewport: 'phone', verdict: 'down', reasons: ['HTTP 500'] }] },
  ] });
  write('link-results.json', {
    summary: { ok: 8, broken: 1, 'env-leak': 1, blocked: 0, external: 0, redirect: 0, skipped: 0 },
    pages: [{ pageUrl: 'https://shop.test/', pageLabel: 'home', links: [
      { href: 'https://shop.test/about', text: 'About', category: 'ok', devices: ['desktop'] },
      { href: 'https://shop.test/gone', text: 'Gone', category: 'broken', status: 404, devices: ['desktop', 'phone'] },
      { href: 'https://staging.shop.test/', text: 'Preview', category: 'env-leak', devices: ['desktop'] },
      { href: 'https://news.example.org/a', text: 'Press', category: 'external', devices: ['desktop'] },
    ] }],
  });
  write('console-results.json', { pages: [{ pageUrl: 'https://shop.test/', pageLabel: 'home', errors: [
    { type: 'js-exception', message: 'x is undefined', devices: ['desktop'] },
    { type: 'console.error', message: "Mixed Content: The page at 'https://shop.test/' was loaded over HTTPS", devices: ['phone'] },
  ] }] });
  return { dir, runDir };
}

test('score weighs every engine that ran and ignores the rest', () => {
  const { dir, runDir } = makeRun();
  try {
    const s = scoreRun(runDir);
    assert.deepEqual(Object.keys(s.engines).sort(), ['console', 'health', 'links']);
    assert.equal(s.engines.health, 50);
    assert.equal(s.engines.links, 0, '2 bad links in 10 is a failing link score');
    assert.equal(s.engines.console, 82);
    assert.ok(s.score > 0 && s.score < 60);
    assert.equal(s.grade.tone, 'bad');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('findings come out in one shape, worst first, with evidence', () => {
  const { dir, runDir } = makeRun();
  try {
    const { findings, counts } = buildFindings(runDir, '/r');
    assert.equal(counts.total, 5);
    assert.equal(findings[0].severity, 'critical');
    const down = findings.find((f) => f.engine === 'health');
    assert.equal(down.title, 'Page is down');
    assert.deepEqual(down.devices, ['phone']);
    const broken = findings.find((f) => f.title.startsWith('Broken link'));
    assert.equal(broken.screenshot, `/r/scan-thumbs/${encodeURIComponent(thumbName('home', 'desktop'))}`);
    assert.ok(findings.some((f) => f.title === 'Insecure resource on a secure page' && f.severity === 'major'));
    assert.equal(counts.byEngine.links, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('site map links pages, folds external domains and marks problems', () => {
  const { dir, runDir } = makeRun();
  try {
    const g = buildGraph(runDir, '/r');
    const ids = g.nodes.map((n) => n.id);
    assert.ok(ids.includes('ext:example.org'));
    assert.equal(g.nodes.find((n) => n.id === 'https://shop.test/gone').status, 'broken');
    assert.equal(g.nodes.find((n) => n.id === 'https://shop.test').verdict, 'healthy');
    assert.equal(g.edges.length, 4);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('older runs get a plan rebuilt from their results', () => {
  const { dir, runDir } = makeRun();
  try {
    fs.rmSync(path.join(runDir, 'run-plan.json'));
    const plan = readPlan(runDir);
    assert.equal(plan.rebuilt, true);
    assert.deepEqual(plan.pages.map((p) => p.label).sort(), ['about', 'home']);
    assert.deepEqual(plan.viewports.map((v) => v.label).sort(), ['desktop', 'phone']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the app is the front door, the workspace moved, assets are confined', async () => {
  const { start } = require('../studio/platform-server');
  const app = start({ port: 0, env: { ...process.env, QUALITYLENS_MODE: 'local' }, dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'ql-data-')) });
  await new Promise((resolve) => app.server.once('listening', resolve));
  const port = app.server.address().port;
  const get = (p) => fetch(`http://127.0.0.1:${port}${p}`, { headers: { Host: `127.0.0.1:${port}` } });
  try {
    assert.match(await (await get('/')).text(), /\/app\/js\/main\.js/);
    // The earlier apps forward into the one dashboard.
    const forwarded = await fetch(`http://127.0.0.1:${port}/workspace`, { redirect: 'manual' });
    assert.equal(forwarded.status, 302);
    assert.equal(forwarded.headers.get('location'), '/');
    const engines = await fetch(`http://127.0.0.1:${port}/engines`, { redirect: 'manual' });
    assert.equal(engines.headers.get('location'), '/#/launch');
    // The retired screens are gone for good, legacy flag or not.
    const retired = await fetch(`http://127.0.0.1:${port}/workspace?legacy=1`, { redirect: 'manual' });
    assert.equal(retired.headers.get('location'), '/');
    assert.equal((await get('/assets/platform.js')).status, 404);
    assert.equal((await get('/health')).status, 200);
    assert.equal((await get('/app/js/main.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal((await get('/app/..%2fserver.js')).status, 404);
    assert.equal((await get('/api/runs/..%2f..%2fetc/20261111-120000')).status, 404);
    assert.ok(Array.isArray(await (await get('/api/runs')).json()));
  } finally {
    await app.close();
  }
});

test('visual findings carry the changed regions for next-change review', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-vis-'));
  const runDir = path.join(dir, '20261111-130000');
  const reportDir = path.join(runDir, 'bitmaps_test', '20261111-130000');
  fs.mkdirSync(reportDir, { recursive: true });
  const regions = [
    { x: 10, y: 20, width: 30, height: 40, changedPixels: 900, antialiasedPixels: 12, worstSsim: 0.41 },
    { x: 100, y: 400, width: 8, height: 8, changedPixels: 50, antialiasedPixels: 0, worstSsim: 0.8 },
  ];
  fs.writeFileSync(path.join(reportDir, 'report.json'), JSON.stringify({ tests: [
    { status: 'fail', pair: { label: 'home', url: 'https://shop.test/', viewportLabel: 'desktop', reference: 'r.png', test: 't.png', diffImage: 'd.png',
      diff: { misMatchPercentage: '0.23848132163193', regions, antialiasedPixels: 12 } } },
    { status: 'pass', pair: { label: 'about' } },
  ] }));
  try {
    const visual = buildFindings(runDir, '/runs/x').findings.filter((f) => f.engine === 'visual');
    assert.equal(visual.length, 1);
    assert.deepEqual(visual[0].regions, regions);
    assert.match(visual[0].detail, /0\.24% of pixels differ across 2 regions/);
    assert.equal(visual[0].referenceImage, '/runs/x/html_report/r.png');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
