'use strict';
// Re-compare the saved fault-injection screenshots with candidate absolute
// pixel floors added to the strict profile. No recapture: same images, new rule.
const fs = require('fs');
const path = require('path');
const { diffMany, STRICT } = require('./lib/capture.cjs');
const { confusion } = require('./lib/metrics.cjs');
const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'corpus.json'), 'utf8'));
const d = JSON.parse(fs.readFileSync(path.join(__dirname, 'out', process.argv[2] || 'fault-injection.json'), 'utf8'));
const SHOTS = path.join(__dirname, 'out', 'shots', process.argv[3] || 'fi');
(async () => {
  const cases = d.cases.filter((c) => !c.skipped).map((c) => {
    const i = corpus.injection.indexOf(c.url);
    return { ...c, reference: path.join(SHOTS, `p${i}-base.png`), test: path.join(SHOTS, `p${i}-${c.kind === 'none' ? 'clean' : c.kind}.png`) };
  }).filter((c) => fs.existsSync(c.reference) && fs.existsSync(c.test));
  const out = {};
  for (const floor of [null, 0, 4, 8, 16, 32]) {
    const res = await diffMany(cases.map((c) => ({ reference: c.reference, test: c.test })), { ...STRICT, ...(floor == null ? {} : { maxChangedPixels: floor }) });
    const rows = cases.map((c, k) => ({ ...c, fail: res[k].status === 'fail', bihar: c.url.includes('bihar') }));
    out[floor == null ? 'none' : floor] = {
      all: confusion(rows, { predicted: (r) => r.fail, actual: (r) => r.expectedChange }),
      withoutBihar: confusion(rows.filter((r) => !r.bihar), { predicted: (r) => r.fail, actual: (r) => r.expectedChange }),
    };
    const m = out[floor == null ? 'none' : floor];
    console.log(`floor ${String(floor).padEnd(4)} all P ${m.all.precision.toFixed(3)} R ${m.all.recall.toFixed(3)} FP ${m.all.fp} FN ${m.all.fn} | without bihar P ${m.withoutBihar.precision.toFixed(3)} R ${m.withoutBihar.recall.toFixed(3)} FP ${m.withoutBihar.fp} FN ${m.withoutBihar.fn}`);
  }
  fs.writeFileSync(path.join(__dirname, 'out', `floor-sweep-${path.basename(process.argv[2] || 'fault-injection.json')}`), JSON.stringify(out, null, 2));
})();
