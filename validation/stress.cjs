'use strict';

/**
 * stress.cjs — hard real-world conditions, through the product end to end.
 *
 *   auth        a local fixture behind HTTP Basic auth (test credentials made
 *               here, never a third party's): with credentials the page must
 *               be checked; without them the run must say so, not pass.
 *               Plus the-internet's /basic_auth without credentials (real 401).
 *   spa         demo.playwright.dev/todomvc, baseline + test twice: no false
 *               visual change, links/a11y/health results produced.
 *   cookie wall www.gov.uk (consent banner): is the banner in the capture,
 *               and do two consecutive runs agree?
 *   A/B test    the-internet /abtest serves variants at random by design:
 *               five baseline+test runs; how often a change is reported and
 *               whether the flake check calls it unstable.
 *   crawl       qlens crawl of books.toscrape (1,000+ pages), then a links +
 *               health scan of 500 pages; time and memory per stage.
 *
 *   node validation/stress.cjs [--only=auth,spa,...]
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawnSync, execFileSync } = require('child_process');
const { runNative } = require('../engines/native/qlens');

const OUT = path.join(__dirname, 'out');
const API = process.env.QL_VALIDATION_API || 'http://localhost:7894';
const ROOT = path.join(__dirname, '..');
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus.json'), 'utf8'));
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];
const want = (k) => !only || only.split(',').includes(k);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(p, body) {
  const res = await fetch(`${API}${p}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return res.json();
}

/** Total working set of browser and engine processes, sampled. */
function sampleMemoryMb() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', "(Get-Process node,chrome,chrome-headless-shell,headless_shell,qlens -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum"], { encoding: 'utf8', timeout: 10000 });
    return Math.round(Number(out.trim()) / 1048576);
  } catch (_) { return null; }
}

async function runAndWait(form) {
  const t0 = Date.now();
  const accepted = await api('/api/run', form);
  if (!accepted.accepted) throw new Error(JSON.stringify(accepted));
  const mem = [];
  await sleep(1500);
  for (;;) {
    const st = await api('/api/status');
    const m = sampleMemoryMb();
    if (m) mem.push(m);
    if (st.state !== 'running') {
      const runDir = path.join(ROOT, 'backstop_data', 'projects', st.plan.slug, 'runs', st.plan.runId);
      return { st, runDir, ms: Date.now() - t0, peakMb: Math.max(...mem, 0), meanMb: mem.length ? Math.round(mem.reduce((a, b) => a + b, 0) / mem.length) : null };
    }
    await sleep(2500);
  }
}
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };

/** Stage durations from the run log (lines are timestamped). */
function stageTimes(st) {
  const logs = path.join(ROOT, 'backstop_data', 'logs');
  const file = fs.readdirSync(logs).filter((f) => f.startsWith(st.plan.runId)).map((f) => path.join(logs, f))[0];
  if (!file) return null;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const marks = [];
  for (const l of lines) {
    const m = /^(\d\d):(\d\d):(\d\d) \[QA\] (.*)$/.exec(l);
    if (m && /Capturing|Running visual|Scanning|Validating|link|Lighthouse|Flake|Baseline|Accessibility|health|Sealed|sealed|Budgets/i.test(m[4])) marks.push({ t: Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]), what: m[4].slice(0, 90) });
  }
  return marks.map((m, i) => ({ what: m.what, seconds: (marks[i + 1] ? marks[i + 1].t : marks[m.length - 1] ? marks[marks.length - 1].t : m.t) - m.t }));
}

async function authCase() {
  const user = 'qa-fixture';
  const pass = crypto.randomBytes(9).toString('base64url');
  const server = http.createServer((req, res) => {
    const ok = req.headers.authorization === `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    if (!ok) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="fixture"', 'Content-Type': 'text/html' }); res.end('<h1>401 Unauthorized</h1>'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><html lang="en"><title>Members</title><main><h1>Members area</h1><p>Signed in.</p><a href="/">Home</a></main></html>');
  });
  await new Promise((r) => server.listen(18441, '127.0.0.1', r));
  const url = 'http://127.0.0.1:18441/';
  const base = { action: 'health-only', compareMode: 'baseline', urlsRaw: url, viewportLabels: ['desktop'], checkHealth: true };
  const withCreds = await runAndWait({ ...base, siteName: 'Validation auth with', configSlug: 'validation-auth-with', shieldAuth: { username: user, password: pass } });
  const without = await runAndWait({ ...base, siteName: 'Validation auth without', configSlug: 'validation-auth-without' });
  server.close();
  const real = await runAndWait({ action: 'health-only', compareMode: 'baseline', urlsRaw: corpus.stress.basicAuth, viewportLabels: ['desktop'], checkHealth: true, siteName: 'Validation basic auth real', configSlug: 'validation-basic-auth-real' });
  const verdict = (r) => { const h = readJson(path.join(r.runDir, 'health-results.json')); const p = h && h.pages && h.pages[0]; return p ? { verdict: p.verdict, status: p.checks && p.checks[0] && p.checks[0].status, reasons: p.checks && p.checks[0] && p.checks[0].reasons } : null; };
  // The password must not be on disk anywhere in the run.
  const leaked = (dir) => { const hits = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (fs.statSync(f).size < 20e6 && fs.readFileSync(f).includes(pass)) hits.push(path.relative(ROOT, f)); } }; walk(dir); return hits; };
  return {
    withCredentials: verdict(withCreds),
    withoutCredentials: verdict(without),
    realBasicAuthWithoutCredentials: verdict(real),
    passwordOnDisk: [...leaked(withCreds.runDir), ...leaked(path.join(ROOT, 'backstop_data', 'logs'))],
  };
}

async function visualTwice(name, url, extra = {}) {
  const form = { action: 'reference-and-test', compareMode: 'baseline', urlsRaw: url, viewportLabels: ['desktop'], checkVisual: true, checkLinks: true, checkHealth: true, checkA11y: true, siteName: `Validation ${name}`, configSlug: `validation-${name}`, ...extra };
  const first = await runAndWait(form);
  const second = await runAndWait({ ...form, action: 'test' });
  const visual = (r) => { const f = readJson(path.join(r.runDir, 'flake-check.json')); const s = readJson(path.join(r.runDir, 'run-summary.json')) || {}; return { outcome: s.outcome, findings: s.findings, flake: f && f.pairs }; };
  return { first: { ...visual(first), ms: first.ms, peakMb: first.peakMb }, second: { ...visual(second), ms: second.ms, peakMb: second.peakMb }, runDir: second.runDir };
}

function save(out) {
  fs.mkdirSync(OUT, { recursive: true });
  // Paths relative to the repository: no user names in committed evidence.
  const text = JSON.stringify(out, null, 2).split(JSON.stringify(ROOT).slice(1, -1)).join('.');
  fs.writeFileSync(path.join(OUT, 'stress.json'), text);
}

async function main() {
  const out = { measuredAt: new Date().toISOString(), machine: `${os.cpus()[0].model}, ${os.cpus().length} threads, ${Math.round(os.totalmem() / 2 ** 30)} GB` };
  if (want('auth')) { process.stdout.write('\nauth…'); out.auth = await authCase(); }
  save(out);
  if (want('spa')) { process.stdout.write('\nspa…'); out.spa = await visualTwice('spa', corpus.stress.spa); }
  save(out);
  if (want('cookie')) {
    process.stdout.write('\ncookie wall…');
    const r = await visualTwice('cookiewall', corpus.stress.cookieWall);
    const mapDir = path.join(r.runDir, 'element-maps', 'test');
    const map = fs.existsSync(mapDir) ? readJson(fs.readdirSync(mapDir).map((f) => path.join(mapDir, f))[0]) : null;
    r.bannerInCapture = !!(map && map.elements.some((e) => /cookies on gov\.uk|accept additional cookies/i.test(e.text || '')));
    out.cookieWall = r;
  }
  save(out);
  if (want('ab')) {
    process.stdout.write('\nA/B…');
    out.abTest = [];
    for (let i = 0; i < 5; i++) {
      const form = { action: 'reference-and-test', compareMode: 'baseline', urlsRaw: corpus.stress.abTest, viewportLabels: ['desktop'], checkVisual: true, siteName: `Validation abtest ${i}`, configSlug: `validation-abtest-${i}` };
      const r = await runAndWait(form);
      const s = readJson(path.join(r.runDir, 'run-summary.json')) || {};
      const f = readJson(path.join(r.runDir, 'flake-check.json'));
      out.abTest.push({ outcome: s.outcome, visualFindings: (s.findings || {}).visual || 0, flake: f && f.pairs && f.pairs.map((p) => (p.stable ? 'stable' : 'unstable')) });
    }
  }
  save(out);
  if (want('crawl')) {
    process.stdout.write('\ncrawl…');
    const t0 = Date.now();
    const memBefore = sampleMemoryMb();
    let peak = 0;
    const timer = setInterval(() => { const m = sampleMemoryMb(); if (m > peak) peak = m; }, 2000);
    const { result } = await runNative(['crawl', corpus.stress.crawl, '--max-pages', '1200', '--max-duration-sec', '600', '--concurrency', '8', '--per-host', '4', '--host-spacing-ms', '50'], { timeoutMs: 700000 });
    clearInterval(timer);
    const pages = (result.pages || []).filter((p) => p.status === 200).map((p) => p.url);
    out.crawl = { found: (result.pages || []).length, ok: pages.length, ms: Date.now() - t0, peakMbAllEngines: peak, baselineMb: memBefore, partial: !!result.partial };
    const sample = pages.filter((u) => /\/catalogue\//.test(u)).slice(0, 500);
    process.stdout.write(` scanning ${sample.length} pages…`);
    const r = await runAndWait({ action: 'test', compareMode: 'baseline', urlsRaw: sample.join('\n'), viewportLabels: ['desktop'], checkLinks: true, checkHealth: true, siteName: 'Validation crawl scan', configSlug: 'validation-crawl-scan', concurrency: 4 });
    const s = readJson(path.join(r.runDir, 'run-summary.json')) || {};
    const scan = readJson(path.join(r.runDir, 'scan-summary.json')) || {};
    out.crawlScan = { pages: sample.length, outcome: s.outcome, ms: r.ms, perPageMs: Math.round(r.ms / Math.max(1, sample.length)), peakMb: r.peakMb, meanMb: r.meanMb, scanned: scan.scanned, failed: scan.failed, stages: stageTimes(r.st), findings: s.findings };
  }
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, 'stress.json');
  const prior = readJson(file) || {};
  fs.writeFileSync(file, JSON.stringify({ ...prior, ...out }, null, 2));
  console.log('\nwrote stress.json');
}

main().catch((e) => { console.error(e); process.exit(1); });
