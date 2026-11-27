"use strict";
const fs = require("node:fs");
const { PNG } = require("pngjs");
const crypto = require("node:crypto");
const hash = (file) =>
  fs.existsSync(file)
    ? crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")
    : null;

function decode(file) {
  const data = fs.readFileSync(file);
  if (data.length < 24 || data.toString("hex", 0, 8) !== "89504e470d0a1a0a")
    throw new Error("Native comparison requires PNG images");
  if (data.readUInt32BE(16) * data.readUInt32BE(20) > 32000000)
    throw new Error("Screenshot exceeds the 32 megapixel comparison budget");
  return PNG.sync.read(data);
}
function number(value, fallback, min, max) {
  if (value === undefined) return fallback;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  )
    throw new Error(`Comparison option must be between ${min} and ${max}`);
  return value;
}
// White compositing makes fully transparent RGB noise irrelevant.
function rgb(data, offset) {
  const a = data[offset + 3] / 255;
  return [0, 1, 2].map((i) => data[offset + i] * a + 255 * (1 - a));
}
function comparePixels(a, b, options = {}) {
  const width = Math.max(a.width, b.width),
    height = Math.max(a.height, b.height);
  if (width * height > 32000000)
    throw new Error("Combined image exceeds comparison budget");
  const pixelTolerance = number(options.pixelTolerance, 8, 0, 255);
  const perceptualTolerance = number(options.perceptualTolerance, 0.08, 0, 1);
  const maxMismatch = number(options.maxMismatch, 0.1, 0, 100);
  const minSSIM = number(options.minSSIM, 0.995, -1, 1);
  const minTileSSIM = number(options.minTileSSIM, -1, -1, 1);
  // Absolute floor: a percentage alone misses small changes on long pages.
  const maxChangedPixels = options.maxChangedPixels == null ? null : number(options.maxChangedPixels, 0, 0, Number.MAX_SAFE_INTEGER);
  const mode = options.mode || "pixel";
  if (!["pixel", "ssim", "perceptual", "hybrid"].includes(mode))
    throw new Error("Unknown comparison mode");
  const regions = options.ignoreRegions || [];
  if (!Array.isArray(regions) || regions.length > 100)
    throw new Error("Expected at most 100 ignore rectangles");
  regions.forEach((r) =>
    ["x", "y", "width", "height"].forEach((k) => {
      if (!r || typeof r[k] !== "number")
        throw new Error(
          "Ignore rectangles require numeric x, y, width and height",
        );
      number(r[k], 0, 0, 100000);
    }),
  );
  const mask = new Uint8Array(width * height);
  for (const r of regions)
    for (
      let y = Math.floor(r.y);
      y < Math.min(height, Math.ceil(r.y + r.height));
      y++
    )
      mask.fill(
        1,
        y * width + Math.min(width, Math.floor(r.x)),
        y * width + Math.min(width, Math.ceil(r.x + r.width)),
      );
  const heatmap = new PNG({ width, height });
  let compared = 0,
    ignored = 0,
    changed = 0,
    perceptualChanged = 0,
    sumSSIM = 0,
    tiles = 0,
    worstSSIM = 1;
  const bounds = { left: width, top: height, right: 0, bottom: 0 };
  for (let by = 0; by < height; by += 8)
    for (let bx = 0; bx < width; bx += 8) {
      let n = 0,
        sx = 0,
        sy = 0,
        sxx = 0,
        syy = 0,
        sxy = 0;
      for (let y = by; y < Math.min(by + 8, height); y++)
        for (let x = bx; x < Math.min(bx + 8, width); x++) {
          const index = y * width + x,
            offset = index * 4;
          if (mask[index]) {
            ignored++;
            heatmap.data.set([100, 116, 139, 120], offset);
            continue;
          }
          const missing =
            x >= a.width || y >= a.height || x >= b.width || y >= b.height;
          const p =
            x < a.width && y < a.height
              ? rgb(a.data, (y * a.width + x) * 4)
              : [255, 255, 255];
          const q =
            x < b.width && y < b.height
              ? rgb(b.data, (y * b.width + x) * 4)
              : [255, 255, 255];
          const dr = p[0] - q[0],
            dg = p[1] - q[1],
            db = p[2] - q[2];
          const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
          const l = lum(p),
            m = lum(q);
          n++;
          sx += l;
          sy += m;
          sxx += l * l;
          syy += m * m;
          sxy += l * m;
          const delta = Math.sqrt(
            (0.2126 * dr * dr + 0.7152 * dg * dg + 0.0722 * db * db) /
              (255 * 255),
          );
          const different =
            missing ||
            Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > pixelTolerance;
          compared++;
          if (missing || delta > perceptualTolerance) perceptualChanged++;
          if (different) {
            changed++;
            bounds.left = Math.min(bounds.left, x);
            bounds.top = Math.min(bounds.top, y);
            bounds.right = Math.max(bounds.right, x + 1);
            bounds.bottom = Math.max(bounds.bottom, y + 1);
          }
          // Keep the screenshot readable: small deltas receive a light tint,
          // while strong differences get saturated color. Never alter scoring.
          const strength = different ? Math.min(0.9, 0.15 + delta * 0.75) : 0;
          const context = Math.round(90 + m * 0.647);
          heatmap.data.set(
            [
              Math.round(context * (1 - strength) + 225 * strength),
              Math.round(context * (1 - strength) + 45 * strength),
              Math.round(context * (1 - strength) + 65 * strength),
              255,
            ],
            offset,
          );
        }
      if (n) {
        const mx = sx / n,
          my = sy / n,
          vx = Math.max(0, sxx / n - mx * mx),
          vy = Math.max(0, syy / n - my * my),
          cov = sxy / n - mx * my;
        const score =
          ((2 * mx * my + 6.5025) * (2 * cov + 58.5225)) /
          ((mx * mx + my * my + 6.5025) * (vx + vy + 58.5225));
        sumSSIM += score;
        tiles++;
        worstSSIM = Math.min(worstSSIM, score);
      }
    }
  if (!compared)
    throw new Error(
      "Ignore regions cover the entire comparison; no evidence remains",
    );
  const pixelPercent = (100 * changed) / compared,
    perceptualPercent = (100 * perceptualChanged) / compared,
    ssim = tiles ? sumSSIM / tiles : 1;
  const sameDimensions = a.width === b.width && a.height === b.height;
  const passes = {
    pixel: pixelPercent <= maxMismatch,
    perceptual: perceptualPercent <= maxMismatch,
    ssim: ssim >= minSSIM,
    hybrid: perceptualPercent <= maxMismatch && ssim >= minSSIM,
  };
  return {
    status:
      sameDimensions && passes[mode] && worstSSIM >= minTileSSIM && (maxChangedPixels == null || changed <= maxChangedPixels)
        ? "pass"
        : "fail",
    heatmap,
    diff: {
      isSameDimensions: sameDimensions,
      dimensionDifference: {
        width: b.width - a.width,
        height: b.height - a.height,
      },
      misMatchPercentage: pixelPercent,
      rawMisMatchPercentage: pixelPercent,
      ssim,
      worstTileSSIM: worstSSIM,
      perceptualMismatchPercentage: perceptualPercent,
      changedPixels: changed,
      comparedPixels: compared,
      ignoredPixels: ignored,
      bounds: changed ? bounds : null,
      algorithm: mode,
      localStructurePassed: worstSSIM >= minTileSSIM,
      thresholds: {
        pixelTolerance,
        perceptualTolerance,
        maxMismatch,
        minSSIM,
        minTileSSIM,
        ...(maxChangedPixels == null ? {} : { maxChangedPixels }),
      },
    },
  };
}
// The Rust engine (QualityLens native/) produces identical metrics and
// heatmaps several times faster, plus changed regions and anti-aliasing
// counts. It is used when QL_NATIVE_BIN points at it; QL_NATIVE=off disables
// it. A native failure falls back to this engine and says so in the result.
function compareNative(referencePath, testPath, pair) {
  const bin = process.env.QL_NATIVE === "off" ? "" : process.env.QL_NATIVE_BIN;
  if (!bin || !fs.existsSync(bin)) return null;
  const diffImage = testPath.replace(/\.png$/i, ".heatmap.png");
  const options = { maxMismatch: pair.misMatchThreshold, ...pair.comparison };
  let stdout;
  try {
    stdout = require("node:child_process").execFileSync(
      bin,
      ["diff", referencePath, testPath, "--heatmap", diffImage, "--options", JSON.stringify(options)],
      { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
    );
  } catch (error) {
    // Exit 1 is a valid "fail" result; anything else is an engine error.
    if (error.status !== 1 || !error.stdout) return { error: String(error.stderr || error.message).trim().slice(0, 300) };
    stdout = error.stdout;
  }
  const result = JSON.parse(stdout);
  return { ...pair, status: result.status, diff: result.diff, diffImage };
}

function compareFiles(referencePath, testPath, pair) {
  const native = compareNative(referencePath, testPath, pair);
  if (native && !native.error) return native;
  const started = Date.now();
  const result = comparePixels(decode(referencePath), decode(testPath), {
    maxMismatch: pair.misMatchThreshold,
    ...pair.comparison,
  });
  const diffImage = testPath.replace(/\.png$/i, ".heatmap.png");
  fs.writeFileSync(diffImage, PNG.sync.write(result.heatmap));
  return {
    ...pair,
    status: result.status,
    diff: {
      ...result.diff,
      analysisTime: Date.now() - started,
      engine: "js",
      ...(native && native.error ? { engineFallback: `native engine failed: ${native.error}` } : {}),
    },
    diffImage,
  };
}
module.exports = { comparePixels, compareFiles, decode, hash };
