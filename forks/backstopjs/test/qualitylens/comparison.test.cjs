const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PNG } = require("pngjs");
const { comparePixels } = require("../../core/qualitylens/compare");
function image(w = 32, h = 32, color = [255, 255, 255, 255]) {
  const png = new PNG({ width: w, height: h });
  for (let i = 0; i < png.data.length; i += 4) png.data.set(color, i);
  return png;
}
test("identical screenshots have exact SSIM and zero pixel/perceptual differences", () => {
  const r = comparePixels(image(), image());
  assert.equal(r.status, "pass");
  assert.equal(r.diff.ssim, 1);
  assert.equal(r.diff.changedPixels, 0);
});
test("small rendering noise respects tolerance; real changes fail all modes", () => {
  assert.equal(
    comparePixels(image(), image(32, 32, [250, 250, 250, 255])).status,
    "pass",
  );
  for (const mode of ["pixel", "ssim", "perceptual", "hybrid"])
    assert.equal(
      comparePixels(image(), image(32, 32, [0, 0, 0, 255]), { mode }).status,
      "fail",
    );
});
test("mask coordinates exclude only selected pixels and reject all-masked comparisons", () => {
  const b = image();
  b.data.set([0, 0, 0, 255], 0);
  const r = comparePixels(image(), b, {
    maxMismatch: 0,
    ignoreRegions: [{ x: 0, y: 0, width: 1, height: 1 }],
  });
  assert.equal(r.status, "pass");
  assert.equal(r.diff.ignoredPixels, 1);
  assert.throws(
    () =>
      comparePixels(image(), b, {
        ignoreRegions: [{ x: 0, y: 0, width: 32, height: 32 }],
      }),
    /entire/,
  );
  assert.throws(
    () => comparePixels(image(), b, { ignoreRegions: [{}] }),
    /numeric/,
  );
});
test("dimension mismatch fails even with 100 percent tolerance", () => {
  assert.equal(
    comparePixels(image(), image(33, 32), { maxMismatch: 100 }).status,
    "fail",
  );
});
test("transparent RGB differences are composited consistently", () => {
  assert.equal(
    comparePixels(image(32, 32, [0, 0, 0, 0]), image()).status,
    "pass",
  );
});
test("SSIM detects spatial rearrangements with equal global averages", () => {
  const a = image(),
    b = image();
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      if (x % 2 === 0) a.data.set([0, 0, 0, 255], (y * 32 + x) * 4);
      if (y % 2 === 0) b.data.set([0, 0, 0, 255], (y * 32 + x) * 4);
    }
  assert.ok(comparePixels(a, b).diff.ssim < 0.1);
});

test("one-pixel spacing change stays localized and threshold boundary is exact", () => {
  const a = image(100, 100),
    b = image(100, 100);
  for (let y = 10; y < 30; y++)
    for (let x = 10; x < 30; x++) {
      a.data.set([0, 0, 0, 255], (y * 100 + x) * 4);
      b.data.set([0, 0, 0, 255], (y * 100 + x + 1) * 4);
    }
  const r = comparePixels(a, b, { maxMismatch: 0.4 });
  assert.equal(r.diff.changedPixels, 40);
  assert.equal(r.diff.misMatchPercentage, 0.4);
  assert.equal(r.status, "pass");
  assert.equal(comparePixels(a, b, { maxMismatch: 0.399 }).status, "fail");
  assert.deepEqual(r.diff.bounds, { left: 10, top: 10, right: 31, bottom: 30 });
});

test("local SSIM gate catches a small defect diluted by a large blank page", () => {
  const a = image(256, 256),
    b = image(256, 256);
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) b.data.set([0, 0, 0, 255], (y * 256 + x) * 4);
  assert.equal(comparePixels(a, b, { mode: "ssim" }).status, "pass");
  const guarded = comparePixels(a, b, { mode: "ssim", minTileSSIM: 0.9 });
  assert.equal(guarded.status, "fail");
  assert.equal(guarded.diff.localStructurePassed, false);
});

test("heatmap intensity distinguishes subtle changes without changing metrics", () => {
  const subtle = comparePixels(image(), image(32, 32, [245, 245, 245, 255]));
  const strong = comparePixels(image(), image(32, 32, [0, 0, 0, 255]));
  assert.equal(subtle.diff.changedPixels, strong.diff.changedPixels);
  assert.ok(subtle.heatmap.data[1] > strong.heatmap.data[1]);
});
