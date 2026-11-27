'use strict';

/**
 * fixes.js — concrete fix suggestions for accessibility findings.
 *
 * Colour contrast: from the colours axe measured, the nearest passing text
 * colour (same hue, lightness moved just far enough) and the nearest passing
 * background, each with its ratio, so a designer can pick one. Other common
 * rules get a one-line fix in plain words. Suggestions never change a
 * finding's severity or the score.
 */

function parseColor(str) {
  const s = String(str || '').trim().toLowerCase();
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return m[1].split('').map((c) => parseInt(c + c, 16));
  m = /^#([0-9a-f]{6})/.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}

const hex = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

function luminance([r, g, b]) {
  const ch = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function ratio(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

function toHsl([r, g, b]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h / 6, s, l];
}

function fromHsl([h, s, l]) {
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => { let x = t; if (x < 0) x += 1; if (x > 1) x -= 1; if (x < 1 / 6) return p + (q - p) * 6 * x; if (x < 1 / 2) return q; if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6; return p; };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}

/** Move `color`'s lightness the least distance that reaches `target` against `other`. */
function nearestPassing(color, other, target, maxStep = 1) {
  const [h, s, l] = toHsl(color);
  let best = null;
  for (const dir of [-1, 1]) {
    for (let step = 0.005; step <= maxStep; step += 0.005) {
      const nl = l + dir * step;
      if (nl < 0 || nl > 1) break;
      const c = fromHsl([h, s, nl]).map(Math.round);
      if (ratio(c, other) >= target) {
        if (!best || step < best.step) best = { step, color: c };
        break;
      }
    }
  }
  return best && best.color;
}

function contrastFix(c) {
  const fg = parseColor(c.fg);
  const bg = parseColor(c.bg);
  if (!fg || !bg) return null;
  const target = Number(c.expected) || 4.5;
  const now = ratio(fg, bg);
  if (now >= target) return null;
  const newFg = nearestPassing(fg, bg, target + 0.05);
  // A background change is only worth suggesting when it is a modest shift.
  const newBg = nearestPassing(bg, fg, target + 0.05, 0.3);
  const r = (a, b) => `${ratio(a, b).toFixed(2)}:1`;
  const swatches = [{ label: `Now ${now.toFixed(2)}:1`, fg: hex(fg), bg: hex(bg) }];
  if (newFg) swatches.push({ label: `Text ${hex(newFg)} · ${r(newFg, bg)}`, fg: hex(newFg), bg: hex(bg) });
  if (newBg) swatches.push({ label: `Background ${hex(newBg)} · ${r(fg, newBg)}`, fg: hex(fg), bg: hex(newBg) });
  return {
    summary: `Contrast is ${now.toFixed(2)}:1; WCAG needs ${target}:1 here.${newFg ? ` Change the text to ${hex(newFg)}` : ''}${newFg && newBg ? ' or' : ''}${newBg ? ` the background to ${hex(newBg)}` : ''} (same hue, nearest lightness that passes).`,
    swatches,
  };
}

const RULE_FIXES = {
  'image-alt': 'Add an alt attribute that says what the image shows; use alt="" for decorative images.',
  'link-name': 'Give the link text, or an aria-label, that says where it goes (icon-only links need one).',
  'button-name': 'Give the button visible text or an aria-label describing its action.',
  label: 'Connect a <label for="…"> to the field, or add aria-label / aria-labelledby.',
  'select-name': 'Connect a <label for="…"> to the select, or add aria-label.',
  'html-has-lang': 'Add the page language: <html lang="en"> (or the right code).',
  'document-title': 'Give the page a unique, descriptive <title>.',
  'landmark-one-main': 'Wrap the main content in a single <main> element.',
  region: 'Put all content inside landmarks: <header>, <nav>, <main>, <footer>.',
  'target-size': 'Make the control at least 24×24 CSS pixels, or space it 24 px from its neighbours.',
  'heading-order': 'Do not skip heading levels: an <h4> should follow an <h3>, not an <h2>.',
  'page-has-heading-one': 'Give the page one <h1> that names it.',
  'duplicate-id': 'Make every id unique on the page.',
  'aria-allowed-attr': 'Remove ARIA attributes the element’s role does not support.',
  'frame-title': 'Give the iframe a title attribute describing its content.',
  'meta-viewport': 'Remove user-scalable=no / maximum-scale from the viewport meta so people can zoom.',
};

function fixFor(ruleId, node) {
  if (ruleId === 'color-contrast' && node && node.contrast) return contrastFix(node.contrast);
  if (RULE_FIXES[ruleId]) return { summary: RULE_FIXES[ruleId] };
  return null;
}

module.exports = { fixFor, contrastFix, ratio, parseColor, nearestPassing };
