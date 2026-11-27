'use strict';

/**
 * root-cause.js — explain a visual change in terms of elements.
 *
 * Inputs are the element maps recorded at capture time (baseline and new) and
 * the changed regions from the comparison. For each region the element under
 * it is matched with the baseline element of the same selector and the
 * difference is named: text, image, position, size, colour, appeared,
 * removed. A layout shift that pushes everything below an element down is
 * reported once ("everything below `.banner` moved down 48 px") instead of as
 * dozens of unrelated changes.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { mapKey } = require('../visual/runtime/element-map');

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } };

function mapsFor(runDir, projectRoot, label, viewport) {
  const key = `${mapKey(label, viewport)}.json`;
  const test = readJson(path.join(runDir, 'element-maps', 'test', key));
  let reference = null;
  const cfg = readJson(path.join(runDir, 'runtime-backstop.json'));
  if (cfg && cfg.paths && cfg.paths.bitmaps_reference) {
    reference = readJson(path.join(path.dirname(path.resolve(projectRoot, cfg.paths.bitmaps_reference)), 'element-maps', 'reference', key));
  }
  return { test, reference };
}

const area = (r) => Math.max(0, r.w) * Math.max(0, r.h);
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const short = (s, n = 40) => { const t = String(s || ''); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const fileOf = (src) => { const m = /([^/?#'")]+)(?:[?#][^'")]*)?['")]*$/.exec(String(src || '')); return m ? short(m[1], 32) : 'image'; };

/** The element that best explains a region: most of the region, least extra. */
function bestElement(elements, region) {
  let best = null;
  let bestScore = 0;
  const ra = area(region) || 1;
  for (const el of elements || []) {
    const o = overlap(el, region);
    if (!o) continue;
    const ea = area(el) || 1;
    const score = 0.55 * (o / ra) + 0.45 * (o / ea) + (el.text || el.src ? 0.05 : 0);
    if (score > bestScore || (score === bestScore && best && ea < area(best))) { best = el; bestScore = score; }
  }
  return bestScore >= 0.12 ? best : null;
}

function nearestSameSelector(elements, el) {
  let hit = null;
  let d = Infinity;
  for (const e of elements || []) {
    if (e.s !== el.s) continue;
    const dist = Math.abs(e.x - el.x) + Math.abs(e.y - el.y);
    if (dist < d) { d = dist; hit = e; }
  }
  return hit;
}

function describe(ref, now) {
  const parts = [];
  if ((ref.text || '') !== (now.text || '')) parts.push(ref.text && now.text ? `text “${short(ref.text)}” → “${short(now.text)}”` : now.text ? `text “${short(now.text)}” appeared` : `text “${short(ref.text)}” removed`);
  if ((ref.src || '') !== (now.src || '')) parts.push(`image ${fileOf(ref.src)} → ${fileOf(now.src)}`);
  const dx = now.x - ref.x;
  const dy = now.y - ref.y;
  if (Math.abs(dy) >= 2 || Math.abs(dx) >= 2) parts.push(`moved ${[Math.abs(dy) >= 2 ? `${Math.abs(dy)} px ${dy > 0 ? 'down' : 'up'}` : '', Math.abs(dx) >= 2 ? `${Math.abs(dx)} px ${dx > 0 ? 'right' : 'left'}` : ''].filter(Boolean).join(', ')}`);
  if (Math.abs(now.w - ref.w) >= 2 || Math.abs(now.h - ref.h) >= 2) parts.push(`size ${ref.w}×${ref.h} → ${now.w}×${now.h}`);
  if (ref.c && now.c && ref.c !== now.c) parts.push(`colour ${ref.c} → ${now.c}`);
  if (ref.b && now.b && ref.b !== now.b) parts.push(`background ${ref.b} → ${now.b}`);
  return parts.length ? parts.join('; ') : 'looks different (style or rendering)';
}

/** "Everything below X moved by N px": the first element whose move most later elements share. */
function layoutShift(reference, test) {
  const pairs = [];
  const used = new Set();
  for (const r of reference.elements) {
    const n = nearestSameSelector(test.elements, r);
    if (!n || used.has(n)) continue;
    used.add(n);
    pairs.push({ r, n, dy: n.y - r.y });
  }
  if (pairs.length < 6) return null;
  pairs.sort((a, b) => a.r.y - b.r.y);
  for (let i = 0; i < pairs.length; i++) {
    const dy = pairs[i].dy;
    if (Math.abs(dy) < 2) continue;
    const after = pairs.slice(i);
    const same = after.filter((p) => Math.abs(p.dy - dy) <= 1).length;
    if (after.length >= 5 && same / after.length >= 0.7) {
      const above = pairs.slice(Math.max(0, i - 8), i).reverse().find((p) => Math.abs(p.dy) < 2);
      return { dy, y: pairs[i].r.y, anchor: above ? above.n : null, first: pairs[i].n, moved: same };
    }
  }
  return null;
}

/**
 * @returns {{causes: Array<{region:number, selector:string, summary:string, kind:string}>, signature: string|null}}
 */
function explain(regions, reference, test) {
  if (!test || !Array.isArray(test.elements) || !(regions || []).length) return { causes: [], signature: null };
  const causes = [];
  const shift = reference ? layoutShift(reference, test) : null;
  if (shift) {
    causes.push({
      region: -1,
      kind: 'shift',
      selector: shift.anchor ? shift.anchor.s : shift.first.s,
      summary: `everything below ${shift.anchor ? 'it' : 'this'} moved ${Math.abs(shift.dy)} px ${shift.dy > 0 ? 'down' : 'up'} (${shift.moved} elements)`,
    });
  }
  regions.slice(0, 30).forEach((reg, i) => {
    const region = { x: reg.x, y: reg.y, w: reg.width, h: reg.height };
    const now = bestElement(test.elements, region);
    const before = reference ? bestElement(reference.elements, region) : null;
    if (now) {
      const ref = reference ? nearestSameSelector(reference.elements, now) : null;
      if (ref) {
        const summary = describe(ref, now);
        // A pure move explained by the page-wide shift is not news.
        if (shift && /^moved [^;]+$/.test(summary) && Math.abs((now.y - ref.y) - shift.dy) <= 1) {
          causes.push({ region: i, kind: 'shifted', selector: now.s, summary: 'moved with the layout shift' });
          return;
        }
        causes.push({ region: i, kind: 'changed', selector: now.s, summary });
      } else {
        // "Replaced" only when the old element is really gone, not merely pushed down.
        const gone = before && !nearestSameSelector(test.elements, before);
        causes.push({ region: i, kind: 'appeared', selector: now.s, summary: gone ? `replaced ${short(before.s, 50)}${now.text ? ` — now “${short(now.text)}”` : ''}` : `new element${now.text ? ` “${short(now.text)}”` : ''}` });
      }
    } else if (shift && reg.y >= shift.y) {
      causes.push({ region: i, kind: 'shifted', selector: '', summary: 'moved with the layout shift' });
    } else if (before) {
      causes.push({ region: i, kind: 'removed', selector: before.s, summary: `removed${before.text ? ` (“${short(before.text)}”)` : ''}` });
    }
  });
  // Name the shift after what was inserted above it, when something was.
  if (shift) {
    // Inserted: a new element between the last unmoved element and the first moved one.
    const between = (e) => e.y + e.h <= shift.first.y + 2 && (!shift.anchor || e.y >= shift.anchor.y);
    const inserted = causes.filter((c) => c.kind === 'appeared')
      .map((c) => ({ c, e: test.elements.find((e) => e.s === c.selector && between(e)) }))
      .filter((x) => x.e).sort((a, b) => b.e.y - a.e.y).map((x) => x.c)[0];
    const head = causes[0];
    if (inserted) head.summary = `${short(inserted.selector.split(' > ').pop(), 40)} inserted — everything below moved ${Math.abs(shift.dy)} px ${shift.dy > 0 ? 'down' : 'up'}`;
    if (inserted) head.selector = inserted.selector;
  }
  for (const c of causes) c.sig = crypto.createHash('sha1').update(`${c.kind}|${c.selector}|${c.summary}`).digest('hex').slice(0, 12);
  // The same change on several pages has the same first cause.
  const lead = causes.find((c) => c.kind !== 'shift') || causes[0];
  const signature = lead ? lead.sig : null;
  return { causes, signature };
}

/** The element whose box best matches a rectangle drawn on a screenshot. */
function elementAt(map, rect) {
  if (!map || !Array.isArray(map.elements)) return null;
  const r = { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
  let best = null;
  let bestScore = 0;
  for (const el of map.elements) {
    const o = overlap(el, r);
    if (!o) continue;
    const score = Math.min(o / (area(r) || 1), o / (area(el) || 1));
    if (score > bestScore) { best = el; bestScore = score; }
  }
  return bestScore >= 0.25 ? best : null;
}

module.exports = { explain, mapsFor, elementAt, bestElement, layoutShift, describe };
