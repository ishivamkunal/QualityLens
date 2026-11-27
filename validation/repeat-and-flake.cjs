'use strict';

/**
 * repeat-and-flake.cjs — false alarms and flake detection.
 *
 * False alarms: each page captured 1 + N times with nothing changed; every
 * repeat compared with the first using the shipped strict profile (and the
 * tolerant one). Any "fail" is a false alarm, by construction.
 *
 * Flake detection: the product marks a page unstable when two captures of it
 * differ at all (flakeCheck in studio/server.js). Truth:
 *   unstable  the-internet pages that randomise on every load by design, and
 *             static pages with an injected ticking clock (#ql-clock);
 *   stable    static pages captured twice.
 * For the injected clock we also check that the product names the clock.
 *
 *   node validation/repeat-and-flake.cjs [--repeats=20]
 */

const fs = require('fs');
const path = require('path');
const { capture, diffMany, closeBrowser, STRICT, FLAKE } = require('./lib/capture.cjs');
const { VISUAL_SENSITIVITY } = require('../studio/config-generator');
const { bestElement } = require('../engines/report/root-cause');

const OUT = path.join(__dirname, 'out');
const SHOTS = path.join(OUT, 'shots', 'repeat');
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus.json'), 'utf8'));
const repeats = Number((process.argv.find((a) => a.startsWith('--repeats=')) || '').split('=')[1]) || 20;
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const ONLY = arg('only', '');
const OUT_FILE = arg('out', 'repeat-and-flake.json');
const SKIP_FLAKE = process.argv.includes('--no-flake');
const TOLERANT = { ...VISUAL_SENSITIVITY.tolerant, heatmap: false };

function injectClock() {
  const host = document.querySelector('main, #content, .container, body') || document.body;
  const s = document.createElement('p');
  s.id = 'ql-clock';
  s.style.cssText = 'font:20px Arial,sans-serif;margin:12px';
  s.textContent = `Updated ${new Date().toISOString()} · ${Math.random().toString(36).slice(2, 8)}`;
  host.prepend(s);
  return { ok: true };
}

async function main() {
  const out = { measuredAt: new Date().toISOString(), machine: `${require('os').cpus()[0].model}, ${require('os').cpus().length} threads`, repeats, pages: [], flake: [] };

  // ── False alarms ──────────────────────────────────────────────────────
  for (const [i, url] of corpus.repeat.entries()) {
    if (ONLY && !url.includes(ONLY)) continue;
    process.stdout.write(`\n[repeat ${i + 1}/${corpus.repeat.length}] ${url} `);
    const shots = [];
    for (let k = 0; k <= repeats; k++) {
      try { shots.push((await capture(url, path.join(SHOTS, `r${i}-${k}.png`))).file); process.stdout.write('.'); } catch (e) { process.stdout.write('x'); }
    }
    const pairs = shots.slice(1).map((t) => ({ reference: shots[0], test: t }));
    const strict = await diffMany(pairs, STRICT);
    const tolerant = await diffMany(pairs, TOLERANT);
    out.pages.push({
      url,
      captures: shots.length,
      strictFalseAlarms: strict.filter((r) => r.status !== 'pass').length,
      tolerantFalseAlarms: tolerant.filter((r) => r.status !== 'pass').length,
      changedPixels: strict.map((r) => (r.diff ? r.diff.changedPixels : null)),
      sizeChanged: strict.filter((r) => r.diff && !r.diff.isSameDimensions).length,
    });
  }

  // ── Flake detection ───────────────────────────────────────────────────
  const flakeCases = [];
  if (!SKIP_FLAKE) for (const url of corpus.flake.dynamicByDesign) flakeCases.push({ url, truth: 'unstable', how: 'randomised by design' });
  if (!SKIP_FLAKE) for (const url of corpus.flake.static) {
    flakeCases.push({ url, truth: 'stable', how: 'static page' });
    flakeCases.push({ url, truth: 'unstable', how: 'injected clock', clock: true });
  }
  const pairs = [];
  for (const [i, c] of flakeCases.entries()) {
    for (let k = 0; k < 5; k++) {
      process.stdout.write(`\n[flake ${i + 1}/${flakeCases.length} #${k + 1}] ${c.how} ${c.url}`);
      try {
        const opts = c.clock ? { mutate: injectClock } : {};
        const a = await capture(c.url, path.join(SHOTS, `f${i}-${k}-a.png`), opts);
        await new Promise((r) => setTimeout(r, 1100));
        const b = await capture(c.url, path.join(SHOTS, `f${i}-${k}-b.png`), opts);
        pairs.push({ c, a, b });
      } catch (e) { process.stdout.write(' x'); }
    }
  }
  await closeBrowser();
  const res = await diffMany(pairs.map((p) => ({ reference: p.a.file, test: p.b.file })), FLAKE);
  pairs.forEach((p, i) => {
    const d = (res[i] && res[i].diff) || {};
    const predicted = (d.changedPixels || 0) > 0 || d.isSameDimensions === false ? 'unstable' : 'stable';
    // Does the product name the moving element (as flakeCheck does)?
    const named = [...new Set((d.regions || []).slice(0, 8).map((r) => bestElement(p.b.map.elements, { x: r.x, y: r.y, w: r.width, h: r.height })).filter(Boolean).map((e) => e.s))];
    out.flake.push({ url: p.c.url, how: p.c.how, truth: p.c.truth, predicted, changedPixels: d.changedPixels, named, namesClock: p.c.clock ? named.some((s) => s.includes('ql-clock')) : null });
  });

  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, OUT_FILE), JSON.stringify(out, null, 2));
  console.log(`\nwrote repeat-and-flake.json`);
}

main().catch((e) => { console.error(e); process.exit(1); });
