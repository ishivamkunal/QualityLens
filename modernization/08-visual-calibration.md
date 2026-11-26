# 08 — Calibrating the screenshot comparison

Measured 2026-11-26 with `npm run bench:aa` (`bench/aa-calibrate.cjs`). Raw
numbers: `bench/results/aa-calibration.json`.

## Question

Should the comparison discount anti-aliased pixels by default, and what
threshold should decide pass or fail?

## Corpus

Six real pages (books.toscrape.com ×3, quotes.toscrape.com ×2, example.com),
1280×900 full-page, Chromium. For each page:

| Variant | What it is | Expected |
|---|---|---|
| same | second capture in a fresh browser | pass |
| noise | fresh browser with LCD text and subpixel positioning off: the font rendering a different machine or GPU produces | pass |
| text | one heading or paragraph gets " (changed)" | fail |
| colour | one link or button changes colour | fail |
| hidden | one image or block hidden | fail |
| shift | content pushed down 12 px | fail |

12 should-pass pairs, 24 should-fail pairs.

## What the numbers say

* **Same-machine captures are pixel-identical.** All six "same" pairs: 0
  changed pixels. The preparation pipeline removes run-to-run noise, so a
  tight threshold costs nothing.
* **Small real edits are tiny as a percentage.** A changed headline is
  0.04 % of a full page; a recoloured link 0.04–0.2 %. The old template
  thresholds (1–2 %) missed 17 of 24 real changes; the engine default (0.1 %)
  missed 8.
* **Rendering noise is large as a percentage.** Font rendering from another
  machine changes 1.8–4.4 % of pixels, 60–70 % of them anti-aliased.
* **Local structure separates them.** The worst 8×8 tile SSIM stays at
  0.68–0.90 under rendering noise and drops to ≤ 0.02 for text, hidden and
  shifted content. Colour-only edits keep their structure (0.72–0.98), so
  only the pixel threshold catches those.

## Grid search (fail if mismatch > t OR worst tile SSIM < s)

| Rule | Real changes missed | False alarms, same machine | False alarms, other machine |
|---|---|---|---|
| 1 % pixels (old template default) | 17/24 | 0/6 | 6/6 |
| 0.1 % pixels (old engine default) | 8/24 | 0/6 | 6/6 |
| **0.01 % pixels or tile SSIM < 0.5** | **0/24** | **0/6** | 6/6 |
| anti-aliasing discounted, 2 % or tile SSIM < 0.5 | 6/24 (all colour-only) | 0/6 | **0/6** |

No single rule passes cross-machine noise and still catches colour-only
edits: the noise is larger than the edit. So there are two profiles.

## Decision

* **Strict (default):** pixel mode, max mismatch 0.01 %, min tile SSIM 0.5,
  anti-aliasing counted. For baselines captured on the same machine, which
  is how QualityLens runs: baseline mode and cross-environment mode both
  capture on the machine doing the run.
* **Tolerant:** anti-aliased pixels discounted, up to 2 % may differ, min
  tile SSIM 0.5. For baselines captured on another machine (a laptop
  baseline checked in CI). Content, layout and missing elements still fail;
  a colour-only change can pass, which the setting's label says.
* Anti-aliasing is therefore **not** discounted by default. It only earns its
  keep when the baseline comes from different hardware.

Setting: Launch → Fine-tuning → Screenshot comparison. Stored as
`advancedSettings.visualSensitivity`; an explicit `visualComparison` object in
a saved setup still wins. Code: `VISUAL_SENSITIVITY` in
`studio/config-generator.js`.

End-to-end check after the change: baseline-and-test run of two pages at two
screens with the strict profile, 4/4 pairs pass with 0 changed pixels, native
engine.

## Limits

Six pages of mostly static content. Pages with live content (tickers, ads,
timestamps) need their unstable zones masked, as before; the strict profile
reports them faster than the old thresholds did. The JavaScript fallback has
no anti-aliasing detection, so the tolerant profile is only fully tolerant
with the native engine.
