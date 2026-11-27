'use strict';

// Fix suggestions (contrast maths, rule guidance) and the Ask helpers that
// turn a local model's answer into safe, linked text.

const test = require('node:test');
const assert = require('node:assert/strict');
const { contrastFix, ratio, parseColor, fixFor } = require('../engines/report/fixes');
const { linkify, plain, keywordAnswer } = require('../engines/report/ask');

test('contrast: the suggested colours really pass, and passing pairs get nothing', () => {
  assert.equal(Math.round(ratio(parseColor('#000'), parseColor('#fff'))), 21);
  const fix = contrastFix({ fg: '#ffffff', bg: '#f9a23c', expected: 4.5 });
  assert.ok(fix.swatches.length >= 2);
  for (const s of fix.swatches.slice(1)) assert.ok(ratio(parseColor(s.fg), parseColor(s.bg)) >= 4.5, s.label);
  assert.equal(contrastFix({ fg: '#000000', bg: '#ffffff', expected: 4.5 }), null);
  // A background flip from white to black is never suggested.
  const grey = contrastFix({ fg: '#777777', bg: '#ffffff', expected: 4.5 });
  assert.equal(grey.swatches.some((s) => s.label.startsWith('Background')), false);
  assert.match(fixFor('image-alt').summary, /alt/);
  assert.equal(fixFor('some-unknown-rule'), null);
});

test('ask: citations become links, JSON answers become prose, keywords fall back', () => {
  const index = new Map([['0123456789abcdef', { slug: 'shop', runId: '20260101-000000', title: 'Broken link' }]]);
  const r = linkify('Worst: [issue:0123456789abcdef] in [run:shop/20260101-000000]. <think>hidden</think>', index);
  assert.equal(r.answer, 'Worst: “Broken link” in run 20260101-000000.');
  assert.deepEqual(r.links.map((l) => l.href), ['#/findings/shop/20260101-000000?issue=0123456789abcdef', '#/findings/shop/20260101-000000']);
  assert.equal(linkify('[issue:ffffffffffffffff]', index).answer, '', 'unknown ids are dropped, not invented');
  assert.equal(plain('```json\n["a","b"]\n```'), '- a\n- b');
  const k = keywordAnswer('critical broken links', { sites: [{ site: 'Shop', slug: 'shop', latestRun: 'r', issues: [{ id: 'x', title: 'Broken link', check: 'links', severity: 'critical', status: 'new', pages: 3 }] }] });
  assert.match(k.answer, /Broken link/);
});
