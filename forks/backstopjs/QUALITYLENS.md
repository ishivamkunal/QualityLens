# Quality Lens visual engine fork

Upstream: https://github.com/garris/BackstopJS
Full-history starting commit: a11d3657788bbffebd7a2b2eb5212006696afbff.
The upstream MIT LICENSE and contributors' attribution are retained unchanged.

## Incremental roadmap

1. Harden native Playwright capture: bounded stabilization, masks, context cleanup,
   browser-specific baselines, bounded parallelism, and explicit capture failures.
2. Add a native PNG comparator with pixel, windowed SSIM and perceptual metrics,
   configurable acceptance rules, excluded rectangles and heatmaps. Keep Resemble
   available for existing configurations and non-PNG images.
3. Make reference updates transactional and versioned. Approve a reviewed subset
   using recorded image hashes; reject stale approvals and simultaneous writers.
4. Replace the native browser report with a dependency-free dashboard: filtering,
   split/overlay/slider/heatmap views, synchronized zoom/scroll, metrics, immutable
   report assets, prior-run history and downloadable approval requests.
5. Exercise synthetic comparisons, real browser captures, failed capture, baseline
   safety, report interactions and existing Quality Lens collectors. Integrate the
   fork as the default visual engine with an explicit upstream escape hatch.

## Maintenance policy

Engine changes live in core/qualitylens, core/util and core/command. The report's
source is compare/qualitylens; it needs no bundler or CDN. Keep each upstream merge
reviewable with git diff against the recorded commit. This is an independent fork,
not an Applitools or Percy implementation; no proprietary code or service is used.
Algorithm thresholds require calibration on a representative application corpus.

## Running the implemented engine

All five roadmap increments above are implemented. Requires Node 20 or newer.
From the QualityLens root, install dependencies with `npm install`, then install
the browsers with `npx playwright install chromium firefox webkit`.
The original studio (`npm run studio`) uses this fork automatically. Its existing
checks remain available; newly generated visual reports use the native dashboard.
No AI model or cloud account is required.

For independent use, run `npm ci --ignore-scripts` inside this repository and
`npx playwright install chromium firefox webkit`. Use the CLI directly:

```sh
node cli/index.js reference --config=examples/qualitylens.json
node cli/index.js test --config=examples/qualitylens.json
node cli/index.js approve --config=examples/qualitylens.json --review=approval.json
node cli/index.js approve --config=examples/qualitylens.json --restore=VERSION_ID
npm run test:qualitylens
```

Change the example URL to your own deterministic test application before capture.
From the QualityLens root the equivalent commands are `npm run backstop:reference
-- --config=PATH`, `npm run backstop:test -- --config=PATH`, and
`npm run backstop:approve -- --config=PATH --review=PATH`.

The report opens from the configured `html_report/index.html`. Select snapshots,
export the approval request, and apply that JSON with the approve command.
Exporting a request does not change baselines. Approval verifies capture and
reference hashes and rejects stale requests. Baseline updates archive the previous
directory under `<bitmaps_reference>.versions`; failed captures preserve it.
Historical reports live under `<bitmaps_reference>.history` with their own assets.

## Configuration

### Reviewing and exporting evidence

Review each snapshot with **Approve visual change** or **Mark as bug**, add notes,
and use **Next unreviewed** to continue. Decisions are retained in browser local
storage when available and keyed to both screenshot hashes. A new capture does
not inherit a decision for different image bytes. Automated pass/fail is retained
separately from human review. Browser storage is local, not a shared audit service.

**Export review report** offers an execution report containing all snapshots or a
bugs-only report. **Download PDF** creates the file directly with embedded
screenshots. Compact mode places baseline/current side by side and the diff below.
Enable full-width screenshot pages for readable long-page slices. The document
includes decisions, notes, source/comparison URLs, thresholds, browser versions
and hashes. Missing or corrupted assets produce a retryable export error.
Attach that PDF to Jira manually; no
issue is created automatically. An execution report explicitly identifies any
unreviewed items and does not claim completion while they remain.

**Baseline update JSON** is a separate developer action for applying only approved
images through the CLI. Exporting a PDF or approving in the viewer does not itself
replace reference screenshots.

Click a screenshot (or focus it and press Enter) for full-size inspection, with
fit/actual-size toggle. **Expand comparison** keeps slider, overlay, zoom and
synchronized scrolling available in a large dialog. Escape closes either view.
The slider supports dragging the divider and keyboard adjustment of its range.

### Capture and comparison options

- `browsers`: Playwright browser matrix, using `chromium`, `firefox`, and/or `webkit`.
  Matrix baselines include the browser name. Default single Chromium naming stays
  compatible with existing screenshots. Browsers run sequentially; captures within
  each browser use `asyncCaptureLimit` (default 2, capped at 8).
- `comparison.mode`: `pixel` (default), `ssim`, `perceptual`, or `hybrid`.
  `maxMismatch` is a percentage (default 0.1); `minSSIM` defaults to 0.995.
  `pixelTolerance` defaults to 8 on the 0–255 channel scale;
  `perceptualTolerance` defaults to 0.08. Hybrid requires both the perceptual
  mismatch percentage and SSIM to pass. Dimensions changing always fails.
- `comparison.minTileSSIM`: optional minimum SSIM for every nonempty 8×8 window,
  in addition to the selected mode's existing gates. Default -1 disables this
  extra gate. A calibrated value can detect local defects diluted by a large
  blank page; enabling it may also flag font-rendering noise. The report shows
  the lowest local SSIM. Heatmap tint intensity reflects color difference without
  changing mismatch scores or automatically aligning away spacing changes.
- `comparison.ignoreRegions`: rectangles with `x`, `y`, `width`, `height` in
  screenshot pixels, excluded from comparison. Excluding every pixel is rejected.
- `maskSelectors`: CSS selectors filled during capture. Their layout stays in
  place. Unlike excluded rectangles, these are captured masks, so the report's
  excluded pixel count does not measure their area.
- `stabilization`: bounded font/image readiness and DOM quiet checks;
  `timeout` defaults to 8000 ms, `quietMs` to 250, and `strict` to true.
  `scrollLazy: true` enables bounded lazy-content scrolling. Use false to disable
  stabilization. The original QualityLens studio uses strict false alongside its
  existing hooks; capture evidence records the result.
- Scenarios may override comparison, masks and stabilization. Existing hooks,
  selectors and viewport configuration remain available.
- `comparison.mode: "resemble"` preserves the upstream comparator. Non-PNG images
  also use the upstream path. `reportStyle: "upstream"` selects the legacy report.

## Operational limits and maintenance

The perceptual comparator uses weighted color differences; it is not a learned
vision model. SSIM uses luminance windows. Validate thresholds against actual
application changes before adopting a CI quality gate. WebKit coverage does not
replace testing Safari on Apple devices. This release does not claim commercial
visual AI parity.

Use separate output paths for concurrent CLI processes. Baseline writes are
serialized by a local filesystem lock, not a distributed service. If a process
is forcibly terminated, inspect its staging/backup directories and confirm no
writer is running before manually recovering a stale lock. History and version
retention are currently manual; accumulated assets in the active report directory
are retained, while each history archive copies only that run's images.

The inherited upstream Docker publishing scripts are not a supported packaging
route for this unpublished fork version. Use the local Node CLI for this release.
Remote CI and container deployment have not been validated. Public hosting still
requires isolated workers, target network controls and authenticated review APIs;
the static report exports local approval requests only.

This source is vendored into the QualityLens repository (no nested Git
repository) and installed as the local `file:forks/backstopjs` dependency.
The fork's own history — upstream BackstopJS up to `a11d365` plus the
QualityLens commit on branch `qualitylens/native-visual-engine` — is kept in a
separate standalone clone (on the maintainer's machine:
`../backstopjs-qualitylens`, remote `upstream` = garris/BackstopJS) for
publishing as its own repository later. Changes made here should be copied to
that clone and committed there to keep the two in step. Preserve LICENSE
(MIT) when redistributing. The legacy React report dependencies
remain for upstream compatibility; the new native report needs no build step.
Set `QUALITYLENS_BACKSTOP_CLI` to an explicit alternate CLI script to opt out of
the native engine in the original studio.
