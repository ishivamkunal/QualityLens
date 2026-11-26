# 1. Repository fact sheet

Status date: 2026-11-26. Facts below were read from the code or measured on this machine (Windows 11, Node 24.16, Rust 1.100).

## What the product is

A locally run website-quality tool: one Node.js server (`studio/platform-server.js`, port 7891) serves a single-page dashboard (`studio/app/`) and orchestrates checks through child processes. A Rust engine (`native/`, binary `qlens`) now handles visual comparison, link validation and page discovery when it is built; the JavaScript implementations remain as fallbacks.

## Languages and runtimes

| Part | Language | Runtime | Entry point |
|---|---|---|---|
| Server, orchestration | JavaScript (CommonJS) | Node ≥ 20 (tested 24.16) | `cli.js studio` → `studio/platform-server.js` → `studio/server.js` |
| Dashboard | JavaScript ES modules, CSS | Browser | `studio/app/index.html`, `studio/app/js/main.js` |
| Browser checks | JavaScript | Playwright 1.61 (Chromium, Firefox, WebKit) | `engines/scan/page-scanner.js` |
| Visual capture | JavaScript | BackstopJS fork 6.3.25-ql.1 on Playwright | `forks/backstopjs/cli/index.js` |
| Visual comparison | Rust (default) / JavaScript (fallback) | `qlens diff` / `forks/backstopjs/core/qualitylens/compare.js` | |
| Link validation | Rust (default) / JavaScript (fallback) | `qlens links` / `engines/link/validator.js` | `cli.js links` |
| Page discovery | Rust only | `qlens crawl` | `POST /api/crawl`, New scan → Discover |
| Performance audit | JavaScript | Google Lighthouse 11.7 (Node, ESM) | `engines/audit/lighthouse-runner.js` |
| Accessibility | JavaScript | axe-core 4.12 injected into the page | `engines/scan/page-scanner.js` (`auditAccessibility`) |
| Tool runs (journeys, API tests) | JavaScript | workspace engine | `platform/index.js`, `platform/runner.js` |

## Commands

| Purpose | Command |
|---|---|
| Install | `npm install` (postinstall patches the fork) then `npx playwright install chromium` |
| Build the Rust engine | `npm run native:build` (needs Rust stable + a C/C++ linker; on Windows the MSVC Build Tools) |
| Run the app | `npm run studio` → http://127.0.0.1:7891 |
| Application tests | `npm test` (44 tests; native tests skip when `qlens` is not built) |
| Rust tests | `npm run native:test` (17 tests) |
| Visual-engine tests | `npm run test:visual-engine` (20 tests) |
| Design audit (legacy screens) | `npm run test:design` |
| Benchmarks | `npm run bench:diff -- <png-dir>`, `npm run bench:links -- <link-data-dir>` |
| Per-check CLI (CI) | `node cli.js scan | links | images | console | a11y | layout | health | audit` (exit 1 on findings) |
| Native CLI | `qlens diff`, `qlens diff-batch`, `qlens links`, `qlens crawl` (`qlens --help`) |

## End-to-end run (traced)

1. Dashboard (`studio/app/js/views/launch.js`) POSTs form data to `/api/run`.
2. `studio/server.js runPipeline()` calls `generateRuntimeConfigs()` (`studio/config-generator.js`), which writes `runtime-backstop.json` (BackstopJS scenarios) and `runtime-config.json` (flags, gates, scan plan, output paths). Credentials are passed only as child-process environment variables.
3. Optional sign-in (`engines/visual/runtime/session-login.js`) writes session cookies to `backstop_data/cookies.json`.
4. Visual: BackstopJS fork captures each page × viewport. `runtime-before.js` sets viewport, user agent, cookies and network shaping; `runtime-handler.js` runs the shared `preparePage()` pipeline; the fork's `stabilize.js` gates readiness; `compare.js` compares (native `qlens diff` when `QL_NATIVE_BIN` is set).
5. Scan: `node cli.js scan` runs `engines/scan/page-scanner.js` — one Playwright visit per page × screen collects links, images, console/network errors, layout, accessibility (axe), health facts and a thumbnail.
6. Reports: `cli.js links` (native first), `images`, `console`, `a11y`, `layout`, `health` write HTML + JSON into `backstop_data/projects/<slug>/runs/<runId>/`.
7. Lighthouse: `cli.js audit` launches a persistent Chrome profile, clears gates with `preparePage()`, drops the HTTP cache and runs Lighthouse on the same DevTools port.
8. `run-summary.json` records outcome, findings and the score (`engines/report/insights.js scoreRun`). Progress streams to the dashboard over Server-Sent Events (`/api/stream`), including per-page `target` events for the live matrix.

## Page preparation ("stabilizers") — verified

The proposals mention eight stabilizers. The repository has one ordered pipeline, `preparePage()` in `engines/visual/runtime/prepare-page.js`, shared by visual capture, the scan and Lighthouse, plus the fork's readiness gate:

| # | Step | Module | Timing / readiness | On failure |
|---|---|---|---|---|
| 1 | Freeze animations, AOS reveal, pause video | `stabilizer/core-handlers.js freezeAnimations` | after `domcontentloaded` | logged, continues |
| 2 | Entry gate (cookie, open modal, dropdowns, text, confirm, submit) | `core-handlers.js runEntrySteps` | host-scoped; first page runs it, later pages probe signal selectors | non-optional step failure stops the gate; Lighthouse reports `gate-failure` |
| 3 | Hide sticky elements | `prepare-page.js hideStickyElements` | CSS injection | logged |
| 4 | Legacy cookie / confirmation handlers | `core-handlers.js` | only when no gate covers them | logged |
| 5 | Fonts | `stabilizer/font-readiness.js` | `document.fonts.ready`, 2 s cap (`VQA_FONT_TIMEOUT_MS`) | fail-open |
| 6 | Disclosures or carousels | `prepare-page.js expandFAQAccordions` / `stabilizer/carousel-stabilizer.js` | FAQ pages expand; others pause Slick/Swiper | logged |
| 7 | Lazy-load scroll | `stabilizer/lazy-load-detector.js` → fork `core/qualitylens/lazy-load.js` | viewport-step scroll with dwell, 12 s cap | records `reachedBottom` |
| 8 | Re-hide sticky | as 3 | after lazy content | logged |
| 9 | Unstable zones | `stabilizer/unstable-zones.js` | configured selectors | logged |
| 10 | Viewport settle | `stabilizer/viewport-settle.js` | `innerWidth` matches, 2 s cap | fail-open |
| 11 | Stability gate | `stabilizer/visual-stability.js` | DOM-quiet (MutationObserver) + two-band pixel poll | returns `{domSettled, pixelStable}` |
| 12 | Late popup rescue | `prepare-page.js lateGateRescue` | one probe after stability | logged |
| — | Fork readiness gate | `forks/backstopjs/core/qualitylens/stabilize.js` | fonts, images, CSS backgrounds, decode, DOM quiet, bounded | `strict` mode throws with evidence |

Selectors, gates, timings and zones are user-configurable through the dashboard and `runtime-config.json`.

## BackstopJS fork — Git state

* Found: own nested repository, branch `qualitylens/native-visual-engine` at upstream `a11d365` with every QualityLens change uncommitted, and `forks/` excluded from the main repository (audit A1).
* Now: the changes are committed on that branch (`129d72a`: 14 modified files and 7 new paths — `core/qualitylens/`, `compare/qualitylens/`, tests, docs). A standalone clone with full upstream history lives beside the project (`../backstopjs-qualitylens`, remote `upstream` = garris/BackstopJS) for publishing separately later. The source is vendored into this repository as plain files (481 files), installed via `file:forks/backstopjs`.

## External dependencies and network behaviour

| Dependency | Version | Licence | Network at runtime |
|---|---|---|---|
| playwright | 1.61.1 | Apache-2.0 | browser download at install (`npx playwright install`) |
| lighthouse | 11.7.1 | Apache-2.0 | none beyond the audited page |
| axe-core | 4.12.1 | **MPL-2.0** | none |
| backstopjs (fork) | 6.3.25-ql.1 | MIT | none |
| pngjs, exceljs, chalk | | MIT | none |
| dotenv | 16.6.1 | BSD-2-Clause | none |
| Rust: reqwest, tokio, rayon, png, scraper, url, regex, serde, clap | see `native/Cargo.lock` | MIT / Apache-2.0 / ISC | only the sites being checked |

No telemetry or fixed remote endpoints exist in QualityLens code (searched `engines/`, `studio/`, `platform/`, `cli.js`, `utils/`, `src/`); the only hard-coded URL is the Googlebot user-agent string. Outbound traffic goes to the sites under test, their third-party resources and linked destinations. AI summaries are off unless `QL_AI_ENDPOINT` points to a local model server.

## Platforms

Verified: Windows 11 x64. The Rust engine builds for Linux, macOS and Windows in CI (`.github/workflows/qualitylens.yml`), but only Windows was exercised end to end. Playwright's WebKit is not Safari.
