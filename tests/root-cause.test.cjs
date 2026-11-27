'use strict';

// Visual root cause: changed regions explained by the element maps recorded
// at capture time; masks drawn on a screenshot resolve to a selector.

const test = require('node:test');
const assert = require('node:assert/strict');
const { explain, elementAt } = require('../engines/report/root-cause');

const el = (s, x, y, w, h, extra = {}) => ({ s, t: 'div', x, y, w, h, ...extra });

test('text, image, removal and insertion are named', () => {
  const reference = { elements: [el('p.price', 100, 300, 80, 30, { text: '$29' }), el('img.hero', 0, 60, 800, 200, { src: 'https://x.test/a.jpg' }), el('span.badge', 600, 10, 60, 20, { text: 'Sale' })] };
  const test_ = { elements: [el('p.price', 100, 300, 80, 30, { text: '$35' }), el('img.hero', 0, 60, 800, 200, { src: 'https://x.test/b.jpg?v=2' })] };
  const regions = [{ x: 105, y: 302, width: 60, height: 24 }, { x: 0, y: 60, width: 800, height: 200 }, { x: 600, y: 10, width: 60, height: 20 }];
  const { causes, signature } = explain(regions, reference, test_);
  assert.match(causes[0].summary, /text “\$29” → “\$35”/);
  assert.match(causes[1].summary, /image a\.jpg → b\.jpg/);
  assert.equal(causes[2].kind, 'removed');
  assert.match(signature, /^[0-9a-f]{12}$/);
});

test('an inserted banner is reported once as a layout shift, not as many moves', () => {
  const below = (dy) => Array.from({ length: 8 }, (_, i) => el(`main > p:nth-of-type(${i + 1})`, 32, 200 + i * 40 + dy, 400, 24, { text: `line ${i}` }));
  const reference = { elements: [el('header', 0, 0, 800, 60), ...below(0)] };
  const test_ = { elements: [el('header', 0, 0, 800, 60), el('div.banner', 0, 60, 800, 67, { text: 'Free shipping' }), ...below(67)] };
  const regions = [{ x: 0, y: 60, width: 800, height: 67 }, { x: 32, y: 267, width: 400, height: 24 }];
  const { causes } = explain(regions, reference, test_);
  assert.equal(causes[0].kind, 'shift');
  assert.match(causes[0].summary, /div\.banner inserted — everything below moved 67 px down/);
  assert.equal(causes.find((c) => c.region === 1).kind, 'shifted');
});

test('a drawn rectangle resolves to the element under it', () => {
  const map = { elements: [el('body', 0, 0, 1280, 3000), el('#clock', 120, 246, 223, 21, { text: '12:00' })] };
  assert.equal(elementAt(map, { x: 116, y: 243, width: 231, height: 27 }).s, '#clock');
  assert.equal(elementAt(map, { x: 900, y: 2900, width: 10, height: 10 }), null);
});

test('masks saved for a site hide their element in the next capture', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { generateRuntimeConfigs } = require('../studio/config-generator');
  const { PROJECT_ROOT, PROJECTS_DIR } = require('../src/utils/project-paths');
  const dir = path.join(PROJECTS_DIR, 'mask_probe');
  fs.mkdirSync(dir, { recursive: true });
  try {
    const probe = generateRuntimeConfigs({ siteName: 'mask probe', _runId: '20990101-000009', urlsRaw: 'https://example.com/', checkVisual: true, viewportLabels: ['desktop'] }, PROJECT_ROOT);
    const label = JSON.parse(fs.readFileSync(probe.backstopConfigPath, 'utf8')).scenarios[0].label;
    fs.writeFileSync(path.join(dir, 'masks.json'), JSON.stringify([{ label, selector: '#clock' }, { label: 'other-page', selector: '#ad' }]));
    const g = generateRuntimeConfigs({ siteName: 'mask probe', _runId: '20990101-000010', urlsRaw: 'https://example.com/', checkVisual: true, viewportLabels: ['desktop'] }, PROJECT_ROOT);
    const scenario = JSON.parse(fs.readFileSync(g.backstopConfigPath, 'utf8')).scenarios[0];
    assert.ok(scenario.hideSelectors.includes('#clock'));
    assert.ok(!scenario.hideSelectors.includes('#ad'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
