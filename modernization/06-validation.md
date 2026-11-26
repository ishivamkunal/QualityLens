# 6. Validation report

**Environment.** Windows 11 Home (10.0.26300), x64, Node 24.16.0, Rust 1.100.0 (MSVC), Playwright 1.61.1, Lighthouse 11.7.1, `qlens` 0.1.0 release build (LTO, stripped, 6.5 MB). Single machine, home network. Date 2026-11-26.

## Tests

| Suite | Command | Result |
|---|---|---|
| Application (with native engine) | `npm test` | 44 / 44 pass |
| Application (JavaScript engines only) | `QL_NATIVE=off npm test` | 40 pass, 4 native tests skipped |
| Rust unit tests | `npm run native:test` | 17 / 17 pass |
| Visual engine (fork) | `npm run test:visual-engine` | 20 / 20 pass |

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

## Resource cleanup

After the runs above, no headless browser processes started by QualityLens remained (two headless Microsoft Edge processes from 22 Nov belonged to another program). 18 stale Playwright profile folders found in `%TEMP%` were removed by the extended sweep (A9).

## Remaining risks

A1 and A2 block distribution. A7 and A8 are security changes that need a regression run on gated sites. Anti-aliasing discounting is uncalibrated. The desktop shell, installers and clean-machine installs are not done.
