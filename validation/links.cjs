'use strict';

/**
 * links.cjs — link checking against published answers and an independent tool.
 *
 * 1. The product, end to end (scan + validation, via the dashboard API), on
 *    real pages including the-internet's /status_codes, whose targets return
 *    exactly 200, 301, 404 and 500 by design.
 * 2. Constructed dead links: nonsense paths on real hosts, mixed with real
 *    pages, validated by both of the product's engines (native and JS).
 * 3. lychee on every URL the product checked.
 * Truth for "broken": the server's own answer to an independent HTTP client
 * (curl, browser user agent, redirects followed, retried on disagreement).
 *
 *   node validation/links.cjs   (needs the dashboard on :7894 and lychee on PATH)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { runNative } = require('../engines/native/qlens');
const { confusion } = require('./lib/metrics.cjs');

const OUT = path.join(__dirname, 'out');
const API = process.env.QL_VALIDATION_API || 'http://localhost:7894';
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus.json'), 'utf8'));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const BLOCKED = new Set([401, 403, 429, 999]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p, body) {
  const res = await fetch(`${API}${p}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return res.json();
}

async function productRun(urls, name) {
  const accepted = await api('/api/run', { action: 'links-only', siteName: `Validation links ${name}`, configSlug: `validation-links-${name}`, compareMode: 'baseline', urlsRaw: urls.join('\n'), viewportLabels: ['desktop'], checkLinks: true });
  if (!accepted.accepted) throw new Error(JSON.stringify(accepted));
  await sleep(2000);
  for (;;) {
    const st = await api('/api/status');
    if (st.state !== 'running') return st.plan;
    await sleep(3000);
  }
}

/** Independent truth: what the server answers to curl. */
function curlStatus(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = spawnSync('curl', ['-s', '-o', os.devNull, '-L', '--max-redirs', '8', '-m', '25', '-A', UA, '-w', '%{http_code}', url], { encoding: 'utf8' });
    const code = Number(r.stdout);
    if (code) return code;
  }
  return 0; // could not connect
}
const truthBroken = (code) => code === 0 || (code >= 400 && !BLOCKED.has(code));

function lychee(urls) {
  const file = path.join(os.tmpdir(), `ql-lychee-${process.pid}.txt`);
  fs.writeFileSync(file, urls.join('\n'));
  const r = spawnSync('lychee', ['--format', 'json', '--no-progress', '--max-redirects', '8', '--timeout', '25', '--max-retries', '2', '--user-agent', UA, '--accept', '200..=299', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  fs.rmSync(file, { force: true });
  let json = {};
  try { json = JSON.parse(r.stdout); } catch (_) { json = {}; }
  const failed = new Map();
  for (const list of Object.values(json.error_map || json.fail_map || {})) for (const e of list) failed.set(e.url, e.status && (e.status.code || e.status.text || JSON.stringify(e.status)));
  return { failed, stats: { total: json.total, successful: json.successful, errors: json.errors, excludes: json.excludes } };
}

async function main() {
  const out = { measuredAt: new Date().toISOString(), runs: [], links: [] };
  // 1. Product end to end.
  const sets = [
    ['statuscodes', [corpus.links.statusCodes]],
    ['books', [corpus.links.crawlSites[0]]],
    ['bihar', [corpus.links.crawlSites[1]]],
    ['internet', [corpus.links.crawlSites[2]]],
  ];
  const product = new Map();
  for (const [name, urls] of sets) {
    process.stdout.write(`\nproduct links: ${name} `);
    const plan = await productRun(urls, name);
    const runDir = path.join(__dirname, '..', 'backstop_data', 'projects', plan.slug, 'runs', plan.runId);
    const res = JSON.parse(fs.readFileSync(path.join(runDir, 'link-results.json'), 'utf8'));
    out.runs.push({ name, slug: plan.slug, runId: plan.runId, summary: res.summary });
    for (const p of res.pages || []) for (const l of p.links || []) if (/^https?:/.test(l.href)) product.set(l.href, { category: l.category, status: l.status, source: name });
  }

  // 2. Constructed dead links, both engines.
  const hosts = ['https://books.toscrape.com', 'https://biharunpacked.com', 'https://the-internet.herokuapp.com', 'https://www.w3.org'];
  const constructed = [];
  for (const h of hosts) {
    for (let i = 0; i < 3; i++) constructed.push({ href: `${h}/ql-validation-missing-${i}-${Date.now().toString(36)}`, injected: 'dead' });
    constructed.push({ href: `${h}/`, injected: 'live' });
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-linkdata-'));
  fs.writeFileSync(path.join(dataDir, 'constructed__desktop.json'), JSON.stringify({ requestedUrl: 'https://validation.local/', pageUrl: 'https://validation.local/', pageLabel: 'constructed', viewport: 'desktop', links: constructed.map((c) => ({ rawHref: c.href, href: c.href, text: 'x', selector: 'a', visible: true, count: 1 })) }));
  const { result: nativeRes } = await runNative(['links', dataDir], { timeoutMs: 300000 });
  const nativeCat = new Map();
  for (const p of nativeRes.pages || []) for (const l of p.links || []) nativeCat.set(l.href, l.category);
  // The JavaScript validator, as the fallback engine.
  let jsCat = new Map();
  try {
    const { validateLinks } = require('../engines/link/validator');
    if (typeof validateLinks === 'function') {
      const jsRes = await validateLinks(dataDir, {});
      for (const p of jsRes.pages || []) for (const l of p.links || []) jsCat.set(l.href, l.category);
    }
  } catch (e) { out.jsEngineNote = `JS validator not callable directly: ${e.message}`; }
  fs.rmSync(dataDir, { recursive: true, force: true });

  // 3. lychee + 4. curl truth for every URL.
  const urls = [...new Set([...product.keys(), ...constructed.map((c) => c.href)])].filter((u) => /^https?:/.test(u));
  process.stdout.write(`\nlychee on ${urls.length} URLs…`);
  const ly = lychee(urls);
  out.lycheeStats = ly.stats;
  process.stdout.write(`\ncurl truth on ${urls.length} URLs…`);
  for (const u of urls) {
    const code = curlStatus(u);
    const p = product.get(u);
    const inj = constructed.find((c) => c.href === u);
    out.links.push({
      url: u,
      truthStatus: code,
      truthBroken: truthBroken(code),
      truthBlocked: BLOCKED.has(code),
      product: p ? p.category : null,
      productStatus: p ? p.status : null,
      native: nativeCat.get(u) || null,
      js: jsCat.get(u) || null,
      lycheeFailed: ly.failed.has(u),
      lycheeDetail: ly.failed.get(u) || null,
      injected: inj ? inj.injected : null,
    });
  }
  const isBroken = (cat) => cat === 'broken';
  const scored = out.links.filter((l) => !l.truthBlocked);
  out.metrics = {
    productVsTruth: confusion(scored.filter((l) => l.product), { predicted: (l) => isBroken(l.product), actual: (l) => l.truthBroken }),
    nativeConstructed: confusion(scored.filter((l) => l.injected), { predicted: (l) => isBroken(l.native), actual: (l) => l.truthBroken }),
    jsConstructed: jsCat.size ? confusion(scored.filter((l) => l.injected), { predicted: (l) => isBroken(l.js), actual: (l) => l.truthBroken }) : null,
    lycheeVsTruth: confusion(scored, { predicted: (l) => l.lycheeFailed, actual: (l) => l.truthBroken }),
  };
  out.disagreements = out.links.filter((l) => l.product && (isBroken(l.product) !== l.lycheeFailed));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'links.json'), JSON.stringify(out, null, 2));
  console.log('\nwrote links.json', JSON.stringify(out.metrics, (k, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)));
}

main().catch((e) => { console.error(e); process.exit(1); });
