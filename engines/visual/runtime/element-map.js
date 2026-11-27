'use strict';

/**
 * element-map.js — what is where on a captured page.
 *
 * Recorded just before each visual screenshot: for every visible, meaningful
 * element, a short selector, its box in page pixels, its own text and its
 * image source. Comparing the map of the baseline with the map of the new
 * capture turns a changed region into "`.price` text $29 → $35" (root cause),
 * lets identical changes on many pages be grouped, and lets a rectangle drawn
 * on a screenshot be turned into a selector to mask.
 *
 * Maps live next to the screenshots:
 *   test       <run>/element-maps/test/<label>__<viewport>.json
 *   reference  <dir of bitmaps_reference>/element-maps/reference/<label>__<viewport>.json
 */

const fs = require('fs');
const path = require('path');
const { PROJECT_ROOT, runtimeDir, runtimeBackstopPath } = require('../../../src/utils/project-paths');

const MAX_ELEMENTS = 4000;

const safe = (s) => String(s || '').replace(/[^a-z0-9_.-]+/gi, '_').slice(0, 120);
const mapKey = (label, viewport) => `${safe(label)}__${safe(viewport)}`;

/** Runs in the page. */
function collectInPage(max) {
  const sx = window.scrollX;
  const sy = window.scrollY;
  const dpr = window.devicePixelRatio || 1;
  const cssId = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\$&'));
  const stableClass = (c) => c && c.length < 40 && !/\d{3,}|^(css|sc|jsx|emotion)-|__[a-z0-9]{5,}$/i.test(c);
  const part = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id && !/\d{3,}/.test(el.id)) return `#${cssId(el.id)}`;
    const classes = [...el.classList].filter(stableClass).slice(0, 2);
    if (classes.length) s += classes.map((c) => `.${cssId(c)}`).join('');
    const parent = el.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.tagName === el.tagName);
      if (same.length > 1) s += `:nth-of-type(${same.indexOf(el) + 1})`;
    }
    return s;
  };
  const selector = (el) => {
    const parts = [];
    for (let n = el, depth = 0; n && n.nodeType === 1 && depth < 4; n = n.parentElement, depth++) {
      const p = part(n);
      parts.unshift(p);
      if (p.startsWith('#') || n === document.body) break;
    }
    return parts.join(' > ');
  };
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim().slice(0, 140);
  const meaningful = (el) => {
    const tag = el.tagName;
    if (['IMG', 'SVG', 'VIDEO', 'CANVAS', 'IFRAME', 'INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'PICTURE'].includes(tag)) return true;
    if (ownText(el)) return true;
    const bg = getComputedStyle(el).backgroundImage;
    return bg && bg !== 'none';
  };
  const out = [];
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
  for (let el = walker.currentNode; el && out.length < max; el = walker.nextNode()) {
    if (el.closest('svg') && el.tagName !== 'svg' && el.tagName !== 'SVG') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
    // Laid out but not painted (inside a closed <details>, content-visibility
    // hidden): it has a box but nobody can see it.
    if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    if (!meaningful(el)) continue;
    out.push({
      s: selector(el),
      t: el.tagName.toLowerCase(),
      x: Math.round((r.left + sx) * dpr),
      y: Math.round((r.top + sy) * dpr),
      w: Math.round(r.width * dpr),
      h: Math.round(r.height * dpr),
      text: ownText(el) || undefined,
      src: el.currentSrc || el.src || (st.backgroundImage !== 'none' ? st.backgroundImage.slice(0, 200) : undefined),
      c: st.color,
      b: st.backgroundColor,
    });
  }
  return { url: location.href, dpr, width: Math.round(document.documentElement.scrollWidth * dpr), height: Math.round(document.documentElement.scrollHeight * dpr), elements: out };
}

function mapDirs() {
  const dirs = { test: process.env.QL_ELEMENT_MAP_DIR ? path.resolve(process.env.QL_ELEMENT_MAP_DIR) : path.join(runtimeDir(), 'element-maps', 'test'), reference: null };
  try {
    const cfg = JSON.parse(fs.readFileSync(runtimeBackstopPath(), 'utf8'));
    const ref = cfg && cfg.paths && cfg.paths.bitmaps_reference;
    if (ref) dirs.reference = path.join(path.dirname(path.resolve(PROJECT_ROOT, ref)), 'element-maps', 'reference');
  } catch (_) { /* no runtime config: test maps only */ }
  return dirs;
}

/** Record the map for one capture. Never throws: a map is evidence, not a gate. */
async function recordElementMap(page, scenario, viewport, isReference) {
  try {
    const dirs = mapDirs();
    const dir = isReference ? dirs.reference : dirs.test;
    if (!dir) return null;
    const map = await page.evaluate(collectInPage, MAX_ELEMENTS);
    map.label = scenario.label;
    map.viewport = (viewport && viewport.label) || '';
    map.capturedAt = new Date().toISOString();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${mapKey(scenario.label, map.viewport)}.json`);
    fs.writeFileSync(file, JSON.stringify(map));
    return file;
  } catch (_) {
    return null;
  }
}

module.exports = { recordElementMap, collectInPage, mapKey, mapDirs, MAX_ELEMENTS };
