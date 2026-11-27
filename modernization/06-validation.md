# 6. Validation report

**Environment.** Windows 11 Home (10.0.26300), x64, Node 24.16.0, Rust 1.100.0 (MSVC), Playwright 1.61.1, Lighthouse 13.6.0 (11.7.1 before 2026-11-27), `qlens` 0.1.0 release build (LTO, stripped). Single machine, home network. Dates 2026-11-26 and 2026-11-27.

## Tests

| Suite | Command | Result |
|---|---|---|
| Application (with native engine) | `npm test` | 60 / 60 pass |
| Application (JavaScript engines only) | `QL_NATIVE=off npm test` | 55 pass, 5 native tests skipped |
| Rust unit tests | `npm run native:test` | 22 / 22 pass |
| Visual engine (fork) | `npm run test:visual-engine` | 20 / 20 pass, six consecutive full runs (A18) |
| Production dependencies | `npm audit --omit=dev` | 0 advisories (was 21, 1 critical) |

The application count fell from 53 to 48 when the legacy design-token tests were retired with the legacy screens; new tests since: evidence (4, including native ↔ JavaScript cross-verification), approval (2), visual regions (1), screenshot-comparison profiles (1). The innovation work (`09-innovation-audit.md`) added issue history and triage (3), root cause and masks (4), monitors, budgets, PR comment and evidence pack (3), and fix suggestions and Ask (2).

**Clean-copy install (audit A1).** Every file a clone would contain (`git ls-files -co --exclude-standard`, 628 files, 24 MB, vendored fork included) was copied to an empty folder: `npm ci` installed 1 131 packages, the install patch correctly skipped the vendored fork, `npm test` passed 40 with 4 native tests skipped (no Rust on a clean machine), and `npm run test:visual-engine` passed 20 / 20.

New tests in this work: `tests/native.test.cjs` (diff bit-parity incl. hybrid mode, ignore region and size mismatch; crawler depth/page limits, robots.txt, file skipping, 404 handling, progress events; cancellation returns a partial result within 1.3 s; link categories equal to the JavaScript validator) and the Rust unit tests in `native/src/*.rs` (classification cases mirrored from the JS tests, normalisation, scope, robots precedence, private-address ranges, anti-aliasing, regions, ignore masks, option validation).

**Not tested:** clean-machine install; macOS and Linux beyond CI compilation; forced termination of the server mid-run; very tall pages (> 32 MP is refused by design); Lighthouse under the native engine (unchanged code).

## Benchmarks

Method: same machine, same files, release build, warm cache. "JS" is the existing implementation, "Rust" is `qlens`. Times include process start-up for `qlens` and PNG encoding of the heatmap for both.

### Visual comparison — parity and speed (`npm run bench:diff -- backstop_data/projects/random9128/reference/bitmaps_reference 14`)

14 real screenshot pairs (identical, different pages, desktop/phone, sizes up to 1440 × 4416): **0 mismatches** across misMatchPercentage, perceptualMismatchPercentage, ssim, worstTileSSIM, changed/compared/ignored pixels, dimensions, status, bounds and every heatmap pixel. Total 11.1 s (JS) vs 1.41 s (Rust), **7.9×**.

### Visual comparison — batch of 93 pairs (one process)

| Engine | Wall time | Peak memory |
|---|---|---|
| JS `compareFiles` (one Node process) | 92.0 s | 1 474 MB (RSS) |
| Rust `qlens diff-batch` | 7.3 s | 158 MB (working set) |

**12.6× faster, ~9× lower peak memory.** Caveat: inside BackstopJS each comparison runs in its own child process, so the JS peak per process is lower in real runs (≈120–140 MB measured per pair); the batch figure shows growth when many pairs share one process.

### Link checking — 159 live links, 83 unique checked over the network (`npm run bench:links`)

| Engine and settings | Wall time | Peak memory |
|---|---|---|
| JS validator (8 concurrent, no per-host limit) | 7.7 s | 57 MB (process RSS) |
| Rust, 8 per host, no spacing (same load as JS) | 3.3 s | 17 MB |
| Rust default, 4 per host, 50 ms spacing | 5.8 s | 15 MB |
| Rust polite, 2 per host, 150 ms spacing | 13.6 s | 16 MB |

**0 category differences** between engines. Network results vary run to run; politeness, not engine speed, dominates on a single host.

### Crawl

`books.toscrape.com`: 100 pages (page limit) in 21.7 s from the dashboard; 30 pages in 7.4 s from the CLI, with `/index.html` folded as a duplicate of `/`.

### End to end

A visual run of 2 pages × 2 screens through the dashboard: all four comparisons report `engine: qlens`. Scans, accessibility, journeys and API tests were exercised through the dashboard in the previous round and are unchanged.

## End-to-end checks added on 2026-11-26/27

| Check | Result |
|---|---|
| Screenshot comparison calibration (`npm run bench:aa`) | Strict rule: 0 / 24 real edits missed, 0 / 6 same-machine false alarms; see `08-visual-calibration.md` |
| Baseline-and-test of two pages × two screens, strict profile | 4 / 4 pairs pass, 0 changed pixels, native engine |
| Change → approve → re-test | A $29 → $35 edit failed the comparison, was approved from Findings, and the next run passed; the approved run's evidence stayed intact; re-approving the stale run was refused |
| Evidence tamper | Editing `run-summary.json` turned the seal to "Changed since sealing", naming the file, in the app and `qlens verify` (exit 1); restoring it returned to Intact |
| Lighthouse 13 on a real page | Scores, Core Web Vitals and the HTML report produced |
| Staged desktop bundle, Node removed from PATH | Visual, links, images, console, layout, health, accessibility and Lighthouse all ran; evidence sealed natively |
| Desktop shell hard kill | Killing the app process also ended the Node server (Job Object) |
| Dashboard walk-through | Every page renders with no script errors; Findings fits a 375 px screen with no horizontal scroll |
| Windows installer | `QualityLens_3.0.0_x64-setup.exe`, 64.1 MB (411 MB installed). Silent per-user install; the app started with its bundled Node while system Node was removed from PATH; visual, links, health and accessibility ran; evidence sealed natively; native checksum verified |
| Close and uninstall | Closing the window stopped the server. Uninstall removed all program files and kept run results (`app/backstop_data`) and saved setups (now in the app's data folder, `%APPDATA%\dev.qualitylens.desktop\saved-configs`) |

## Resource cleanup

After the runs above, no headless browser processes started by QualityLens remained (two headless Microsoft Edge processes from 22 Nov belonged to another program). 18 stale Playwright profile folders found in `%TEMP%` were removed by the extended sweep (A9).

## Remaining risks

A1, A2, A7, A8, A11 and A16 are fixed. Still open: the strict comparison was calibrated on six mostly static pages, so pages with live content need their unstable zones masked; A7/A8 should still get one run against your own gated sites; macOS and Linux are compiled in CI but not run; the installer is unsigned (Windows SmartScreen will warn until it is code-signed); A6 (browser checks follow any URL in local mode), A12 and A14 remain as recorded in `02-audit.md`.
