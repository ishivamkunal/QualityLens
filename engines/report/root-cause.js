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
  if (Math.abs(dy) >= 1 || Math.abs(dx) >= 1) parts.push(`moved ${[Math.abs(dy) >= 1 ? `${Math.abs(dy)} px ${dy > 0 ? 'down' : 'up'}` : '', Math.abs(dx) >= 1 ? `${Math.abs(dx)} px ${dx > 0 ? 'right' : 'left'}` : ''].filter(Boolean).join(', ')}`);
  if (Math.abs(now.w - ref.w) >= 1 || Math.abs(now.h - ref.h) >= 1) parts.push(`size ${ref.w}×${ref.h} → ${now.w}×${now.h}`);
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
    if (Math.abs(dy) < 1) continue;
    const after = pairs.slice(i);
    const same = after.filter((p) => Math.abs(p.dy - dy) <= 1).length;
    if (after.length >= 5 && same / after.length >= 0.7) {
      // One element and its contents moving (relative positioning, a
      // transform) is that element moving, not the page reflowing below it.
      const moved = after.filter((p) => Math.abs(p.dy - dy) <= 1);
      const outer = moved.reduce((a, b) => (area(b.n) > area(a.n) ? b : a));
      const inside = (e) => e.x >= outer.n.x - 1 && e.y >= outer.n.y - 1 && e.x + e.w <= outer.n.x + outer.n.w + 1 && e.y + e.h <= outer.n.y + outer.n.h + 1;
      if (moved.every((p) => inside(p.n))) return null;
      const above = pairs.slice(Math.max(0, i - 8), i).reverse().find((p) => Math.abs(p.dy) < 1);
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
  const testSelectors = new Set(test.elements.map((e) => e.s));
  const refSelectors = new Set(reference ? reference.elements.map((e) => e.s) : []);
  // Elements present before and not now (hidden or removed), and elements
  // that are new: found by selector, not by where a changed region falls.
  const gone = reference ? reference.elements.filter((e) => !testSelectors.has(e.s)) : [];
  const fresh = reference ? test.elements.filter((e) => !refSelectors.has(e.s)) : [];
  const mostOf = (el, region) => overlap(el, region) >= 0.5 * (area(el) || 1);
  const reported = new Set();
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
    // A removed or hidden element under this region explains it best.
    const vanished = gone.filter((e) => mostOf(e, region) && !reported.has(`gone:${e.s}`)).sort((a, b) => area(a) - area(b))[0];
    if (vanished) {
      reported.add(`gone:${vanished.s}`);
      causes.push({ region: i, kind: 'removed', selector: vanished.s, summary: `removed${vanished.text ? ` (“${short(vanished.text)}”)` : vanished.t === 'img' ? ' (image)' : ''}` });
      return;
    }
    const added = fresh.filter((e) => mostOf(e, region) && !reported.has(`new:${e.s}`)).sort((a, b) => area(a) - area(b))[0];
    if (added) {
      reported.add(`new:${added.s}`);
      causes.push({ region: i, kind: 'appeared', selector: added.s, summary: `new element${added.text ? ` “${short(added.text)}”` : added.t === 'img' ? ' (image)' : ''}` });
      return;
    }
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
  // Name the shift after its cause: an element inserted above it, one that
  // was removed, or one that grew or shrank.
  if (shift) {
    const head = causes[0];
    const dir = `${Math.abs(shift.dy)} px ${shift.dy > 0 ? 'down' : 'up'}`;
    const top = shift.anchor ? shift.anchor.y : -Infinity;
    const between = (e) => e.y >= top - 2 && e.y < shift.first.y + 2;
    const inserted = fresh.filter((e) => between(e) && e.h > 0).sort((a, b) => area(b) - area(a))[0];
    const removed = gone.filter((e) => between(e) && e.h > 0).sort((a, b) => area(b) - area(a))[0];
    // An element that kept its position but changed height by about the shift.
    let resized = null;
    if (!inserted && !removed) {
      for (const r of reference.elements) {
        if (!(r.y < shift.y + 1 && r.y >= top - 2)) continue;
        const n = nearestSameSelector(test.elements, r);
        if (n && Math.abs(n.y - r.y) <= 1 && Math.abs((n.h - r.h) - shift.dy) <= 2 && n.h !== r.h) {
          if (!resized || area(n) < area(resized.n)) resized = { r, n };
        }
      }
    }
    if (inserted && shift.dy > 0) { head.selector = inserted.s; head.summary = `${short(inserted.s.split(' > ').pop(), 40)} inserted — everything below moved ${dir}`; }
    else if (removed && shift.dy < 0) { head.selector = removed.s; head.summary = `${short(removed.s.split(' > ').pop(), 40)} removed — everything below moved ${dir}`; }
    else if (resized) { head.selector = resized.n.s; head.summary = `${short(resized.n.s.split(' > ').pop(), 40)} size ${resized.r.w}×${resized.r.h} → ${resized.n.w}×${resized.n.h} — everything below moved ${dir}`; }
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
