'use strict';

// Audit edge cases: boundary values and negative tests for the surfaces that
// decide whether a run passes: quality budgets, the CLI gate, the URL policy,
// log redaction and the store. Every test here asserts behaviour the product
// must keep; none are expected-failure markers.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { evaluateBudgets, writeBudgets, readBudgets, unevaluatedVerdict } = require('../engines/report/budgets');
const { validateUrl, privateAddress, redact } = require('../platform/security');
const { buildIssues } = require('../engines/report/issues');
const { writeLinkReport } = require('../engines/link/link-reporter');
const { Store } = require('../platform/store');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ql-edge-'));
const CLI = path.join(__dirname, '..', 'cli.js');

// The gate is run as a child process so its exit code is what CI actually sees.
function gate(runDir) {
  const env = { ...process.env };
  delete env.QL_RUNTIME_DIR;
  const res = spawnSync(process.execPath, [CLI, 'gate', runDir], { encoding: 'utf8', env, timeout: 30000 });
  return { code: res.status, out: `${res.stdout || ''}${res.stderr || ''}` };
}

test('budgets: a minimum limit passes exactly at the limit and fails one unit below', () => {
  const dir = tmp();
  try {
    writeBudgets(dir, { minScore: 85 });
    const issues = { previousRunId: 'r1', issues: [], findings: [] };
    const at = evaluateBudgets(dir, readBudgets(dir), { score: 85, issues });
    assert.equal(at.checks[0].passed, true, 'actual == min must pass');
    const below = evaluateBudgets(dir, readBudgets(dir), { score: 84.999, issues });
    assert.equal(below.checks[0].passed, false, 'actual < min must fail');
    assert.equal(below.passed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('budgets: a maximum limit passes exactly at the limit and fails one unit above', () => {
  const dir = tmp();
  try {
    writeBudgets(dir, { maxCls: 0.1 });
    const issues = { previousRunId: 'r1', issues: [], findings: [] };
    const audit = (cls) => {
      fs.writeFileSync(path.join(dir, 'audit-results.json'), JSON.stringify({ results: [{ metrics: { cumulativeLayoutShift: cls } }] }));
      return evaluateBudgets(dir, readBudgets(dir), { score: null, issues });
    };
    assert.equal(audit(0.1).checks[0].passed, true, 'actual == max must pass');
    assert.equal(audit(0.1001).checks[0].passed, false, 'actual > max must fail');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('budgets: a zero limit is honoured, not treated as "not set"', () => {
  const dir = tmp();
  try {
    writeBudgets(dir, { maxCritical: 0 });
    const issues = (n) => ({ previousRunId: 'r1', findings: [], issues: Array.from({ length: n }, () => ({ severity: 'critical', engine: 'links', status: 'new' })) });
    assert.equal(evaluateBudgets(dir, readBudgets(dir), { score: null, issues: issues(0) }).passed, true);
    assert.equal(evaluateBudgets(dir, readBudgets(dir), { score: null, issues: issues(1) }).passed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('budgets: negative, non-finite and non-numeric limits are rejected', () => {
  const dir = tmp();
  try {
    for (const bad of [-1, '-5', 'abc', NaN, Infinity, -Infinity]) {
      assert.throws(() => writeBudgets(dir, { minScore: bad }), /number/, `must reject ${String(bad)}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('budgets: blank, null and missing limits are skipped; numeric strings are accepted', () => {
  const dir = tmp();
  try {
    writeBudgets(dir, { minScore: ' 90 ', maxCls: '', maxLcpMs: null, maxCritical: undefined });
    assert.deepEqual(readBudgets(dir), { minScore: 90 });
    // An empty input object is a valid "no budgets" state, not an error.
    assert.deepEqual(writeBudgets(dir, {}), {});
    assert.deepEqual(readBudgets(dir), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('budgets: unknown keys are dropped and a corrupt file reads as no budgets', () => {
  const dir = tmp();
  try {
    writeBudgets(dir, { minScore: 90, notABudget: 5 });
    assert.deepEqual(readBudgets(dir), { minScore: 90 });
    fs.writeFileSync(path.join(dir, 'budgets.json'), '{ not json');
    assert.deepEqual(readBudgets(dir), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('budgets: a configured budget that was not measured must not pass silently', () => {
  const dir = tmp();
  try {
    // LCP/visual are only measured when the audit/visual engines ran. When they
    // did not, the run must not claim the budget was met.
    const v = evaluateBudgets(dir, { maxLcpMs: 2500, maxVisualRegions: 0 }, { score: null, issues: { previousRunId: 'r1', issues: [], findings: [] }, visualRan: false });
    for (const check of v.checks) {
      assert.notEqual(check.passed, true, `${check.key} was not measured but is reported as passed`);
    }
    assert.equal(v.passed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: exits 1 when the stored verdict failed', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'budget-results.json'), JSON.stringify({ passed: false, checks: [{ label: 'Quality score', limit: 90, actual: 80, passed: false }] }));
    const r = gate(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /FAIL.*Quality score/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: exits 0 when the stored verdict passed', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'budget-results.json'), JSON.stringify({ passed: true, checks: [{ label: 'Quality score', limit: 90, actual: 95, passed: true }] }));
    assert.equal(gate(dir).code, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: a malformed verdict fails closed instead of reporting success', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'budget-results.json'), JSON.stringify({ passed: false }));
    assert.equal(gate(dir).code, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gate: a missing verdict fails when budgets are configured, and is harmless when none are', () => {
  const withBudgets = tmp();
  const noBudgets = tmp();
  try {
    // A run folder is <site>/runs/<id>; budgets belong to the site.
    const runDir = path.join(withBudgets, 'site', 'runs', '20260101-000000');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(withBudgets, 'site', 'budgets.json'), JSON.stringify({ minScore: 90 }));
    const r = gate(runDir);
    assert.equal(r.code, 1, `gate exited ${r.code} for a configured site with no verdict`);

    // No budgets at all: nothing to enforce, so success is correct.
    assert.equal(gate(noBudgets).code, 0);
  } finally {
    fs.rmSync(withBudgets, { recursive: true, force: true });
    fs.rmSync(noBudgets, { recursive: true, force: true });
  }
});

test('gate: a corrupt verdict must exit 1, not 0', () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'budget-results.json'), '{ truncated');
    const r = gate(dir);
    assert.equal(r.code, 1, `gate exited ${r.code} for a corrupt verdict`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Builds a site with two runs. The first has a broken link on page b; the
// second planned both pages but only page a produced evidence (b failed to
// load and is reported "untested" by the health engine).
function twoRuns({ secondRunHealth = true } = {}) {
  const root = tmp();
  const site = path.join(root, 'projects', 'x');
  const pages = [{ label: 'a', url: 'https://x.test/a' }, { label: 'b', url: 'https://x.test/b' }];
  const make = (name, linkPages, healthPages) => {
    const dir = path.join(site, 'runs', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run-plan.json'), JSON.stringify({ pages }));
    fs.writeFileSync(path.join(dir, 'run-summary.json'), JSON.stringify({ checks: { links: true }, score: 90 }));
    fs.writeFileSync(path.join(dir, 'link-results.json'), JSON.stringify({ pages: linkPages }));
    if (healthPages) fs.writeFileSync(path.join(dir, 'health-results.json'), JSON.stringify({ pages: healthPages }));
    return dir;
  };
  const clean = { pageUrl: 'https://x.test/a', pageLabel: 'a', pageHost: 'x.test', links: [] };
  const broken = { pageUrl: 'https://x.test/b', pageLabel: 'b', pageHost: 'x.test', links: [{ href: 'https://x.test/dead', text: 'dead', category: 'broken', status: 404 }] };
  make('20260101-000000', [clean, broken]);
  const second = make('20260102-000000', [clean], secondRunHealth
    ? [{ pageUrl: 'https://x.test/b', pageLabel: 'b', verdict: 'untested', checks: [{ viewport: 'desktop', verdict: 'untested', reasons: ['Page was not tested (access refused)'] }] }]
    : null);
  return { root, second };
}

test('layout: exits 1 when the report says there are layout issues', () => {
  const dir = tmp();
  try {
    const dataDir = path.join(dir, 'layout-data');
    fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(dir, 'runtime-config.json'), JSON.stringify({
      output: { layoutDataDir: dataDir, layoutReport: path.join(dir, 'layout-report.html') },
    }));
    fs.writeFileSync(path.join(dataDir, 'page.json'), JSON.stringify({ summary: { totalIssues: 3, critical: 1 } }));
    const env = { ...process.env, QL_RUNTIME_DIR: dir };
    const res = spawnSync(process.execPath, [CLI, 'layout'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(res.status, 1, `layout exited ${res.status} with 3 issues: ${res.stdout}${res.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('link report: text taken from the scanned page cannot run script', async () => {
  const dir = tmp();
  let browser;
  try {
    // A heading on the scanned page is copied into the report as `section`.
    // innerText returns the literal markup, and the report writes it with
    // innerHTML, so an image error handler becomes script on the report origin.
    const out = path.join(dir, 'link-report.html');
    writeLinkReport({
      pages: [{
        pageUrl: 'https://x.test/', pageLabel: 'x', pageHost: 'x.test',
        links: [{ category: 'broken', href: 'https://x.test/dead', text: 'dead', section: '<img src=x onerror="window.__xss=1">', selector: 'a' }],
      }],
    }, { outputPath: out });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(pathToFileURL(out).href);
    await page.waitForTimeout(500);
    assert.notEqual(await page.evaluate(() => window.__xss), 1, 'page-controlled heading ran script in the report');
  } finally {
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('issues: a page that failed to load is not "checked again", so its issue is not "fixed"', () => {
  const { root, second } = twoRuns();
  try {
    const out = buildIssues(second);
    const fixedTitles = out.fixed.map((i) => i.title);
    assert.ok(!fixedTitles.some((t) => /Broken link/.test(t)), `a 404 on an untested page was reported fixed: ${fixedTitles.join(', ')}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('privateAddress: boundary addresses on each side of every reserved range', () => {
  const cases = [
    ['0.0.0.0', true], ['10.0.0.1', true], ['10.255.255.255', true],
    ['172.15.255.255', false], ['172.16.0.1', true], ['172.31.255.255', true], ['172.32.0.1', false],
    ['100.63.255.255', false], ['100.64.0.1', true], ['100.127.255.255', true], ['100.128.0.1', false],
    ['127.0.0.1', true], ['169.254.169.254', true],
    ['192.0.0.1', true], ['192.168.1.1', true], ['192.169.0.1', false],
    ['198.17.0.1', false], ['198.18.0.1', true], ['198.19.255.255', true], ['198.20.0.1', false],
    ['223.255.255.255', false], ['224.0.0.1', true],
    ['::', true], ['::1', true], ['::ffff:10.0.0.1', true],
    ['fc00::1', true], ['fd12::1', true], ['fe80::1', true], ['ff02::1', true],
    ['2001:4860:4860::8888', false], ['2606:4700::1111', false],
  ];
  for (const [address, expected] of cases) {
    assert.equal(privateAddress(address), expected, address);
  }
  // Anything that is not a valid IP is treated as unsafe, not as public.
  for (const nonsense of ['', 'not-an-ip', 'example.com', '999.999.999.999']) {
    assert.equal(privateAddress(nonsense), true, nonsense);
  }
});

test('validateUrl: rejects non-HTTP(S), missing schemes and embedded credentials', async () => {
  for (const bad of ['ftp://example.com/', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,x', 'example.com']) {
    await assert.rejects(() => validateUrl(bad), undefined, bad);
  }
  await assert.rejects(() => validateUrl('https://user:pass@example.com/'), /credentials/);
  await assert.rejects(() => validateUrl('https://user@example.com/'), /credentials/);
});

test('validateUrl: hosted mode rejects internal targets, including numeric IP spellings', async () => {
  for (const bad of [
    'http://localhost:1234/',
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://10.1.2.3/',
    'http://169.254.169.254/latest/meta-data/',
    'http://2130706433/', // decimal 127.0.0.1
    'http://0x7f000001/', // hex 127.0.0.1
    'http://0177.0.0.1/', // octal 127.0.0.1
  ]) {
    await assert.rejects(() => validateUrl(bad, true), /private or reserved/, bad);
  }
});

test('validateUrl: hosted mode blocks mixed, empty and private DNS answers', async () => {
  await assert.rejects(() => validateUrl('http://mixed.test/', true, async () => [{ address: '93.184.216.34' }, { address: '10.0.0.5' }]), /private or reserved/);
  await assert.rejects(() => validateUrl('http://empty.test/', true, async () => []), /private or reserved/);
  await assert.rejects(() => validateUrl('http://allprivate.test/', true, async () => [{ address: '192.168.0.2' }, { address: '::1' }]), /private or reserved/);
  // A single public answer is allowed.
  assert.equal(await validateUrl('https://public.test/a?b=1', true, async () => [{ address: '93.184.216.34' }]), 'https://public.test/a?b=1');
});

test('redact: secrets are removed from headers, bodies, fills and URLs at any depth', () => {
  assert.deepEqual(redact({ headers: { Authorization: 'Bearer x', Cookie: 'sid=1' } }), { headers: { Authorization: '[REDACTED]', Cookie: '[REDACTED]' } });
  assert.deepEqual(redact({ steps: [{ action: 'fill', selector: '#pw', value: 'hunter2' }] }), { steps: [{ action: 'fill', selector: '#pw', value: '[REDACTED]' }] });
  assert.deepEqual(redact({ request: { body: '{"password":"x"}', postData: 'x', method: 'POST' } }), { request: { body: '[REDACTED]', postData: '[REDACTED]', method: 'POST' } });
  assert.deepEqual(redact({ name: 'password', value: 'hunter2' }), { name: 'password', value: '[REDACTED]' });
  assert.deepEqual(redact({ apiKey: 'k', API_KEY: 'k', mySecret: 's' }), { apiKey: '[REDACTED]', API_KEY: '[REDACTED]', mySecret: '[REDACTED]' });

  const url = redact({ url: 'https://u:p@x.test/path?token=abc&secret=s&auth=a&q=1' }).url;
  assert.equal(new URL(url).username, '');
  assert.equal(new URL(url).password, '');
  assert.equal(new URL(url).searchParams.get('token'), '[REDACTED]');
  assert.equal(new URL(url).searchParams.get('secret'), '[REDACTED]');
  assert.equal(new URL(url).searchParams.get('auth'), '[REDACTED]');
  assert.equal(new URL(url).searchParams.get('q'), '1');
  assert.equal(redact({ url: 'not a url' }).url, '[INVALID URL]');
});

test('redact: primitives, arrays and null survive unchanged in shape', () => {
  assert.equal(redact('x'), 'x');
  assert.equal(redact(null), null);
  assert.equal(redact(undefined), undefined);
  assert.deepEqual(redact([{ password: 'p' }, 2]), [{ password: '[REDACTED]' }, 2]);
});

test('redact: a secret under a custom header name is redacted too', () => {
  // Header names are arbitrary; key-name matching alone missed X-Client-Key.
  assert.deepEqual(
    redact({ headers: { 'X-Client-Key': 's3cret', 'X-Auth': 't', 'Content-Type': 'application/json', Accept: '*/*' } }),
    { headers: { 'X-Client-Key': '[REDACTED]', 'X-Auth': '[REDACTED]', 'Content-Type': 'application/json', Accept: '*/*' } },
  );
  // Keys nested in a run spec reach the same branch.
  assert.deepEqual(
    redact({ collection: { requests: [{ headers: { 'X-Tenant-Secret-Id': 'v' } }] } }).collection.requests[0].headers,
    { 'X-Tenant-Secret-Id': '[REDACTED]' },
  );
});

test('redact: a request named like a secret still has its headers and body redacted', () => {
  // An API request is `{ name, headers, body }`. A name that contains
  // "secret" or "token" must not stop the rest of the object being scrubbed.
  const out = redact({
    collection: {
      requests: [{
        name: 'secret',
        url: 'https://x.test/api',
        method: 'POST',
        headers: { 'X-Client-Key': 'k' },
        body: '{"pw":"hunter2"}',
      }],
    },
  });
  assert.equal(out.collection.requests[0].name, 'secret');
  assert.equal(out.collection.requests[0].headers['X-Client-Key'], '[REDACTED]');
  assert.equal(out.collection.requests[0].body, '[REDACTED]');
  // The Playwright-style sibling pair still redacts its value.
  assert.deepEqual(redact({ name: 'token', value: 'abc' }), { name: 'token', value: '[REDACTED]' });
});

test('api runs: invalid requests and unknown assertions are refused at creation', async () => {
  const { start } = require('../studio/platform-server');
  const root = tmp();
  const app = start({ port: 0, dataRoot: root, env: { ...process.env, QUALITYLENS_MODE: 'local' } });
  try {
    if (!app.server.listening) await new Promise((r) => app.server.once('listening', r));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const post = async (p, body) => {
      const res = await fetch(base + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const project = await post('/api/v3/projects', { name: 'api edge', url: 'https://reqres.in/' });
    assert.equal(project.status, 201);
    const run = (requests) => post('/api/v3/runs', { projectId: project.body.id, type: 'api', collection: { requests } });

    const unknown = await run([{ url: 'https://reqres.in/api/users/2', assertions: { jsonPath: '$.data.id' } }]);
    assert.equal(unknown.status, 400);
    assert.match(unknown.body.error, /Unknown assertion/);

    assert.equal((await run([])).status, 400, 'an empty collection must not be accepted');
    assert.equal((await run([{ url: 'ftp://reqres.in/x' }])).status, 400, 'a non-HTTP scheme must not be accepted');
    assert.equal((await run([{ url: 'https://reqres.in/api/users/2', method: 'GET', body: '{}' }])).status, 400);
    assert.equal((await run([{ url: 'https://reqres.in/api/users/2', assertions: { status: 99 } }])).status, 400);
    // A valid request still starts.
    assert.equal((await run([{ url: 'https://reqres.in/api/users/2', assertions: { status: 200 } }])).status, 202);
  } finally {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('budgets: a failed or stopped run gets an explicit failing verdict', () => {
  const v = unevaluatedVerdict({ minScore: 90, maxCls: 0.1 }, 'run was stopped');
  assert.equal(v.passed, false);
  assert.equal(v.checks.length, 2);
  assert.ok(v.checks.every((c) => c.passed === false && c.actual === null));
});

test('store: one corrupt record is skipped instead of hiding the listing', async () => {
  const dir = tmp();
  try {
    const store = new Store(dir);
    await store.init();
    await store.put('runs', { id: 'a', status: 'done' });
    await store.put('runs', { id: 'b', status: 'done' });
    fs.writeFileSync(path.join(dir, 'runs', 'broken.json'), '{ truncated');
    const list = await store.list('runs');
    assert.equal(list.length, 2, 'the two readable runs must still be listed');
    assert.deepEqual(list.map((r) => r.id).sort(), ['a', 'b']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Runs `node cli.js <command>` with its own runtime config folder.
function cliWith(config, command, extraEnv = {}) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'runtime-config.json'), JSON.stringify(config));
  const env = { ...process.env, QL_RUNTIME_DIR: dir, ...extraEnv };
  const res = spawnSync(process.execPath, [CLI, command], { encoding: 'utf8', env, timeout: 30000 });
  return { code: res.status, out: `${res.stdout || ''}${res.stderr || ''}`, dir };
}

test('cli: a report command with no collected data fails instead of reporting 0 problems', () => {
  const linkData = path.join(tmp(), 'link-data');
  const out = tmp();
  fs.mkdirSync(linkData);
  try {
    const r = cliWith(
      { output: { linkDataDir: linkData, linkReport: path.join(out, 'link-report.html'), linkResults: path.join(out, 'link-results.json') } },
      'links',
    );
    assert.equal(r.code, 1, `links exited ${r.code} with an empty data folder: ${r.out}`);
    assert.match(r.out, /No link data/i);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(path.dirname(linkData), { recursive: true, force: true });
  }
});

test('cli: a UTF-8 BOM in runtime-config.json is accepted, not silently ignored', () => {
  const root = tmp();
  const linkData = path.join(root, 'link-data');
  fs.mkdirSync(linkData);
  // One collected page with no links: with the config read, the check passes
  // (exit 0). If the BOM made the config unreadable, the command would fall
  // back to a missing global folder and now fail (exit 1), so the exit code
  // distinguishes the two.
  fs.writeFileSync(path.join(linkData, 'page.json'), JSON.stringify({
    requestedUrl: 'https://x.test/', pageUrl: 'https://x.test/', pageLabel: 'x', viewport: 'desktop',
    links: [],
  }));
  const cfg = { output: { linkDataDir: linkData, linkReport: path.join(root, 'link-report.html'), linkResults: path.join(root, 'link-results.json') } };
  fs.writeFileSync(path.join(root, 'runtime-config.json'), '\uFEFF' + JSON.stringify(cfg));
  try {
    const env = { ...process.env, QL_RUNTIME_DIR: root };
    const res = spawnSync(process.execPath, [CLI, 'links'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(res.status, 0, `links exited ${res.status}: ${res.stdout || ''}${res.stderr || ''}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('cli: a corrupt runtime-config.json fails instead of reading another run\'s folder', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'runtime-config.json'), '{ not json');
  try {
    const env = { ...process.env, QL_RUNTIME_DIR: root };
    const res = spawnSync(process.execPath, [CLI, 'links'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(res.status, 1, `links exited ${res.status} with a corrupt config`);
    assert.match(`${res.stdout || ''}${res.stderr || ''}`, /not valid JSON/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('issues: an unreached page in the scan result is not treated as checked', () => {
  const root = tmp();
  const site = path.join(root, 'projects', 'x');
  const pages = [{ label: 'a', url: 'https://x.test/a' }, { label: 'b', url: 'https://x.test/b' }];
  const make = (name, linkPages, scanResults) => {
    const dir = path.join(site, 'runs', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'run-plan.json'), JSON.stringify({ pages }));
    fs.writeFileSync(path.join(dir, 'run-summary.json'), JSON.stringify({ checks: { links: true }, score: 90 }));
    fs.writeFileSync(path.join(dir, 'link-results.json'), JSON.stringify({ pages: linkPages }));
    if (scanResults) fs.writeFileSync(path.join(dir, 'scan-summary.json'), JSON.stringify({ total: scanResults.length, results: scanResults }));
    return dir;
  };
  const clean = { pageUrl: 'https://x.test/a', pageLabel: 'a', pageHost: 'x.test', links: [] };
  const broken = { pageUrl: 'https://x.test/b', pageLabel: 'b', pageHost: 'x.test', links: [{ href: 'https://x.test/dead', text: 'dead', category: 'broken', status: 404 }] };
  make('20260101-000000', [clean, broken]);
  // The second scan rendered a but not b.
  const second = make('20260102-000000', [clean], [
    { label: 'a', url: 'https://x.test/a', viewport: 'desktop', ok: true, verdict: 'healthy' },
    { label: 'b', url: 'https://x.test/b', viewport: 'desktop', ok: false, verdict: 'down', error: 'timeout' },
  ]);
  try {
    const out = buildIssues(second);
    assert.ok(!out.fixed.some((i) => /Broken link/.test(i.title)), 'a page that did not render was reported fixed');
    assert.ok(out.counts.notChecked >= 1, 'the unreached page must be counted as not checked');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
