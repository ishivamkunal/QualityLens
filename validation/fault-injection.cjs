'use strict';

/**
 * fault-injection.cjs — known-answer tests on real pages.
 *
 * For each real page: a clean baseline, a second clean capture, then one
 * capture per scripted DOM/CSS mutation. The mutation script returns what it
 * changed (element, box, kind), which is the ground truth. Measured:
 *   visual pass/fail      did the strict comparison fail exactly when a
 *                         visible change was made?
 *   root-cause location   does a reported cause point at the mutated element?
 *   root-cause wording    does it describe the right kind of change?
 *   grouping              same sitewide mutation on several pages → one group;
 *                         unique mutations → separate groups.
 *
 *   node validation/fault-injection.cjs [--pages N]
 * Output: validation/out/fault-injection.json
 */

const fs = require('fs');
const path = require('path');
const { capture, diffMany, closeBrowser, STRICT } = require('./lib/capture.cjs');
const { explain } = require('../engines/report/root-cause');
const { groupVisualChanges } = require('../engines/report/insights');
const { rng } = require('./lib/metrics.cjs');

const OUT = path.join(__dirname, 'out');
const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=')[1] : d; };
const SHOTS = path.join(OUT, 'shots', arg('shots', 'fi'));
const OUT_FILE = arg('out', 'fault-injection.json');
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus.json'), 'utf8'));

const MUTATIONS = ['text', 'colour', 'hide', 'remove', 'insert', 'shift1', 'image', 'font', 'attr', 'none'];
const VISIBLE = new Set(['text', 'colour', 'hide', 'remove', 'insert', 'shift1', 'image', 'font']);
// What a correct description must say, per mutation. Strict: the vague
// "looks different" never counts as a correct description.
const WORDING = {
  text: /text “/,
  colour: /colour /,
  hide: /removed/,
  remove: /removed|everything below .*moved/,
  insert: /inserted|new element/,
  shift1: /moved 1 px/,
  image: /image /,
  font: /size /,
};

/** Runs in the page: apply one mutation and report what changed. */
function mutateInPage(a) {
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
  if (a.kind === 'none') return { ok: true };
  let el = null;
  try { el = document.querySelector(a.selector); } catch (_) { return { ok: false, reason: 'bad selector' }; }
  if (!el) return { ok: false, reason: 'target not found' };
  const before = box(el);
  const cs = getComputedStyle(el);
  switch (a.kind) {
    case 'text': {
      const node = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
      if (!node) return { ok: false, reason: 'no own text' };
      const old = node.textContent;
      node.textContent = old.replace(/[A-Za-z0-9$£€]+/, (w) => (w.length > 1 ? w.split('').reverse().join('') === w ? `${w}X` : w.split('').reverse().join('') : `${w}Q`));
      if (node.textContent === old) node.textContent = `${old} changed`;
      return { ok: true, box: before, detail: { from: old.trim().slice(0, 60), to: node.textContent.trim().slice(0, 60) } };
    }
    case 'colour': el.style.setProperty('color', cs.color === 'rgb(214, 0, 112)' ? 'rgb(0, 120, 60)' : 'rgb(214, 0, 112)', 'important'); break;
    case 'hide': el.style.setProperty('visibility', 'hidden', 'important'); break;
    case 'remove': el.style.setProperty('display', 'none', 'important'); break;
    case 'insert': {
      const d = document.createElement('div');
      d.className = 'ql-injected-notice';
      d.textContent = 'Injected notice for validation';
      d.style.cssText = 'display:block;padding:18px;margin:0;background:#b00020;color:#fff;font:16px/1.2 Arial,sans-serif';
      el.parentElement.insertBefore(d, el);
      return { ok: true, box: box(d), detail: { insertedBefore: a.selector } };
    }
    case 'shift1': el.style.setProperty('position', 'relative', 'important'); el.style.setProperty('top', '1px', 'important'); break;
    case 'image': {
      const other = [...document.images].find((i) => i !== el && i.currentSrc && i.currentSrc !== el.currentSrc && i.naturalWidth > 0);
      if (!other) return { ok: false, reason: 'no second image' };
      el.removeAttribute('srcset');
      el.src = other.currentSrc;
      return new Promise((resolve) => { const done = () => resolve({ ok: true, box: before, detail: { src: other.currentSrc } }); if (el.complete) setTimeout(done, 300); else { el.onload = done; el.onerror = done; setTimeout(done, 4000); } });
    }
    case 'font': el.style.setProperty('font-size', `${parseFloat(cs.fontSize) + 3}px`, 'important'); break;
    case 'attr': el.setAttribute('data-validation', 'changed'); el.setAttribute('aria-describedby', 'none'); break;
    default: return { ok: false, reason: 'unknown kind' };
  }
  return { ok: true, box: before };
}

/** Pick a target element for a mutation from the baseline element map. */
function pickTarget(map, kind, rand) {
  // Only elements a person can see: on the page, not parked off-screen.
  const els = (map.elements || []).filter((e) => e.w >= 12 && e.h >= 10 && e.x >= 0 && e.y >= 0 && e.x + e.w <= (map.width || 1440) && e.y < 6000 && e.s && !/^body$|^html$/.test(e.s));
  const pool = {
    text: els.filter((e) => e.text && e.text.length >= 3 && e.text.length < 140 && e.t !== 'input'),
    colour: els.filter((e) => e.text && e.text.length >= 3),
    hide: els.filter((e) => (e.text && e.text.length >= 3) || e.t === 'img'),
    remove: els.filter((e) => e.text && e.text.length >= 3 && e.h < 400),
    insert: els.filter((e) => e.text && e.text.length >= 3 && e.y > 60),
    shift1: els.filter((e) => e.text && e.text.length >= 3),
    image: els.filter((e) => e.t === 'img' && e.w >= 30 && e.h >= 30),
    font: els.filter((e) => e.text && e.text.length >= 3),
    attr: els.filter((e) => e.text),
    none: [{}],
  }[kind];
  if (!pool || !pool.length) return null;
  return pool[Math.floor(rand() * pool.length)];
}

const area = (b) => Math.max(0, b.w) * Math.max(0, b.h);
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
function located(cause, truthBox, maps) {
  if (!cause || !truthBox) return false;
  const el = (maps.test.elements || []).find((e) => e.s === cause.selector) || (maps.reference.elements || []).find((e) => e.s === cause.selector);
  if (!el) return false;
  const o = overlap(el, truthBox);
  // Same element, a close ancestor, or a close descendant of the mutated one.
  return o > 0 && (o / Math.max(1, Math.min(area(el), area(truthBox))) >= 0.5) && Math.max(area(el), area(truthBox)) / Math.max(1, Math.min(area(el), area(truthBox))) <= 25;
}

async function main() {
  const limit = Number((process.argv.find((a) => a.startsWith('--pages=')) || '').split('=')[1]) || Infinity;
  const pages = corpus.injection.slice(0, limit);
  const rand = rng(20261127);
  const cases = [];
  const baselines = {};
  for (const [pi, url] of pages.entries()) {
    const tag = `p${pi}`;
    process.stdout.write(`\n[${pi + 1}/${pages.length}] ${url}\n`);
    let base;
    try {
      base = await capture(url, path.join(SHOTS, `${tag}-base.png`));
    } catch (e) { console.log(`  skipped: ${e.message.split('\n')[0]}`); continue; }
    baselines[url] = base.map;
    const clean = await capture(url, path.join(SHOTS, `${tag}-clean.png`));
    cases.push({ url, tag, kind: 'none', control: 'second-clean-capture', test: clean, base });
    for (const kind of MUTATIONS.filter((k) => k !== 'none')) {
      const target = pickTarget(base.map, kind, rand);
      if (!target) { cases.push({ url, tag, kind, skipped: 'no suitable element' }); continue; }
      try {
        const shot = await capture(url, path.join(SHOTS, `${tag}-${kind}.png`), { mutate: mutateInPage, mutateArg: { kind, selector: target.s } });
        if (!shot.mutation || !shot.mutation.ok) { cases.push({ url, tag, kind, skipped: (shot.mutation && shot.mutation.reason) || 'mutation failed' }); continue; }
        cases.push({ url, tag, kind, selector: target.s, truthBox: shot.mutation.box || { x: target.x, y: target.y, w: target.w, h: target.h }, detail: shot.mutation.detail, test: shot, base });
        process.stdout.write(`  ${kind} ✓ `);
      } catch (e) { cases.push({ url, tag, kind, skipped: e.message.split('\n')[0] }); }
    }
  }

  // Grouping: the same sitewide mutation on every page of a site, and unique
  // mutations elsewhere. Truth label = which mutation produced the change.
  const groupCases = [];
  for (const site of corpus.grouping) {
    const maps = await Promise.all(site.pages.map(async (u, i) => ({ u, m: baselines[u] || (await capture(u, path.join(SHOTS, `g-${site.name}-${i}-base.png`))).map })));
    // A shared element: same selector and same text on every page.
    const onPage = (e, m) => e.w >= 12 && e.h >= 10 && e.x >= 0 && e.y >= 0 && e.x + e.w <= (m.width || 1440);
    const common = maps[0].m.elements.filter((e) => e.text && e.text.length > 2 && onPage(e, maps[0].m) && maps.every(({ m }) => m.elements.some((x) => x.s === e.s && x.text === e.text && onPage(x, m))));
    const shared = common.find((e) => e.y < 400) || common[0];
    if (!shared) { console.log(`\n  grouping: no shared element on ${site.name}`); continue; }
    for (const [i, { u }] of maps.entries()) {
      const base = await capture(u, path.join(SHOTS, `g-${site.name}-${i}-b.png`));
      const t = await capture(u, path.join(SHOTS, `g-${site.name}-${i}-shared.png`), { mutate: mutateInPage, mutateArg: { kind: 'text', selector: shared.s } });
      groupCases.push({ site: site.name, url: u, truth: `${site.name}:shared`, target: shared.s, base, test: t });
      // A unique change on the same page, as a separate screenshot set.
      const target = pickTarget(base.map, 'colour', rand);
      if (target) {
        const t2 = await capture(u, path.join(SHOTS, `g-${site.name}-${i}-unique.png`), { mutate: mutateInPage, mutateArg: { kind: 'colour', selector: target.s } });
        groupCases.push({ site: site.name, url: u, truth: `${site.name}:unique:${i}`, target: target.s, base, test: t2 });
      }
    }
    process.stdout.write(`\n  grouping ${site.name}: shared “${shared.text.slice(0, 30)}” (${shared.s})`);
  }
  await closeBrowser();

  // Compare everything with the shipped strict rules, in one native batch.
  const all = [...cases.filter((c) => !c.skipped), ...groupCases];
  const results = await diffMany(all.map((c) => ({ reference: c.base.file, test: c.test.file })), STRICT);
  all.forEach((c, i) => {
    const r = results[i] || {};
    const d = r.diff || {};
    c.status = r.status;
    c.changedPixels = d.changedPixels;
    c.regions = d.regions || [];
    const { causes, signature } = explain(c.regions, c.base.map, c.test.map);
    c.causes = causes;
    c.signature = signature;
  });
  for (const c of cases.filter((x) => !x.skipped)) {
    c.expectedChange = VISIBLE.has(c.kind);
    c.predictedChange = c.status === 'fail';
    const real = c.causes.filter((x) => x.kind !== 'shifted');
    const maps = { test: c.test.map, reference: c.base.map };
    c.locatedCause = c.expectedChange ? real.find((x) => located(x, c.truthBox, maps)) || null : null;
    c.wordingOk = !!(c.locatedCause && WORDING[c.kind] && WORDING[c.kind].test(c.locatedCause.summary));
    // Any cause whose wording matches, even if located on a neighbour.
    c.anyWording = !!(c.expectedChange && real.some((x) => WORDING[c.kind] && WORDING[c.kind].test(x.summary)));
  }
  const vf = groupCases.map((c) => ({ engine: 'visual', truth: c.truth, url: c.url, causes: c.causes.map((x) => ({ ...x })) }));
  groupVisualChanges(vf);

  const slim = (c) => ({ url: c.url, kind: c.kind, control: c.control, selector: c.selector, detail: c.detail, skipped: c.skipped, status: c.status, changedPixels: c.changedPixels, regions: (c.regions || []).length, expectedChange: c.expectedChange, predictedChange: c.predictedChange, located: c.locatedCause ? { selector: c.locatedCause.selector, summary: c.locatedCause.summary } : null, wordingOk: c.wordingOk, anyWording: c.anyWording, causes: (c.causes || []).slice(0, 6).map((x) => ({ kind: x.kind, selector: x.selector, summary: x.summary })), captureMs: c.test ? c.test.ms : null });
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, OUT_FILE), JSON.stringify({
    measuredAt: new Date().toISOString(),
    options: STRICT,
    cases: cases.map(slim),
    grouping: vf.map((f, i) => ({ url: f.url, truth: f.truth, target: groupCases[i].target, group: f.changeGroup || null, groupCause: f.groupCause || null, status: groupCases[i].status, changedPixels: groupCases[i].changedPixels })),
  }, null, 2));
  console.log(`\nwrote ${path.join(OUT, 'fault-injection.json')}: ${cases.length} cases, ${groupCases.length} grouping captures`);
}

main().catch((e) => { console.error(e); process.exit(1); });
