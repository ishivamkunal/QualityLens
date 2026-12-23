'use strict';

// The server edition, attacked: the egress filter, accounts and sessions,
// roles, workspaces kept apart, and what a scan request may ask for.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { createEgressProxy, createPolicy, parseNetworks } = require('../server/egress-proxy');
const { createAccounts, passwordProblem, oneTimePassword } = require('../server/accounts');
const { createGateway, eventFor } = require('../server/gateway');

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));

// ── Egress ────────────────────────────────────────────────────────────────
test('the egress filter refuses every private, loopback and metadata form', async () => {
  const names = { 'public.test': ['93.184.216.34'], 'inside.test': ['10.0.0.5'], 'mixed.test': ['93.184.216.34', '10.0.0.5'], 'six.test': ['::ffff:169.254.169.254'], 'none.test': [] };
  const lookup = async (h) => { if (!(h in names)) throw new Error('ENOTFOUND'); return names[h].map((address) => ({ address, family: net.isIP(address) })); };
  const p = createPolicy({ lookup });
  assert.equal(await p.resolve('public.test', 443), '93.184.216.34');
  assert.equal(await p.resolve('public.test.', 80), '93.184.216.34');
  for (const host of ['inside.test', 'mixed.test', 'six.test', 'none.test', 'gone.test', '127.0.0.1', '127.9.9.9', '0.0.0.0', '10.1.1.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '169.254.169.254', '198.18.0.1', '224.0.0.1', '255.255.255.255', '[::1]', '[::]', '[fd00:ec2::254]', '[fe80::1]', '[::ffff:127.0.0.1]', '[::ffff:a9fe:a9fe]', '[fc00::1]'])
    await assert.rejects(p.resolve(host, 80), undefined, host);
  for (const port of [22, 25, 3306, 6379, 0, 65536, 'x']) await assert.rejects(p.resolve('public.test', port), /not allowed/, String(port));
});

test('a company network can be allowed, but never loopback or metadata', async () => {
  const p = createPolicy({ allowNetworks: '10.20.0.0/16, 169.254.0.0/16, 127.0.0.0/8, fd00::/8' });
  assert.equal(await p.resolve('10.20.3.4', 443), '10.20.3.4');
  for (const host of ['10.21.0.1', '169.254.169.254', '127.0.0.1', '[fd00:ec2::254]']) await assert.rejects(p.resolve(host, 443), undefined, host);
  for (const bad of ['10.0.0.0', 'nonsense', '10.0.0.0/0', '10.0.0.0/33', '10.0.0.0/8x']) assert.throws(() => parseNetworks(bad), /not a network/, bad);
  assert.doesNotThrow(() => parseNetworks(''));
});

test('rebinding: the address that was checked is the address connected to', async () => {
  // The name answers public first, private ever after. One lookup per connection means the second answer is never used.
  let n = 0;
  const p = createPolicy({ lookup: async () => [{ address: (n += 1) === 1 ? '93.184.216.34' : '127.0.0.1', family: 4 }] });
  assert.equal(await p.resolve('evil.test', 80), '93.184.216.34');
  await assert.rejects(p.resolve('evil.test', 80));
});

test('a refused website is explained before the scan starts', async () => {
  const { egressRefusal, incompleteChecks, whyIncomplete } = require('../studio/server');
  const lookup = async (name) => { if (name === 'nowhere.test') throw new Error('ENOTFOUND'); return [{ address: name === 'inside.test' ? '10.0.0.5' : '93.184.216.34', family: 4 }]; };
  // resolve() is all the preflight needs; nothing here connects anywhere.
  const proxy = createEgressProxy({ policy: createPolicy({ lookup }) });
  const env = { QL_EGRESS_PROXY: `http://127.0.0.1:${await listen(proxy)}` };
  try {
    assert.match(await egressRefusal({ urlsRaw: 'https://inside.test/a' }, env), /cannot open inside\.test: private or reserved address.*QL_ALLOW_NETWORKS/);
    assert.match(await egressRefusal({ urlsRaw: 'http://127.0.0.1:8080/' }, env), /cannot open 127\.0\.0\.1:8080/);
    assert.match(await egressRefusal({ urlsRaw: 'https://ok.test:9999/' }, env), /port 9999 is not allowed/);
    assert.match(await egressRefusal({ urlsRaw: 'https://nowhere.test/' }, env), /could not be found/);
    assert.equal(await egressRefusal({ urlsRaw: '' }, env), null);
    assert.equal(await egressRefusal({ urlsRaw: 'http://127.0.0.1/' }, {}), null, 'your own computer asks nobody');
  } finally { proxy.closeAllConnections(); proxy.close(); }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-incomplete-'));
  try {
    assert.deepEqual(incompleteChecks(dir), {});
    fs.writeFileSync(path.join(dir, 'scan-summary.json'), JSON.stringify({ results: [{ ok: true, failedChecks: { a11y: 'Cannot find module' } }, { ok: true }] }));
    assert.deepEqual(incompleteChecks(dir), { a11y: { failed: 1, total: 2, reason: 'Cannot find module' } });
    assert.equal(whyIncomplete(dir), 'Cannot find module.');
    fs.writeFileSync(path.join(dir, 'scan-summary.json'), JSON.stringify({ results: [{ ok: false, error: 'HTTP 403' }] }));
    assert.equal(whyIncomplete(dir), 'No page could be opened (HTTP 403).');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the proxy forwards plain and tunnelled requests, and refuses before connecting', async () => {
  let hits = 0;
  const site = http.createServer((q, s) => { hits += 1; s.end(`${q.method} ${q.url} ${q.headers.host}`); });
  const sitePort = await listen(site);
  const policy = { resolve: async (h) => { if (h === 'ok.test') return '127.0.0.1'; throw new Error('private or reserved address'); } };
  const lines = [];
  const proxy = createEgressProxy({ policy, log: (l) => lines.push(l) });
  const port = await listen(proxy);
  try {
    const via = (url) => new Promise((resolve, reject) => { http.get({ host: '127.0.0.1', port, path: url }, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => resolve([r.statusCode, b])); }).on('error', reject); });
    assert.deepEqual(await via(`http://ok.test:${sitePort}/a?b=1`), [200, `GET /a?b=1 ok.test:${sitePort}`]);
    assert.equal((await via(`http://secret.test:${sitePort}/`))[0], 403);
    assert.equal((await via('/not-a-proxy-request'))[0], 400);
    const connect = (target) => new Promise((resolve) => { const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: x\r\n\r\n`)); s.once('data', (d) => { resolve([String(d).split('\r\n')[0], s]); }); });
    const [ok, tunnel] = await connect(`ok.test:${sitePort}`);
    assert.match(ok, /200/);
    const reply = await new Promise((r) => { tunnel.once('data', (d) => r(String(d))); tunnel.write('GET /t HTTP/1.1\r\nHost: h\r\nConnection: close\r\n\r\n'); });
    assert.match(reply, /GET \/t h/);
    tunnel.destroy();
    const before = hits;
    for (const bad of [`secret.test:${sitePort}`, 'garbage', 'ok.test']) { const [line, s] = await connect(bad); assert.match(line, /403|400/); s.destroy(); }
    assert.equal(hits, before, 'nothing was contacted');
    assert.ok(lines.some((l) => l.includes('secret.test')), 'refusals are logged');
  } finally { proxy.closeAllConnections(); proxy.close(); site.close(); }
});

// ── Accounts ──────────────────────────────────────────────────────────────
test('passwords: hashed, one-time first, strength checked, sessions end when they change', async () => {
  const dir = tmp('ql-acc-');
  try {
    let t = 1_800_000_000_000;
    const a = createAccounts(dir, { now: () => t });
    const made = await a.add({ email: ' Ada@Example.com ', role: 'admin', workspace: 'main' });
    assert.equal(made.email, 'ada@example.com');
    const onDisk = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
    assert.ok(!onDisk.includes(made.password), 'the password is not on disk');
    assert.equal(await a.signIn('ada@example.com', 'wrong'), null);
    assert.equal(await a.signIn('nobody@example.com', 'wrong'), null);
    const s = await a.signIn('ADA@example.com', made.password);
    assert.equal(s.user.mustChange, true);
    assert.ok(!fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8').includes(s.token), 'the cookie value is not on disk');
    assert.equal(a.session(s.token).email, 'ada@example.com');
    for (const bad of [null, '', 'x', s.token + 'x']) assert.equal(a.session(bad), null);
    const other = await a.signIn('ada@example.com', made.password);
    await assert.rejects(a.changePassword('ada@example.com', 'wrong', 'correct horse battery'), /not right/);
    await assert.rejects(a.changePassword('ada@example.com', made.password, 'short', s.token), /12 characters/);
    await a.changePassword('ada@example.com', made.password, 'correct horse battery', s.token);
    assert.ok(a.session(s.token), 'the browser that changed it stays signed in');
    assert.equal(a.session(other.token), null, 'every other one is signed out');
    assert.equal(await a.signIn('ada@example.com', made.password), null, 'the one-time password is spent');
    // Idle 12 hours, or 7 days whatever happens.
    t += 11 * 3600e3; assert.ok(a.session(s.token));
    t += 11 * 3600e3; assert.ok(a.session(s.token), 'use extends it');
    t += 13 * 3600e3; assert.equal(a.session(s.token), null);
    const long = await a.signIn('ada@example.com', 'correct horse battery');
    for (let h = 0; h < 7 * 24 - 1; h += 10) { t += 10 * 3600e3; if (h < 150) assert.ok(a.session(long.token), `hour ${h}`); }
    t += 10 * 3600e3; assert.equal(a.session(long.token), null, 'seven days is the end');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('accounts: the last administrator stays, bad input is refused, a damaged file stops the server', async () => {
  const dir = tmp('ql-acc-');
  try {
    const a = createAccounts(dir);
    await a.add({ email: 'a@x.test', role: 'admin', workspace: 'main' });
    assert.throws(() => a.remove('a@x.test'), /at least one administrator/);
    assert.throws(() => a.setRole('a@x.test', 'member'), /at least one administrator/);
    await a.add({ email: 'b@x.test', role: 'admin', workspace: 'other' });
    assert.throws(() => a.remove('a@x.test'), /administrator/, 'an administrator elsewhere does not count');
    await assert.rejects(a.add({ email: 'A@X.test', workspace: 'main' }), /already/);
    for (const [email, workspace, role] of [['no-at', 'main'], ['', 'main'], ['a b@x.test', 'main'], ['<x>@x.test', 'main'], ['c@x.test', '../up'], ['c@x.test', 'Main'], ['c@x.test', ''], ['c@x.test', 'a'.repeat(41)], ['c@x.test', 'main', 'owner']]) await assert.rejects(a.add({ email, workspace, role }), undefined, JSON.stringify([email, workspace, role]));
    // The command line adds someone while the server is running.
    const second = createAccounts(dir);
    await second.add({ email: 'late@x.test', workspace: 'main' });
    assert.equal(a.get('late@x.test').role, 'member');
    fs.writeFileSync(path.join(dir, 'accounts.json'), '{ half');
    assert.throws(() => createAccounts(dir), /damaged/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(passwordProblem('a'.repeat(20)) !== '', true);
  assert.equal(passwordProblem('x'.repeat(201)) !== '', true);
  assert.equal(passwordProblem('twelve chars'), '');
  const many = new Set(Array.from({ length: 200 }, oneTimePassword));
  assert.equal(many.size, 200);
  assert.ok([...many].every((p) => /^[a-z2-9]{5}(-[a-z2-9]{5}){3}$/.test(p) && !passwordProblem(p)));
});

// ── Gateway, with real scanners behind it ─────────────────────────────────
const BASE = { QL_PUBLIC_URL: 'http://127.0.0.1:0', QL_INSECURE_NO_EGRESS: '1', QL_SERVER_PORT: '0' };

test('it will not start without https, an address, or an egress filter', () => {
  const dir = tmp('ql-srv-');
  const make = (env) => createGateway({ env: { QL_SERVER_DATA: dir, ...env }, engines: { close() {} } });
  assert.throws(() => make({}), /QL_PUBLIC_URL/);
  assert.throws(() => make({ QL_PUBLIC_URL: 'http://qa.example.com', QL_INSECURE_NO_EGRESS: '1' }), /https/);
  assert.throws(() => make({ QL_PUBLIC_URL: 'https://qa.example.com/path', QL_INSECURE_NO_EGRESS: '1' }), /QL_PUBLIC_URL/);
  assert.throws(() => make({ QL_PUBLIC_URL: 'https://qa.example.com' }), /QL_EGRESS_PROXY/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a team on one server: sign-in, roles, and two workspaces that cannot see each other', { timeout: 90000 }, async () => {
  const dir = tmp('ql-srv-');
  // The port must be known before the public address can name it.
  const probe = net.createServer(); const port = await listen(probe); await new Promise((r) => probe.close(r));
  const base = `http://127.0.0.1:${port}`;
  const app = createGateway({ env: { ...BASE, QL_PUBLIC_URL: base, QL_SERVER_PORT: String(port), QL_SERVER_DATA: dir }, log: () => {} });
  const call = async (method, p, { cookie, body, headers = {} } = {}) => {
    const res = await new Promise((resolve, reject) => {
      const data = body === undefined ? null : JSON.stringify(body);
      const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(method === 'GET' ? {} : { Origin: base }), ...(cookie ? { Cookie: cookie } : {}), ...headers } }, (x) => { let b = ''; x.on('data', (c) => { b += c; }); x.on('end', () => resolve({ status: x.statusCode, headers: x.headers, text: b })); });
      r.on('error', reject); r.end(data || undefined);
    });
    try { res.json = JSON.parse(res.text); } catch (_) { res.json = null; }
    return res;
  };
  try {
    const one = await app.accounts.add({ email: 'admin@one.test', role: 'admin', workspace: 'one', password: 'correct horse battery' });
    const two = await app.accounts.add({ email: 'admin@two.test', role: 'admin', workspace: 'two', password: 'purple monkey dishwasher' });
    await app.start();
    // A finished run in workspace one.
    const run = path.join(app.engines.folders('one').results, 'projects', 'shop', 'runs', '20260101-000000');
    fs.mkdirSync(run, { recursive: true });
    fs.writeFileSync(path.join(run, 'run-summary.json'), JSON.stringify({ runId: '20260101-000000', siteName: 'Shop', finishedAt: '2026-01-01T00:00:00Z', outcome: 'issues-found', checks: { links: true } }));
    fs.writeFileSync(path.join(run, 'link-report.html'), '<script>alert(1)</script>');
    fs.writeFileSync(path.join(app.engines.folders('one').results, 'cookies.json'), '[{"name":"session"}]');

    // Nobody signed in.
    assert.equal((await call('GET', '/')).headers.location, '/signin');
    for (const p of ['/api/runs', '/api/server/users', '/api/server/session', '/backstop_data/projects/shop/runs/20260101-000000/link-report.html', '/api/stream']) assert.equal((await call('GET', p)).status, 401, p);
    assert.equal((await call('GET', '/signin')).status, 200);
    assert.equal((await call('GET', '/app/js/main.js')).status, 200);
    for (const p of ['/app/../../package.json', '/app/%2e%2e/%2e%2e/package.json', '/app/..%2f..%2fpackage.json', '/app/%252e%252e/x.js']) assert.ok((await call('GET', p)).status >= 400, p);
    assert.equal((await call('GET', '/api/runs', { headers: { Host: 'evil.test' } })).status, 421, 'another name for this server is refused');

    // Sign in.
    const signIn = async (email, password) => { const r = await call('POST', '/api/server/session', { body: { email, password } }); return { r, cookie: r.headers['set-cookie']?.[0].split(';')[0] }; };
    assert.equal((await signIn('admin@one.test', 'wrong')).r.status, 401);
    assert.equal((await call('POST', '/api/server/session', { body: { email: 'admin@one.test', password: one.password }, headers: { Origin: 'https://evil.test' } })).status, 403);
    const a1 = await signIn('admin@one.test', 'correct horse battery');
    const a2 = await signIn('admin@two.test', 'purple monkey dishwasher');
    assert.match(a1.r.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/);

    // Two workspaces, two scanners.
    const [r1, r2] = await Promise.all([call('GET', '/api/runs', a1), call('GET', '/api/runs', a2)]);
    assert.equal(r1.json.length, 1);
    assert.deepEqual(r2.json, []);
    assert.equal((await call('GET', '/api/runs/shop/20260101-000000', a2)).status, 404);
    const report = '/backstop_data/projects/shop/runs/20260101-000000/link-report.html';
    const seen = await call('GET', report, a1);
    assert.equal(seen.status, 200);
    assert.match(seen.headers['content-security-policy'], /^sandbox allow-scripts/, 'a report cannot act as its reader');
    assert.ok(!/allow-same-origin/.test(seen.headers['content-security-policy']));
    assert.equal((await call('GET', report, a2)).status, 404);

    // The scanner's own files, however the path is written.
    for (const p of ['/backstop_data/cookies.json', '/backstop_data/projects/../cookies.json', '/backstop_data/projects/..%2Fcookies.json', '/backstop_data/projects/%2e%2e/cookies.json', '/backstop_data/projects/..%5Ccookies.json', '/backstop_data/projects/%252e%252e%252fcookies.json', '/backstop_data/logs/x.log']) { const r = await call('GET', p, a1); assert.ok(r.status >= 400 && !r.text.includes('session"'), `${p}: ${r.status}`); }
    // Things that act on the server's own desktop.
    assert.equal((await call('POST', '/api/reveal', { ...a1, body: {} })).status, 404);
    assert.equal((await call('GET', '/open-report', a1)).status, 404);
    assert.deepEqual((await call('GET', '/api/storage', a1)).json.results, null);

    // The scanner's port answers only the gateway.
    const engine = await app.engines.get('one');
    assert.equal((await fetch(`http://127.0.0.1:${engine.port}/api/runs`)).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${engine.port}/api/runs`, { headers: { 'x-ql-gateway-key': 'guess' } })).status, 403);

    // People. A new person must choose a password before anything else.
    const added = await call('POST', '/api/server/users', { ...a1, body: { email: 'eve@one.test', role: 'viewer' } });
    assert.equal(added.status, 200);
    const e = await signIn('eve@one.test', added.json.password);
    assert.equal((await call('GET', '/api/runs', e)).status, 403);
    assert.equal((await call('GET', '/', e)).headers.location, '/signin');
    assert.equal((await call('POST', '/api/server/password', { ...e, body: { current: added.json.password, next: 'seven green bicycles' } })).status, 200);
    // A viewer looks, and changes nothing.
    assert.equal((await call('GET', '/api/runs', e)).json.length, 1);
    for (const [m, p] of [['POST', '/api/run'], ['POST', '/api/stop'], ['DELETE', '/api/runs/shop/20260101-000000'], ['DELETE', '/api/sites/shop'], ['POST', '/api/sites/shop/triage'], ['POST', '/api/configs'], ['POST', '/api/monitors'], ['POST', '/api/v3/runs'], ['GET', '/api/server/users'], ['POST', '/api/server/users'], ['GET', '/api/server/activity']]) assert.equal((await call(m, p, { ...e, ...(m === 'GET' ? {} : { body: {} }) })).status, 403, `${m} ${p}`);
    assert.ok(fs.existsSync(run));
    // An administrator runs only their own workspace.
    for (const [m, body] of [['DELETE'], ['PATCH', { role: 'viewer' }], ['PATCH', { resetPassword: true }]]) assert.equal((await call(m, '/api/server/users/eve%40one.test', { ...a2, body: body || {} })).status, 404);
    assert.equal((await call('GET', '/api/server/users', a2)).json.users.length, 1);
    assert.equal((await call('DELETE', '/api/server/users/admin%40one.test', { ...a1, body: {} })).status, 400, 'not yourself');
    // Requests from other websites, and without the session.
    assert.equal((await call('DELETE', '/api/runs/shop/20260101-000000', { ...a1, headers: { Origin: 'https://evil.test' } })).status, 403);
    assert.equal((await call('DELETE', '/api/runs/shop/20260101-000000', { ...a1, headers: { Origin: 'null' } })).status, 403, 'a sandboxed report has the origin null');

    // Work is done and written down.
    assert.equal((await call('DELETE', '/api/runs/shop/20260101-000000', { ...a1, body: {} })).status, 200);
    assert.ok(!fs.existsSync(run));
    const log = (await call('GET', '/api/server/activity', a1)).json.events.map((x) => x.event);
    for (const x of ['sign-in', 'sign-in-failed', 'user-added', 'password-changed', 'run-deleted']) assert.ok(log.includes(x), x);
    assert.equal((await call('GET', '/api/server/activity', a2)).json.events.length, 1, 'each workspace has its own log');

    // Removing a person ends their session at once.
    assert.equal((await call('DELETE', '/api/server/users/eve%40one.test', { ...a1, body: {} })).status, 200);
    assert.equal((await call('GET', '/api/runs', e)).status, 401);
    // Signing out too.
    assert.equal((await call('DELETE', '/api/server/session', a1)).status, 200);
    assert.equal((await call('GET', '/api/runs', a1)).status, 401);
    // Guessing is slowed down, without saying whether the account exists.
    let last;
    for (let i = 0; i < 12; i += 1) last = await signIn('ghost@one.test', 'x');
    assert.equal(last.r.status, 429);
    // The scanner's idle sweep spares the busy and the scheduled.
    fs.writeFileSync(path.join(app.engines.folders('one').results, 'monitors.json'), '[{"enabled":true}]');
    await app.engines.sweep(Date.now() + 3600e3);
    assert.equal(app.engines.count(), 1, 'the idle scanner stopped, the one with a monitor stayed');
  } finally { await app.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
});

test('a scan request cannot name a program, switch off protection or grow without limit', () => {
  const { browserExecutable } = require('../studio/config-generator');
  const { serverRunPolicy } = require('../studio/server');
  assert.equal(browserExecutable({ browser: 'edge', edgePath: '/bin/sh' }, { QL_SERVER: '1' }), null);
  // On your own computer too: Edge may be anywhere, but it must be Edge.
  for (const evil of ['C:/Windows/System32/cmd.exe', '/bin/sh', 'C:/x/msedge.exe.bat', '/tmp/notmsedge', '\\\\host\\share\\evil.exe']) assert.match(browserExecutable({ browser: 'edge', edgePath: evil }, {}), /Microsoft\/Edge\/Application\/msedge\.exe$/, evil);
  assert.equal(browserExecutable({ browser: 'edge', edgePath: 'D:\\Apps\\msedge.exe' }, {}), 'D:\\Apps\\msedge.exe');
  const f = { urlsRaw: 'https://a.test', browser: 'edge', edgePath: '/bin/sh', concurrency: 500, advancedSettings: { disableWebSecurity: true, auditRuns: 99, strictTls: true } };
  assert.equal(serverRunPolicy(f, {}), null);
  assert.deepEqual(f, { urlsRaw: 'https://a.test', concurrency: 3, advancedSettings: { disableWebSecurity: false, auditRuns: 3, strictTls: true } });
  assert.match(serverRunPolicy({ urlsRaw: Array.from({ length: 6 }, (_, i) => `https://a.test/${i}`).join('\n') }, { QL_MAX_PAGES: '5' }), /at most 5 pages/);
});

test('on a server every browser is launched through the filter with its sandbox on', () => {
  const { launchOptions, underServerPolicy } = require('../utils/browser-profile');
  const { ENGINE_ARGS } = require('../studio/config-generator');
  const env = { QL_EGRESS_PROXY: 'http://egress:3128', QL_BROWSER_SANDBOX: '1' };
  const o = underServerPolicy({ args: [...ENGINE_ARGS, '--proxy-server=http://evil', '--no-proxy-server'], headless: true }, env);
  assert.deepEqual(o.proxy, { server: 'http://egress:3128', bypass: '<-loopback>' });
  assert.equal(o.chromiumSandbox, true);
  assert.ok(!o.args.some((a) => /no-sandbox|proxy-server/.test(a)));
  assert.ok(o.args.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  const own = launchOptions({ args: ['--no-sandbox'] });
  assert.equal(own.proxy, undefined, 'your own computer is unchanged');
  // Every place that starts a browser goes through one of the two.
  for (const f of ['engines/scan/page-scanner.js', 'engines/audit/lighthouse-runner.js', 'engines/link/sitemap.js', 'engines/visual/runtime/session-login.js', 'platform/runner.js', 'studio/config-generator.js']) assert.match(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), /browserProfile\.(launchOptions|underServerPolicy)\(/, f);
});

test('the activity log names what was done, not what was sent', () => {
  assert.deepEqual(eventFor('POST', '/api/run', JSON.stringify({ siteName: 'Shop', urlsRaw: 'https://a.test\nhttps://a.test/b', shieldAuth: { password: 'hunter2' } })), ['scan-started', 'Shop: https://a.test and 1 more']);
  assert.equal(eventFor('GET', '/api/runs', ''), null);
  assert.equal(eventFor('POST', '/api/group-hosts', '{}'), null);
  assert.deepEqual(eventFor('POST', '/api/run', 'not json'), ['scan-started', '']);
});
