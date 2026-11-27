'use strict';

/**
 * a11y.cjs — accessibility against published answers and another engine.
 *
 * 1. W3C ACT Rules test cases: every HTML test case of a rule that axe-core
 *    declares it implements (axe's own actIds). Expected "failed" must be
 *    reported as a violation of a mapped rule by the product's scanner
 *    (auditAccessibility, as shipped, same tags); "passed"/"inapplicable"
 *    must not. Rules axe maps but the product's tag set never runs are
 *    counted, as they are a real gap.
 * 2. W3C's Before and After Demonstration (BAD): the "before" page has
 *    published barriers, the "after" page is the repaired version.
 * 3. pa11y with HTML_CodeSniffer (a different engine) on BAD and real pages:
 *    agreement by WCAG success criterion.
 *
 *   node validation/a11y.cjs
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { chromium } = require('playwright');
const { auditAccessibility } = require('../engines/scan/page-scanner');
const { confusion } = require('./lib/metrics.cjs');

const OUT = path.join(__dirname, 'out');
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus.json'), 'utf8'));
const TOOLS = path.join(__dirname, '.tools', 'node_modules', '.bin');
const CHROME = process.env.QL_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

/** WCAG success criteria from axe tags ("wcag111" → "1.1.1"). */
const scFromTags = (tags) => (tags || []).map((t) => /^wcag(\d)(\d)(\d+)$/.exec(t)).filter(Boolean).map((m) => `${m[1]}.${m[2]}.${m[3]}`);
/** From HTML_CodeSniffer codes ("WCAG2AA.Principle1.Guideline1_1.1_1_1.H37" → "1.1.1"). */
const scFromHtmlcs = (code) => { const m = /\.(\d)_(\d)_(\d+)\./.exec(code || ''); return m ? `${m[1]}.${m[2]}.${m[3]}` : null; };

async function main() {
  const out = { measuredAt: new Date().toISOString() };
  const browser = await chromium.launch();

  // axe's own ACT mapping.
  const probe = await browser.newPage();
  await probe.setContent('<html lang="en"><body></body></html>');
  await probe.evaluate(fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
  const rules = await probe.evaluate(() => axe.getRules().map((r) => ({ id: r.ruleId, act: r.actIds || [], tags: r.tags })));
  await probe.close();
  const productTags = new Set(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa', 'best-practice']);
  const byAct = new Map();
  for (const r of rules) for (const a of r.act) { if (!byAct.has(a)) byAct.set(a, []); byAct.get(a).push(r); }

  // 1. ACT test cases.
  const tc = (await (await fetch(corpus.a11y.act)).json()).testcases.filter((t) => byAct.has(t.ruleId) && /\.html$/.test(t.url));
  out.act = { testcases: tc.length, rules: [...new Set(tc.map((t) => t.ruleId))].length, cases: [] };
  const queue = [...tc];
  const worker = async () => {
    const page = await browser.newPage();
    while (queue.length) {
      const t = queue.shift();
      const mapped = byAct.get(t.ruleId);
      const runByProduct = mapped.filter((r) => r.tags.some((x) => productTags.has(x)));
      try {
        await page.goto(t.url, { waitUntil: 'load', timeout: 30000 });
        const res = await auditAccessibility(page);
        const ids = new Set(res.violations.map((v) => v.id));
        const incomplete = new Set(res.incomplete.map((v) => v.id));
        out.act.cases.push({
          rule: t.ruleId, ruleName: t.ruleName, title: t.testcaseTitle, url: t.url, expected: t.expected,
          axeRules: mapped.map((r) => r.id), runByProduct: runByProduct.map((r) => r.id),
          predictedFail: mapped.some((r) => ids.has(r.id)),
          needsReview: mapped.some((r) => incomplete.has(r.id)),
        });
      } catch (e) {
        out.act.cases.push({ rule: t.ruleId, url: t.url, expected: t.expected, error: e.message.split('\n')[0] });
      }
      if (out.act.cases.length % 50 === 0) process.stdout.write(`${out.act.cases.length} `);
    }
    await page.close();
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  const scored = out.act.cases.filter((c) => !c.error);
  out.act.metrics = confusion(scored, { predicted: (c) => c.predictedFail, actual: (c) => c.expected === 'failed' });
  out.act.metricsCountingReviewAsFail = confusion(scored, { predicted: (c) => c.predictedFail || c.needsReview, actual: (c) => c.expected === 'failed' });
  const perRule = {};
  for (const c of scored) {
    const r = (perRule[c.rule] ||= { rule: c.rule, name: c.ruleName, axe: c.axeRules, runByProduct: c.runByProduct, tp: 0, fp: 0, fn: 0, tn: 0 });
    const a = c.expected === 'failed';
    if (c.predictedFail && a) r.tp += 1; else if (c.predictedFail) r.fp += 1; else if (a) r.fn += 1; else r.tn += 1;
  }
  out.act.perRule = Object.values(perRule).sort((x, y) => (y.fn + y.fp) - (x.fn + x.fp));
  out.act.mappedButNotRun = Object.values(perRule).filter((r) => !r.runByProduct.length).map((r) => ({ rule: r.rule, name: r.name, axe: r.axe }));

  // 2 + 3. BAD and real pages: product vs pa11y (HTML_CodeSniffer).
  const pages = [corpus.a11y.bad.before, corpus.a11y.bad.after, 'https://books.toscrape.com/', 'https://biharunpacked.com/', 'https://www.python.org/', 'https://the-internet.herokuapp.com/'];
  const cfgFile = path.join(OUT, 'pa11y-config.json');
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(cfgFile, JSON.stringify({ chromeLaunchConfig: { executablePath: CHROME, args: ['--no-sandbox'] }, timeout: 60000 }));
  out.compare = [];
  for (const url of pages) {
    process.stdout.write(`\ncompare ${url}`);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    let product = null;
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 60000 });
      product = await auditAccessibility(page);
    } catch (e) { product = { error: e.message }; }
    await page.close();
    const run = (runner) => {
      const r = spawnSync(path.join(TOOLS, process.platform === 'win32' ? 'pa11y.cmd' : 'pa11y'), ['--runner', runner, '--standard', 'WCAG2AA', '--reporter', 'json', '--config', cfgFile, url], { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024, timeout: 180000 });
      try { return JSON.parse(r.stdout || '[]'); } catch (_) { return { error: (r.stderr || r.stdout || '').slice(0, 300) }; }
    };
    const htmlcs = run('htmlcs');
    const productSC = new Set((product.violations || []).flatMap((v) => scFromTags(v.tags)));
    const htmlcsErrors = Array.isArray(htmlcs) ? htmlcs.filter((i) => i.type === 'error') : [];
    const htmlcsSC = new Set(htmlcsErrors.map((i) => scFromHtmlcs(i.code)).filter(Boolean));
    out.compare.push({
      url,
      productViolations: (product.violations || []).map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodeCount, sc: scFromTags(v.tags) })),
      productError: product.error || null,
      htmlcsErrors: htmlcsErrors.length,
      htmlcsError: Array.isArray(htmlcs) ? null : htmlcs.error,
      productSC: [...productSC].sort(),
      htmlcsSC: [...htmlcsSC].sort(),
      both: [...productSC].filter((s) => htmlcsSC.has(s)).sort(),
      onlyProduct: [...productSC].filter((s) => !htmlcsSC.has(s)).sort(),
      onlyHtmlcs: [...htmlcsSC].filter((s) => !productSC.has(s)).sort(),
      htmlcsSample: htmlcsErrors.slice(0, 40).map((i) => ({ code: i.code, message: i.message.slice(0, 160), selector: i.selector })),
    });
  }
  await browser.close();
  fs.writeFileSync(path.join(OUT, 'a11y.json'), JSON.stringify(out, null, 2));
  console.log(`\nwrote a11y.json — ACT ${JSON.stringify({ p: out.act.metrics.precision, r: out.act.metrics.recall, n: out.act.metrics.n })}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
