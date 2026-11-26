'use strict';
// Parity and speed: the JavaScript comparator versus `qlens diff` on the same
// PNG pairs. Every shared metric must be identical and the heatmaps must be
// byte-for-byte equal after decoding. Usage:
//   node bench/diff-parity.cjs <dir-with-pngs> [maxPairs]
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PNG } = require('pngjs');
const { comparePixels, decode } = require('../forks/backstopjs/core/qualitylens/compare');
const { nativeBinary } = require('../engines/native/qlens');

const dir = process.argv[2];
const maxPairs = Number(process.argv[3]) || 12;
const bin = nativeBinary();
if (!dir || !bin) {
  console.error(bin ? 'usage: node bench/diff-parity.cjs <dir> [maxPairs]' : 'qlens is not built: run `cargo build --release` in native/');
  process.exit(2);
}
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png') && !f.includes('heatmap')).sort();
const pairs = [];
for (let i = 0; i < files.length && pairs.length < maxPairs; i += 1) {
  pairs.push([files[i], files[i]]); // identical
  if (files[i + 1]) pairs.push([files[i], files[i + 1]]); // different pages
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-parity-'));
const SHARED = ['misMatchPercentage', 'perceptualMismatchPercentage', 'ssim', 'worstTileSSIM', 'changedPixels', 'comparedPixels', 'ignoredPixels', 'isSameDimensions'];
let mismatches = 0;
const rows = [];
for (const [x, y] of pairs.slice(0, maxPairs)) {
  const a = path.join(dir, x);
  const b = path.join(dir, y);
  let t = process.hrtime.bigint();
  const js = comparePixels(decode(a), decode(b), { mode: 'pixel', maxMismatch: 0.1 });
  const jsHeat = PNG.sync.write(js.heatmap);
  const jsMs = Number(process.hrtime.bigint() - t) / 1e6;
  const heat = path.join(tmp, 'native.png');
  t = process.hrtime.bigint();
  let raw;
  try {
    raw = execFileSync(bin, ['diff', a, b, '--heatmap', heat], { encoding: 'utf8' });
  } catch (e) {
    raw = e.stdout; // exit 1 means "fail", still a valid result
  }
  const nativeMs = Number(process.hrtime.bigint() - t) / 1e6;
  const rs = JSON.parse(raw);
  const diffs = SHARED.filter((k) => rs.diff[k] !== js.diff[k]);
  if (rs.status !== js.status) diffs.push('status');
  const sameBounds = (p, q) => (p === null && q === null) || (p && q && ['left', 'top', 'right', 'bottom'].every((k) => p[k] === q[k]));
  if (!sameBounds(rs.diff.bounds, js.diff.bounds)) diffs.push('bounds');
  const nativeHeat = PNG.sync.read(fs.readFileSync(heat)).data;
  if (Buffer.compare(nativeHeat, js.heatmap.data) !== 0) diffs.push('heatmap');
  if (diffs.length) mismatches += 1;
  rows.push({ pair: `${x.slice(-40)} | ${y.slice(-40)}`, status: js.status, jsMs: Math.round(jsMs), nativeMs: Math.round(nativeMs), regions: rs.diff.regions.length, antialiased: rs.diff.antialiasedPixels, mismatched: diffs.join(',') || '—' });
  void jsHeat;
}
console.table(rows);
const sum = (k) => rows.reduce((n, r) => n + r[k], 0);
console.log(JSON.stringify({ pairs: rows.length, mismatches, jsTotalMs: sum('jsMs'), nativeTotalMs: sum('nativeMs'), speedup: +(sum('jsMs') / Math.max(1, sum('nativeMs'))).toFixed(2) }));
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(mismatches ? 1 : 0);
