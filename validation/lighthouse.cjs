'use strict';

/**
 * lighthouse.cjs — lab numbers against other labs and the field.
 *
 * Same URLs, mobile, median of 3:
 *   product      engines/audit/lighthouse-runner.js as shipped
 *   lhci         Lighthouse CI (its own bundled Lighthouse)
 *   psi          Google's PageSpeed Insights lab run (keyless API)
 *   crux         Chrome UX Report field p75 from the same PSI response
 * Lab and field are expected to differ; the question is whether the product
 * ranks pages the same way and lands in the same rating bands.
 *
 *   node validation/lighthouse.cjs
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runLighthouseAudits } = require('../engines/audit/lighthouse-runner');

const OUT = path.join(__dirname, 'out');
const TOOLS = path.join(__dirname, '.tools', 'node_modules', '.bin');
const CHROME = process.env.QL_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URLS = ['https://www.python.org/', 'https://www.gov.uk/', 'https://www.w3.org/WAI/', 'https://biharunpacked.com/', 'https://books.toscrape.com/'];
const median = (xs) => { const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };

async function psi(url) {
  const q = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  q.searchParams.set('url', url);
  q.searchParams.set('strategy', 'mobile');
  q.searchParams.set('category', 'performance');
  if (process.env.PSI_API_KEY) q.searchParams.set('key', process.env.PSI_API_KEY);
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(q, { signal: AbortSignal.timeout(120000) });
    if (res.ok) {
      const j = await res.json();
      const a = (j.lighthouseResult || {}).audits || {};
      const field = (j.loadingExperience || {}).metrics || {};
      const origin = (j.originLoadingExperience || {}).metrics || {};
      const pick = (m) => (m ? { p75: m.percentile, category: m.category } : null);
      return {
        lab: { score: Math.round(((j.lighthouseResult || {}).categories || {}).performance?.score * 100), lcpMs: a['largest-contentful-paint']?.numericValue, cls: a['cumulative-layout-shift']?.numericValue, tbtMs: a['total-blocking-time']?.numericValue, lighthouseVersion: (j.lighthouseResult || {}).lighthouseVersion },
        field: { scope: j.loadingExperience && j.loadingExperience.id === url ? 'url' : 'origin-or-none', lcp: pick(field.LARGEST_CONTENTFUL_PAINT_MS), cls: pick(field.CUMULATIVE_LAYOUT_SHIFT_SCORE), inp: pick(field.INTERACTION_TO_NEXT_PAINT) },
        origin: { lcp: pick(origin.LARGEST_CONTENTFUL_PAINT_MS), cls: pick(origin.CUMULATIVE_LAYOUT_SHIFT_SCORE), inp: pick(origin.INTERACTION_TO_NEXT_PAINT) },
      };
    }
    const text = await res.text();
    if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 15000 * (attempt + 1))); continue; }
    return { error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
  }
  return { error: 'PSI did not answer after 3 attempts (quota without an API key)' };
}

function lhci(url) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-lhci-'));
  const r = spawnSync(path.join(TOOLS, process.platform === 'win32' ? 'lhci.cmd' : 'lhci'), ['collect', `--url=${url}`, '--numberOfRuns=3', `--settings.chromePath=${CHROME}`, '--settings.formFactor=mobile', '--settings.chromeFlags=--headless=new'], { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32', timeout: 600000 });
  const lhrDir = path.join(dir, '.lighthouseci');
  const lhrs = fs.existsSync(lhrDir) ? fs.readdirSync(lhrDir).filter((f) => /^lhr-.*\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(lhrDir, f), 'utf8'))) : [];
  fs.rmSync(dir, { recursive: true, force: true });
  if (!lhrs.length) return { error: (r.stderr || r.stdout || 'no reports').slice(-300) };
  return {
    score: median(lhrs.map((l) => Math.round((l.categories.performance.score || 0) * 100))),
    lcpMs: median(lhrs.map((l) => l.audits['largest-contentful-paint'].numericValue)),
    cls: median(lhrs.map((l) => l.audits['cumulative-layout-shift'].numericValue)),
    tbtMs: median(lhrs.map((l) => l.audits['total-blocking-time'].numericValue)),
    accessibility: median(lhrs.map((l) => Math.round((l.categories.accessibility?.score || 0) * 100))),
    lighthouseVersion: lhrs[0].lighthouseVersion,
  };
}

async function main() {
  const out = { measuredAt: new Date().toISOString(), urls: URLS, rows: [] };
  process.stdout.write('product… ');
  const t0 = Date.now();
  const product = await runLighthouseAudits(URLS, { categories: ['performance', 'accessibility'], formFactor: 'mobile', runs: 3, chromePath: undefined });
  out.productMs = Date.now() - t0;
  for (const [i, url] of URLS.entries()) {
    process.stdout.write(`\n${url}: lhci… `);
    const l = lhci(url);
    process.stdout.write('psi… ');
    const p = await psi(url);
    const pr = product[i] || {};
    out.rows.push({
      url,
      product: pr.status === 'success' ? { score: pr.scores.performance, accessibility: pr.scores.accessibility, lcpMs: pr.metrics.largestContentfulPaintMs, cls: pr.metrics.cumulativeLayoutShift, tbtMs: pr.metrics.totalBlockingTimeMs, runs: pr.runs, range: pr.scoreRange } : { error: pr.error || pr.statusLabel },
      lhci: l,
      psi: p,
    });
  }
  // Do the labs rank the pages the same way?
  const ranks = (key) => URLS.map((u) => out.rows.find((r) => r.url === u)).map((r) => key(r));
  const spearman = (a, b) => {
    const idx = a.map((_, i) => i).filter((i) => typeof a[i] === 'number' && typeof b[i] === 'number');
    if (idx.length < 3) return null;
    const rank = (xs) => { const s = [...xs].map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = []; s.forEach(([, i], k) => { r[i] = k + 1; }); return r; };
    const ra = rank(idx.map((i) => a[i]));
    const rb = rank(idx.map((i) => b[i]));
    const n = idx.length;
    const d2 = ra.reduce((acc, v, k) => acc + (v - rb[k]) ** 2, 0);
    return 1 - (6 * d2) / (n * (n * n - 1));
  };
  out.agreement = {
    scoreProductVsLhci: spearman(ranks((r) => r.product.score), ranks((r) => r.lhci.score)),
    scoreProductVsPsi: spearman(ranks((r) => r.product.score), ranks((r) => r.psi.lab && r.psi.lab.score)),
    lcpProductVsField: spearman(ranks((r) => r.product.lcpMs), ranks((r) => r.psi.origin && r.psi.origin.lcp && r.psi.origin.lcp.p75)),
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'lighthouse.json'), JSON.stringify(out, null, 2));
  console.log('\nwrote lighthouse.json', JSON.stringify(out.agreement));
}

main().catch((e) => { console.error(e); process.exit(1); });
