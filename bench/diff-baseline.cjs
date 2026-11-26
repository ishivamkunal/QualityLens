'use strict';
// Baseline for the visual comparator: time and peak memory of the current
// JavaScript engine (forks/backstopjs/core/qualitylens/compare.js) on real
// screenshot pairs, plus its exact metrics so a replacement can be checked
// for parity. Usage: node bench/diff-baseline.cjs <ref.png> <test.png> [runs]
const fs = require('node:fs');
const path = require('node:path');
const { comparePixels, decode } = require('../forks/backstopjs/core/qualitylens/compare');

const [refPath, testPath, runsArg] = process.argv.slice(2);
if (!refPath || !testPath) {
  console.error('usage: node bench/diff-baseline.cjs <ref.png> <test.png> [runs]');
  process.exit(2);
}
const runs = Number(runsArg) || 5;
const timings = [];
let result = null;
let peakRss = process.memoryUsage().rss;
for (let i = 0; i < runs + 1; i += 1) {
  const started = process.hrtime.bigint();
  const a = decode(refPath);
  const b = decode(testPath);
  result = comparePixels(a, b, { mode: 'pixel', maxMismatch: 0.1 });
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
  if (i > 0) timings.push(ms); // the first run warms the JIT
}
timings.sort((x, y) => x - y);
const d = result.diff;
console.log(JSON.stringify({
  engine: 'js',
  ref: path.basename(refPath),
  test: path.basename(testPath),
  size: `${decode(refPath).width}x${decode(refPath).height} vs ${decode(testPath).width}x${decode(testPath).height}`,
  runs,
  medianMs: Math.round(timings[Math.floor(timings.length / 2)]),
  minMs: Math.round(timings[0]),
  maxMs: Math.round(timings[timings.length - 1]),
  peakRssMb: Math.round(peakRss / 1048576),
  status: result.status,
  metrics: {
    misMatchPercentage: d.misMatchPercentage,
    perceptualMismatchPercentage: d.perceptualMismatchPercentage,
    ssim: d.ssim,
    worstTileSSIM: d.worstTileSSIM,
    changedPixels: d.changedPixels,
    comparedPixels: d.comparedPixels,
    bounds: d.bounds,
  },
}));
