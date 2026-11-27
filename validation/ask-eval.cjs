'use strict';

/**
 * ask-eval.cjs — is "Ask your runs" right?
 *
 * Questions are generated from the same digest the model sees, with answers
 * computed from the data (not judged by anyone): the site with the most
 * critical issues, a site's open issue count, its latest score, the check
 * that found most, an issue's status. The model's answer is correct when it
 * contains the true value. The keyword fallback is graded the same way.
 *
 *   node validation/ask-eval.cjs
 */

const fs = require('fs');
const path = require('path');
const { ask, digest } = require('../engines/report/ask');

const OUT = path.join(__dirname, 'out');
const PROJECTS = path.join(__dirname, '..', 'backstop_data', 'projects');
const CHECK = { health: 'health', links: 'links', images: 'images', console: 'browser errors', layout: 'layout', a11y: 'accessibility', audit: 'lighthouse', visual: 'visual' };

async function main() {
  const { sites } = digest(PROJECTS);
  // Only sites a person would ask about: skip the harness's own throwaway runs.
  const real = sites.filter((s) => !/^validation/i.test(s.site) && s.issues.length);
  const qs = [];
  const crit = (s) => s.issues.filter((i) => i.severity === 'critical' && !i.triage).length;
  const top = [...real].sort((a, b) => crit(b) - crit(a));
  if (top.length && crit(top[0]) > crit(top[1] || { issues: [] })) qs.push({ q: 'Which site has the most open critical issues?', truth: [top[0].site], kind: 'which site' });
  for (const s of real.slice(0, 6)) {
    qs.push({ q: `How many open issues does ${s.site} have in its latest run?`, truth: [String(s.issues.filter((i) => !i.triage).length)], kind: 'count' });
    if (typeof s.score === 'number') qs.push({ q: `What is the latest quality score of ${s.site}?`, truth: [String(s.score)], kind: 'score' });
    const byCheck = {};
    for (const i of s.issues) byCheck[i.check] = (byCheck[i.check] || 0) + 1;
    const sorted = Object.entries(byCheck).sort((a, b) => b[1] - a[1]);
    if (sorted.length && (!sorted[1] || sorted[0][1] > sorted[1][1])) qs.push({ q: `Which check found the most issues on ${s.site}?`, truth: [sorted[0][0]], kind: 'which check' });
    const issue = s.issues.find((i) => i.status === 'new' || i.status === 'ongoing');
    if (issue) qs.push({ q: `On ${s.site}, is the issue "${issue.title}" new or still open from before?`, truth: issue.status === 'new' ? ['new'] : ['still open', 'ongoing', 'previous', 'before', 'earlier'], kind: 'status' });
  }
  const rows = [];
  for (const item of qs) {
    const t0 = Date.now();
    const r = await ask(item.q, PROJECTS);
    const ms = Date.now() - t0;
    const text = String(r.answer || '').toLowerCase();
    const correct = item.truth.some((t) => new RegExp(`(^|[^0-9a-z])${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9a-z]|$)`).test(text));
    rows.push({ ...item, answer: r.answer, source: r.source, model: /Answered by/.test(r.source || ''), correct, ms });
    process.stdout.write(`${correct ? '✓' : '✗'} ${item.kind} (${ms} ms)\n`);
  }
  const model = rows.filter((r) => r.model);
  const byKind = {};
  for (const r of model) { const k = (byKind[r.kind] ||= { n: 0, correct: 0 }); k.n += 1; if (r.correct) k.correct += 1; }
  const out = { measuredAt: new Date().toISOString(), questions: rows.length, answeredByModel: model.length, correct: model.filter((r) => r.correct).length, accuracy: model.length ? model.filter((r) => r.correct).length / model.length : null, medianMs: model.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(model.length / 2)], byKind, rows };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, process.argv.find((a) => a.startsWith('--out=')) ? process.argv.find((a) => a.startsWith('--out=')).slice(6) : 'ask-eval.json'), JSON.stringify(out, null, 2));
  console.log(`accuracy ${out.correct}/${out.answeredByModel}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
