'use strict';

/**
 * report.cjs — turn validation/out/*.json into the tables of the evidence
 * report. Every number in modernization/10-evidence-report.md that comes from
 * a measurement is printed here from the raw files; nothing is typed by hand.
 *
 *   node validation/report.cjs > validation/out/tables.md
 */

const fs = require('fs');
const path = require('path');
const { confusion, pairwise, matrixMarkdown, pct, wilson } = require('./lib/metrics.cjs');

const OUT = path.join(__dirname, 'out');
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')); } catch (_) { return null; } };
const lines = [];
const say = (s = '') => lines.push(s);

function faultInjection(file, title) {
  const d = read(file);
  if (!d) return;
  const cs = d.cases.filter((c) => !c.skipped);
  say(`### ${title}`);
  say(`Source: \`validation/out/${file}\` (${d.measuredAt}); ${d.cases.length} cases on ${new Set(d.cases.map((c) => c.url)).size} real pages, ${d.cases.length - cs.length} skipped (no suitable element).`);
  say();
  say(matrixMarkdown('Visual pass/fail (strict profile)', confusion(cs, { predicted: (c) => c.predictedChange, actual: (c) => c.expectedChange })));
  say();
  const pos = cs.filter((c) => c.expectedChange && c.predictedChange);
  say(`**Root cause on detected changes** — located on the mutated element: ${pos.filter((c) => c.located).length}/${pos.length} (${pct(pos.filter((c) => c.located).length / pos.length)}); located *and* described correctly: ${pos.filter((c) => c.wordingOk).length}/${pos.length} (${pct(pos.filter((c) => c.wordingOk).length / pos.length)}).`);
  say();
  say('| Mutation | Cases | Detected | Located | Described correctly |');
  say('|---|---|---|---|---|');
  const kinds = [...new Set(cs.map((c) => c.kind))];
  for (const k of kinds) {
    const g = cs.filter((c) => c.kind === k);
    say(`| ${k}${['none', 'attr'].includes(k) ? ' (no visual change)' : ''} | ${g.length} | ${g.filter((c) => c.predictedChange).length} | ${['none', 'attr'].includes(k) ? '—' : g.filter((c) => c.located).length} | ${['none', 'attr'].includes(k) ? '—' : g.filter((c) => c.wordingOk).length} |`);
  }
  say();
  if (d.grouping && d.grouping.length) {
    say(matrixMarkdown('Grouping (pairs of screenshots put in the same group)', pairwise(d.grouping.filter((g) => g.status === 'fail'), { predicted: (g) => g.group, actual: (g) => g.truth })));
    say();
  }
  const fps = cs.filter((c) => c.predictedChange && !c.expectedChange);
  if (fps.length) say(`False alarms by host: ${Object.entries(fps.reduce((a, c) => { const h = new URL(c.url).host; a[h] = (a[h] || 0) + 1; return a; }, {})).map(([h, n]) => `${h} ${n}`).join(', ')}.`);
  say();
}

function repeats(file, title) {
  const d = read(file);
  if (!d) return;
  say(`### ${title}`);
  say(`Source: \`validation/out/${file}\` (${d.measuredAt}), one machine: ${d.machine}. Each page captured ${d.repeats + 1} times with nothing changed; every repeat compared with the first.`);
  say();
  say('| Page | Comparisons | Strict false alarms | Tolerant false alarms | Max changed px |');
  say('|---|---|---|---|---|');
  let n = 0; let fs_ = 0; let ft = 0;
  for (const p of d.pages) {
    const comps = p.captures - 1;
    n += comps; fs_ += p.strictFalseAlarms; ft += p.tolerantFalseAlarms;
    say(`| ${p.url} | ${comps} | ${p.strictFalseAlarms} | ${p.tolerantFalseAlarms} | ${Math.max(0, ...p.changedPixels.filter((x) => typeof x === 'number'))} |`);
  }
  const ci = wilson(fs_, n);
  say(`| **All** | **${n}** | **${fs_} (${pct(fs_ / n)}, 95 % CI ${pct(ci[0])}–${pct(ci[1])})** | **${ft} (${pct(ft / n)})** | |`);
  say();
  if (d.flake && d.flake.length) {
    say(matrixMarkdown('Flake detection (unstable = positive)', confusion(d.flake, { predicted: (f) => f.predicted === 'unstable', actual: (f) => f.truth === 'unstable' })));
    const clocks = d.flake.filter((f) => f.namesClock !== null);
    say();
    say(`Moving element named correctly (injected clock): ${clocks.filter((f) => f.namesClock).length}/${clocks.length}.`);
    say();
    say('| Page | How | Truth | Predicted (5 trials) |');
    say('|---|---|---|---|');
    const by = {};
    for (const f of d.flake) { const k = `${f.url}|${f.how}`; (by[k] ||= { f, p: [] }).p.push(f.predicted); }
    for (const { f, p } of Object.values(by)) say(`| ${f.url} | ${f.how} | ${f.truth} | ${p.join(', ')} |`);
    say();
  }
}

function wayback() {
  const d = read('wayback.json');
  if (!d) return;
  say('### Real deploys (Wayback Machine pairs)');
  say(`Source: \`validation/out/wayback.json\` (${d.measuredAt}). Truth = visible text of the archived documents.`);
  say();
  const changed = d.pairs.filter((p) => p.textChanged);
  say(`Pairs with a visible text change: ${changed.length}/${d.pairs.length}; reported as changed: ${changed.filter((p) => p.status === 'fail').length}/${changed.length}.`);
  const claims = d.pairs.flatMap((p) => p.textClaims);
  say(`Text claims made by root cause: ${claims.length}; verified against both archived documents: ${claims.filter((c) => c.verified).length} (${pct(claims.length ? claims.filter((c) => c.verified).length / claims.length : null)}).`);
  const cov = changed.map((p) => p.coverage).filter((x) => typeof x === 'number');
  say(`Changed lines mentioned by root cause (mean over pairs): ${pct(cov.length ? cov.reduce((a, b) => a + b, 0) / cov.length : null)}.`);
  say();
  say('| Site | From → to | Text changed | Result | Changed px | Regions | Claims verified |');
  say('|---|---|---|---|---|---|---|');
  for (const p of d.pairs) say(`| ${p.site} | ${p.from} → ${p.to} | ${p.textChanged ? `yes (+${p.addedLines.length}/−${p.removedLines.length} lines)` : 'no'} | ${p.status} | ${p.changedPixels} | ${p.regions} | ${p.textClaims.filter((c) => c.verified).length}/${p.textClaims.length} |`);
  say();
}

function links() {
  const d = read('links.json');
  if (!d) return;
  say('### Links');
  say(`Source: \`validation/out/links.json\` (${d.measuredAt}). Truth = server answer to curl; 401/403/429 excluded as "needs access".`);
  say();
  say(matrixMarkdown('Product end to end vs truth', d.metrics.productVsTruth));
  say();
  say(matrixMarkdown('Product native engine, constructed dead links', d.metrics.nativeConstructed));
  say();
  if (d.metrics.jsConstructed) { say(matrixMarkdown('Product JavaScript engine, constructed dead links', d.metrics.jsConstructed)); say(); }
  say(matrixMarkdown('lychee vs truth', d.metrics.lycheeVsTruth));
  say();
  say('Disagreements between the product and lychee:');
  say();
  say('| URL | Product | lychee | curl | Who is right |');
  say('|---|---|---|---|---|');
  for (const l of d.disagreements) say(`| ${l.url} | ${l.product} (${l.productStatus}) | ${l.lycheeFailed ? `failed (${l.lycheeDetail})` : 'ok'} | ${l.truthStatus} | ${l.truthStatus === 401 ? 'Both see 401; the product calls it "needs access", lychee a failure' : l.truthStatus === 301 ? 'A 301 with no redirect target: arguable; the product treats a redirect answer as reachable' : ''} |`);
  say();
}

function a11y() {
  const d = read('a11y.json');
  if (!d) return;
  say('### Accessibility');
  say(`Source: \`validation/out/a11y.json\` (${d.measuredAt}). W3C ACT Rules test cases for the ${d.act.rules} rules axe-core declares it implements (${d.act.testcases} test cases).`);
  say();
  say(matrixMarkdown('ACT test cases, violations only', d.act.metrics));
  say();
  say(matrixMarkdown('ACT test cases, "needs review" counted as a failure', d.act.metricsCountingReviewAsFail));
  say();
  const aaa = new Set(['09o5cg', 'b20e66']);
  const scored = d.act.cases.filter((c) => !c.error && !aaa.has(c.rule));
  say(matrixMarkdown('ACT test cases within QualityLens scope (AAA-only rules removed)', confusion(scored, { predicted: (c) => c.predictedFail, actual: (c) => c.expected === 'failed' })));
  say();
  say('| ACT rule | axe rule(s) | TP | FP | FN | TN |');
  say('|---|---|---|---|---|---|');
  for (const r of d.act.perRule.filter((r) => r.fn + r.fp > 0)) say(`| ${r.rule} ${r.name} | ${r.axe.join(', ')}${r.runByProduct.length ? '' : ' (not run: AAA)'} | ${r.tp} | ${r.fp} | ${r.fn} | ${r.tn} |`);
  say();
  const bad = read('a11y-bad.json');
  if (bad) {
    say(`W3C BAD "before" page: W3C's evaluation report lists ${bad.w3cFailedAAA.length} failed A/AA criteria. QualityLens found ${bad.product.matched.length} (${bad.product.matched.join(', ')}); HTML_CodeSniffer (pa11y) found ${bad.htmlcs.matched.length} (${bad.htmlcs.matched.join(', ')}); together ${bad.union.length} (${pct(bad.unionRecall)}).`);
    say();
  }
  say('| Page | QualityLens criteria | HTML_CodeSniffer criteria | Both | Only QualityLens | Only HTML_CodeSniffer |');
  say('|---|---|---|---|---|---|');
  for (const c of d.compare) say(`| ${c.url} | ${c.productSC.join(', ') || '—'} | ${c.htmlcsSC.join(', ') || '—'} | ${c.both.join(', ') || '—'} | ${c.onlyProduct.join(', ') || '—'} | ${c.onlyHtmlcs.join(', ') || '—'} |`);
  say();
}

function lighthouse() {
  const d = read('lighthouse.json');
  if (!d) return;
  say('### Lighthouse and field data');
  say(`Source: \`validation/out/lighthouse.json\` (${d.measuredAt}). Mobile, median of 3.`);
  say();
  say('| URL | QualityLens score / LCP | Lighthouse CI score / LCP | PageSpeed lab score / LCP | CrUX field LCP p75 (origin) |');
  say('|---|---|---|---|---|');
  const f = (x) => (typeof x === 'number' ? `${(x / 1000).toFixed(2)} s` : '—');
  for (const r of d.rows) say(`| ${r.url} | ${r.product.score ?? r.product.error ?? '—'} / ${f(r.product.lcpMs)} | ${r.lhci.score ?? '—'} / ${f(r.lhci.lcpMs)} | ${r.psi.lab ? `${r.psi.lab.score} / ${f(r.psi.lab.lcpMs)}` : (r.psi.error || '—').slice(0, 60)} | ${r.psi.origin && r.psi.origin.lcp ? `${f(r.psi.origin.lcp.p75)} (${r.psi.origin.lcp.category})` : '—'} |`);
  say();
  say(`Rank agreement (Spearman): QualityLens vs Lighthouse CI scores ${fmt(d.agreement.scoreProductVsLhci)}; vs PageSpeed lab ${fmt(d.agreement.scoreProductVsPsi)}; QualityLens lab LCP vs CrUX field LCP ${fmt(d.agreement.lcpProductVsField)}.`);
  say();
}
const fmt = (x) => (typeof x === 'number' ? x.toFixed(2) : 'n/a');

say('<!-- generated by validation/report.cjs -->');
faultInjection('fault-injection.json', 'Fault injection (as shipped)');
faultInjection('fault-injection-after.json', 'Fault injection (after fixes)');
repeats('repeat-and-flake.json', 'False alarms and flake detection (as shipped)');
repeats('repeat-and-flake-after.json', 'False alarms and flake detection (after fixes)');
wayback();
links();
a11y();
lighthouse();
process.stdout.write(lines.join('\n'));
