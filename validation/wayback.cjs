'use strict';

/**
 * wayback.cjs — real deploys, answered by the archive itself.
 *
 * Consecutive distinct Wayback Machine snapshots of the same page are real
 * deploys. Ground truth is mechanical: the visible text of each archived
 * version, extracted by the browser. Measured:
 *   visual recall   pairs whose visible text changed must fail the comparison;
 *   text claims     every "text “a” → “b”" the product reports must match
 *                   the archived documents (a in the old, b in the new);
 *   text coverage   share of changed lines the root cause mentions.
 * Archived pages are served by web.archive.org with the toolbar removed (if_).
 *
 *   node validation/wayback.cjs
 */

const fs = require('fs');
const path = require('path');
const { capture, diffMany, closeBrowser, STRICT } = require('./lib/capture.cjs');
const { explain } = require('../engines/report/root-cause');

const OUT = path.join(__dirname, 'out');
const SHOTS = path.join(OUT, 'shots', 'wayback');
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus.json'), 'utf8'));

const visibleText = () => document.body.innerText;
const lines = (t) => String(t || '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length > 2);
const norm = (t) => String(t || '').replace(/\s+/g, ' ').replace(/…$/, '').trim();

async function main() {
  const shots = [];
  for (const site of corpus.wayback) {
    for (const ts of site.snapshots) {
      const url = ts === 'live' ? `https://${site.url}` : `https://web.archive.org/web/${ts}if_/https://${site.url}`;
      process.stdout.write(`\n${site.url} @ ${ts} `);
      try {
        const c = await capture(url, path.join(SHOTS, `${site.url.replace(/[^a-z0-9]+/gi, '_')}-${ts}.png`), { extract: visibleText });
        shots.push({ site: site.url, ts, ...c });
        process.stdout.write('✓');
      } catch (e) { process.stdout.write(`x ${e.message.split('\n')[0].slice(0, 80)}`); }
    }
  }
  await closeBrowser();
  const pairs = [];
  for (let i = 1; i < shots.length; i++) if (shots[i].site === shots[i - 1].site) pairs.push([shots[i - 1], shots[i]]);
  const results = await diffMany(pairs.map(([a, b]) => ({ reference: a.file, test: b.file })), STRICT);
  const rows = pairs.map(([a, b], i) => {
    const d = (results[i] && results[i].diff) || {};
    const before = lines(a.extracted);
    const after = lines(b.extracted);
    const beforeSet = new Set(before);
    const afterSet = new Set(after);
    const added = after.filter((l) => !beforeSet.has(l));
    const removed = before.filter((l) => !afterSet.has(l));
    const { causes } = explain(d.regions || [], a.map, b.map);
    const textClaims = causes.filter((c) => /^text “/.test(c.summary)).map((c) => {
      const m = /^text “(.*)” → “(.*)”/.exec(c.summary);
      if (!m) return { claim: c.summary, verified: false };
      const oldT = norm(a.extracted);
      const newT = norm(b.extracted);
      const from = norm(m[1]);
      const to = norm(m[2]);
      return { selector: c.selector, claim: c.summary, verified: oldT.includes(from) && newT.includes(to) };
    });
    const mentioned = added.filter((l) => causes.some((c) => c.summary.includes(norm(l).slice(0, 25))));
    return {
      site: a.site,
      from: a.ts,
      to: b.ts,
      textChanged: added.length + removed.length > 0,
      addedLines: added.slice(0, 20),
      removedLines: removed.slice(0, 20),
      status: results[i] && results[i].status,
      changedPixels: d.changedPixels,
      sizeChanged: d.isSameDimensions === false,
      regions: (d.regions || []).length,
      causes: causes.slice(0, 12).map((c) => ({ kind: c.kind, selector: c.selector, summary: c.summary })),
      textClaims,
      coverage: added.length ? mentioned.length / added.length : null,
    };
  });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'wayback.json'), JSON.stringify({ measuredAt: new Date().toISOString(), options: STRICT, pairs: rows }, null, 2));
  console.log(`\nwrote wayback.json: ${rows.length} pairs`);
}

main().catch((e) => { console.error(e); process.exit(1); });
