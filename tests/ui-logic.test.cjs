'use strict';

// The dashboard's DOM-free logic (studio/app/js/pure.js, advice.js) and the
// motion contract in app.css: every duration is a token, reduced motion
// removes movement, and the things people do many times a day never animate.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP = path.join(__dirname, '..', 'studio', 'app');
const load = (file) => import(pathToFileURL(path.join(APP, 'js', file)).href);
const CSS = fs.readFileSync(path.join(APP, 'app.css'), 'utf8').replace(/\/\*[^]*?\*\//g, '');

test('addresses are completed the way people type them', async () => {
  const { withScheme } = await load('pure.js');
  const cases = [
    ['example.com', 'https://example.com'],
    ['  example.com  ', 'https://example.com'],
    ['EXAMPLE.COM', 'https://EXAMPLE.COM'],
    ['www.example.co.uk/pricing?a=1#top', 'https://www.example.co.uk/pricing?a=1#top'],
    ['example.com:8443/x', 'https://example.com:8443/x'],
    ['example.com.', 'https://example.com.'],
    ['//cdn.example.com/a.js', 'https://cdn.example.com/a.js'],
    ['localhost', 'http://localhost'],
    ['localhost:3000', 'http://localhost:3000'],
    ['localhost:3000/admin', 'http://localhost:3000/admin'],
    ['127.0.0.1:8080/x', 'http://127.0.0.1:8080/x'],
    ['[::1]:5173', 'http://[::1]:5173'],
    ['192.168.0.10:8080/login', 'http://192.168.0.10:8080/login'],
    ['10.1.2.3', 'http://10.1.2.3'],
    ['256.1.1.1', '256.1.1.1'],
    ['1.2.3', '1.2.3'],
    ['1.2.3.4.5', '1.2.3.4.5'],
    ['3.1.4', '3.1.4'],
    ['https://example.com', 'https://example.com'],
    ['http://example.com', 'http://example.com'],
    ['HTTPS://Example.com', 'HTTPS://Example.com'],
    // Not addresses: returned as typed so the form can explain the problem.
    ['', ''],
    ['   ', ''],
    ['hello world', 'hello world'],
    ['example', 'example'],
    ['user@example.com', 'user@example.com'],
    ['ftp://files.example.com', 'ftp://files.example.com'],
    ['javascript:alert(1)', 'javascript:alert(1)'],
    ['localhostevil.com', 'https://localhostevil.com'],
    ['example.c', 'example.c'],
  ];
  for (const [input, want] of cases) assert.equal(withScheme(input), want, JSON.stringify(input));
  assert.equal(withScheme(null), '');
  assert.equal(withScheme(undefined), '');
});

test('a pasted list is completed line by line, blank runs collapse', async () => {
  const { withSchemes } = await load('pure.js');
  assert.equal(withSchemes('a.com\nb.com/x\n\n\n\nhttps://c.com'), 'https://a.com\nhttps://b.com/x\n\nhttps://c.com');
  assert.equal(withSchemes('  \n'), '\n');
  assert.equal(withSchemes(''), '');
  assert.equal(withSchemes('not an address\nlocalhost:1'), 'not an address\nhttp://localhost:1');
  // Idempotent: tidying twice changes nothing more.
  const once = withSchemes('a.com\nlocalhost:3000\n//x.org');
  assert.equal(withSchemes(once), once);
});

test('an unnamed scan is named after its website', async () => {
  const { siteNameOf } = await load('pure.js');
  assert.equal(siteNameOf('https://www.shop.example.com/a'), 'shop.example.com');
  assert.equal(siteNameOf('example.com'), 'example.com');
  assert.equal(siteNameOf('localhost:3000'), 'localhost');
  assert.equal(siteNameOf('WWW.Example.com'), 'example.com');
  assert.equal(siteNameOf('wwwexample.com'), 'wwwexample.com');
  assert.equal(siteNameOf('hello world'), '');
  assert.equal(siteNameOf(''), '');
});

test('private addresses are recognised, look-alikes are not', async () => {
  const { isPrivateAddress } = await load('pure.js');
  for (const a of ['localhost:3000', 'app.localhost', '127.0.0.1', '10.1.2.3', '192.168.0.10:8080', '172.16.0.1', '172.31.9.9', '169.254.169.254', '100.64.0.1', 'http://[::1]/', 'http://[fd12::1]/', 'http://[fe80::1]/']) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ['example.com', 'fcbarcelona.com', 'fdic.gov', 'fe80.example.com', '172.32.0.1', '11.0.0.1', '10.example.com.evil.com', 'localhostevil.com', '', 'not an address']) assert.equal(isPrivateAddress(a), false, a);
});

test('a depth is recognised only when it matches exactly', async () => {
  const { DEPTHS, depthOf, withDepth } = await load('pure.js');
  for (const d of DEPTHS) assert.equal(depthOf(withDepth({}, d.id)), d.id);
  const base = withDepth({ siteName: 'x' }, 'standard');
  assert.equal(base.siteName, 'x', 'the rest of the form is kept');
  assert.equal(depthOf({ ...base, checkLayout: true }), 'custom');
  assert.equal(depthOf({ ...base, viewportLabels: ['phone', 'desktop'] }), 'standard', 'order does not matter');
  assert.equal(depthOf({ ...base, viewportLabels: ['desktop'] }), 'custom');
  assert.equal(depthOf({ ...base, devicePresets: ['iPhone 13'] }), 'custom');
  assert.equal(depthOf({}), 'custom');
  assert.deepEqual(withDepth(base, 'nope'), base);
});

test('a run with only minor issues reads as calm; anything worse does not', async () => {
  const { outcomeLabel } = await load('pure.js');
  assert.deepEqual(outcomeLabel('issues-found', { critical: 0, major: 0, minor: 4 }), ['good', 'Minor issues only']);
  assert.deepEqual(outcomeLabel('issues-found', { minor: 1 }), ['good', 'Minor issues only']);
  assert.deepEqual(outcomeLabel('issues-found', {}), ['good', 'Nothing open']);
  assert.deepEqual(outcomeLabel('issues-found', { major: 1, minor: 9 }), ['warn', 'Issues found']);
  assert.deepEqual(outcomeLabel('issues-found', { critical: 1 }), ['warn', 'Issues found']);
  // Counts unknown (older runs): no claim either way.
  assert.deepEqual(outcomeLabel('issues-found', null), ['warn', 'Issues found']);
  assert.deepEqual(outcomeLabel('issues-found'), ['warn', 'Issues found']);
  // Severity never softens a failed or stopped run.
  assert.deepEqual(outcomeLabel('failed', { minor: 1 }), ['bad', 'Failed']);
  assert.deepEqual(outcomeLabel('stopped', {}), ['muted', 'Stopped']);
  assert.deepEqual(outcomeLabel('completed', {}), ['good', 'Passed']);
  assert.deepEqual(outcomeLabel(undefined), ['muted', '—']);
  assert.deepEqual(outcomeLabel('mystery'), ['muted', 'mystery']);
});

test('CSS durations read as milliseconds; anything unreadable means do not animate', async () => {
  const { durationMs } = await load('pure.js');
  for (const [raw, ms] of [['120ms', 120], [' 180ms ', 180], ['0.24s', 240], ['1s', 1000], ['0', 0], ['0ms', 0], ['350', 350], ['', 0], [null, 0], ['fast', 0], ['-5ms', 0], ['NaNms', 0]]) {
    assert.equal(durationMs(raw), ms, JSON.stringify(raw));
  }
});

test('every kind of finding says what to do, except accessibility (it has its own rule help)', async () => {
  const { adviceFor } = await load('advice.js');
  const says = (f) => adviceFor(f);
  assert.equal(says(null), '');
  assert.equal(says({}), '');
  assert.equal(says({ engine: 'a11y', title: 'Images must have alt text' }), '');
  const cases = [
    [{ engine: 'health', title: 'Page is down' }, /did not load/],
    [{ engine: 'health', title: 'Page was not tested (access refused)' }, /refused the browser/],
    [{ engine: 'health', title: 'Page needs review' }, /page replay/],
    [{ engine: 'links', title: 'Broken link (HTTP 404)' }, /right address/],
    [{ engine: 'links', title: 'Broken link' }, /right address/],
    [{ engine: 'links', title: 'Link to a non-production site' }, /staging/],
    [{ engine: 'links', title: 'Link blocked (HTTP 401)' }, /sign-in/],
    [{ engine: 'links', title: 'Link blocked (HTTP 403)' }, /sign-in/],
    [{ engine: 'links', title: 'Link blocked (HTTP 429)' }, /slowed QualityLens down/],
    [{ engine: 'links', title: 'Link blocked (HTTP 999)' }, /slowed QualityLens down/],
    [{ engine: 'links', title: 'Link blocked (HTTP 503)' }, /did not let QualityLens/],
    [{ engine: 'links', title: 'Link blocked (HTTP undefined)' }, /did not let QualityLens/],
    [{ engine: 'images', title: 'Broken image' }, /empty box/],
    [{ engine: 'images', title: 'Image is a soft 404' }, /web page instead of a picture/],
    [{ engine: 'images', title: 'Image without alt text' }, /alt=""/],
    [{ engine: 'console', title: 'JavaScript exception' }, /crashed/],
    [{ engine: 'console', title: 'Unhandled promise rejection' }, /without handling/],
    [{ engine: 'console', title: 'Failed request' }, /answered with an error/],
    [{ engine: 'console', title: 'Network failure' }, /never got an answer/],
    [{ engine: 'console', title: 'console.error()' }, /often harmless/],
    [{ engine: 'console', title: 'Insecure resource on a secure page' }, /https/],
    [{ engine: 'console', title: 'Blocked by Content Security Policy' }, /security policy/],
    [{ engine: 'console', title: 'Hydration mismatch' }, /flicker/],
    [{ engine: 'console', title: 'Something new' }, /developer/],
    [{ engine: 'layout', title: 'Overlap' }, /screen size/],
    [{ engine: 'audit', title: 'Not audited: timeout' }, /could not finish/],
    [{ engine: 'audit', title: 'Low performance score (31)' }, /Lighthouse report/],
    [{ engine: 'visual', title: 'Visual change on /', approveFile: 'a.png' }, /approve it below/],
    [{ engine: 'visual', title: 'Visual change on /' }, /Accept risk/],
  ];
  for (const [f, re] of cases) {
    const text = says(f);
    assert.match(text, re, `${f.engine}: ${f.title}`);
    // Short enough to read at a glance, and plain: no raw status jargon.
    assert.ok(text.length < 260, `${f.title}: ${text.length} characters`);
    assert.doesNotMatch(text, /undefined|null|\$\{/);
  }
  assert.equal(says({ engine: 'unknown-engine', title: 'x' }), '');
});

// ── The motion contract in app.css ────────────────────────────────────────
const rules = (selectorRe) => [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => selectorRe.test(m[1].trim())).map((m) => m[2]);

test('motion tokens are defined once and every duration in the stylesheet uses them', () => {
  const tokens = Object.fromEntries([...CSS.matchAll(/(--(?:dur|ease)-[a-z]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  for (const t of ['--dur-press', '--dur-fast', '--dur-base', '--dur-slow', '--dur-ring', '--dur-draw', '--ease-standard', '--ease-enter', '--ease-exit']) assert.ok(tokens[t], `${t} is defined`);
  // Ordered and within the "under 300ms" rule for everyday motion.
  const ms = (t) => parseFloat(tokens[t]);
  assert.ok(ms('--dur-press') < ms('--dur-fast') && ms('--dur-fast') < ms('--dur-base') && ms('--dur-base') < ms('--dur-slow'));
  assert.ok(ms('--dur-slow') <= 300, 'everyday motion stays under 300ms');
  // Every var(--dur-x) used is defined.
  for (const m of CSS.matchAll(/var\((--(?:dur|ease)-[a-z]+)\)/g)) assert.ok(tokens[m[1]], `${m[1]} used but not defined`);
  // No literal seconds in transitions or animations, except the AI spinner's loop.
  const literal = [...CSS.matchAll(/(transition|animation)\s*:[^;]*\b\d*\.?\d+m?s\b[^;]*;/g)].map((m) => m[0]).filter((d) => !/var\(--dur/.test(d.split(/\d*\.?\d+m?s/)[0] + d) || /\b\d*\.?\d+m?s\b/.test(d.replace(/var\([^)]*\)/g, '')));
  const allowed = literal.filter((d) => /spin 1\.2s|pulse 1\.6s/.test(d));
  assert.deepEqual(literal.filter((d) => !allowed.includes(d)), [], 'durations come from tokens');
});

test('reduced motion turns movement into fades and stops sweeps and loops', () => {
  const reduced = rules(/^:root\[data-motion="reduced"\]$/).join(';');
  assert.match(reduced, /--move:\s*0/);
  assert.match(reduced, /--dur-ring:\s*0ms/);
  assert.match(reduced, /--dur-draw:\s*0ms/);
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*:root:not\(\[data-motion\]\)/, 'covers a page whose script has not run');
  assert.match(CSS, /:root\[data-motion="reduced"\] \*[^{]*\{[^}]*animation-iteration-count:\s*1 !important/);
  // Movement in keyframes and transforms is scaled by --move, so it collapses to 0.
  for (const kf of ['toast-in', 'card-in']) {
    const body = (CSS.match(new RegExp(`@keyframes ${kf} \\{([^]*?)\\}\\s*\\}`)) || [])[1] || '';
    assert.match(body, /var\(--move\)/, `${kf} movement scales with --move`);
  }
  // The old blanket rule (which broke code waiting for animations) is gone.
  assert.doesNotMatch(CSS, /animation-duration:\s*0\.001ms/);
});

test('things seen on every visit or done from the keyboard do not animate', () => {
  assert.equal(rules(/^\.ledger-row$/).filter((r) => /animation/.test(r)).length, 0, 'the checks ledger appears at once');
  assert.doesNotMatch(CSS, /@keyframes settle/);
  assert.equal(rules(/^\.palette(-wrap)?$/).filter((r) => /animation/.test(r)).length, 0, 'the search palette opens instantly');
  const skeleton = rules(/^\.skeleton$/).join(';');
  assert.doesNotMatch(skeleton, /infinite|shimmer/, 'no looping shimmer');
  assert.match(skeleton, /var\(--loader-delay\) both/, 'shown only after a delay, so fast loads never flash');
  assert.match(CSS, /--loader-delay:\s*200ms/);
  assert.doesNotMatch(CSS, /\.thumb-card a:hover img\s*\{[^}]*scale/, 'no hover zoom on screenshots');
  // Press feedback is pointer-only and tiny.
  assert.match(CSS, /\.btn:active:not\(:disabled\):not\(:focus-visible\)\s*\{\s*transform:\s*scale\(calc\(1 - 0\.02 \* var\(--move\)\)\)/);
  // No blur on the completion dialog's scrim (costly on Linux webviews).
  assert.doesNotMatch(rules(/^\.finale$/).join(';'), /backdrop-filter/);
});
