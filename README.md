# QualityLens

**Website quality assurance that runs on your own machine.** One dashboard
checks any website for visual regressions, broken links and images, browser
errors, layout problems, page health, WCAG accessibility and Lighthouse
performance, then seals every result so you can prove it was not changed
afterwards.

No hosted service, no per-seat subscription, no screenshots leaving your
computer.

| | |
|---|---|
| **Eight checks, one run** | Visual comparison · links · images · browser errors · layout · health · accessibility (axe-core, WCAG 2.2) · Lighthouse |
| **Native engine** | A Rust engine (`qlens`) compares screenshots 7–8× faster than the JavaScript engine with 9× less memory, checks links 2× faster, and crawls a site to find its pages. Results are identical to the JavaScript engine, which remains the fallback. |
| **Calibrated visual comparison** | The pass/fail rule was measured on real pages: it caught 24 of 24 real edits where the usual 1 % threshold caught 7, with no false alarms ([how](modernization/08-visual-calibration.md)). Each change is boxed, numbered and reviewable with one key. |
| **Tamper-evident results** | Every finished run is sealed: each file hashed (SHA-256) and chained to the previous run, optionally signed. Any later edit is named, in the app and in CI. |
| **Desktop app** | A Windows installer with its own window; nothing to set up, and nothing left running when you close it. |
| **CI-ready** | Every check is a CLI command that exits 1 on problems. |

---

## Get started

### Desktop app (Windows)

Run `QualityLens_<version>_x64-setup.exe` (about 64 MB). It installs for your
user only, with no administrator rights, and includes its own Node.js. The first
start downloads the browser engine once (about 150 MB). Saved setups live in
`%APPDATA%\dev.qualitylens.desktop\saved-configs` and run results stay in the
install folder; uninstalling keeps both. The installer is not code-signed yet,
so Windows SmartScreen asks for confirmation on first run.

Build it yourself with `npm run desktop:build` (needs Rust; the result is in
`desktop/target/release/bundle/nsis/`).

### From source

Requires Node.js 20 or later. Rust is optional (for the native engine).

```powershell
npm install
npx playwright install chromium
npm run native:install      # optional: builds the Rust engine; skipped if Rust is missing
npm run studio              # opens http://127.0.0.1:7891
```

`run.bat` does the same with a double-click.

## Using it

Everything is in the left menu of one dashboard.

| Menu | What it is for |
|---|---|
| **Overview** | Quality score, trend and the latest findings across all sites |
| **New scan** | Pages (paste, discover by crawling, or import a sitemap), screens, checks, comparison mode, fine-tuning |
| **Live** | Each page and screen as it is checked, with a stop button that keeps finished reports |
| **Findings** | Every problem from every check in one list; filter, search, `j`/`k` to move. Visual changes open a full-length before/after slider with each changed region boxed; `n`/`p` steps through them |
| **Accessibility** | WCAG issues grouped by rule, with the elements affected |
| **Site map** | The pages and links of a run as a graph, coloured by health |
| **Runs** | History; each run shows its score, engines, screenshots, reports and **Evidence** (seal status) |
| **Browser journeys · API tests** | Scripted flows and HTTP checks |
| **How it works · Settings** | How the score is calculated, engine status, CI commands |

### Comparison modes

* **Baseline** — the first run records how each page should look; later runs
  are compared with it. Approve a change to make it the new baseline.
* **Cross-environment** — compare two sites page by page (staging against
  production, or one site against another) in a single run.

Screenshot comparison is **Strict** by default (any real change fails). Choose
**Tolerant** under *Fine-tuning* when the baseline was captured on another
machine: font-rendering noise then passes, while content, layout and missing
elements still fail.

## In CI

Each command reads the run configuration (`runtime-config.json`, or the run
folder named by `QL_RUNTIME_DIR`) and exits 1 when it finds problems.

```powershell
node cli.js scan       # visit every page and screen once
node cli.js links      # broken links and environment leaks
node cli.js images     # broken images
node cli.js console    # browser errors
node cli.js a11y       # WCAG accessibility
node cli.js health     # pages up and sane
node cli.js audit      # Lighthouse
qlens verify backstop_data/projects/<site>/runs/<run>   # evidence untouched
```

`.github/workflows/qualitylens.yml` builds the native engine on Windows, Linux
and macOS and runs the test suite. Pushing a `v*` tag runs
`.github/workflows/release.yml`, which drafts a release with the native engine
for each platform and a `SHA256SUMS` file.

## The native engine

`qlens` is optional and is used automatically when present.

```powershell
npm run native:install                 # build (if needed), copy to bin/, record a checksum
npm run native:install -- --check      # verify the installed binary
npm run native:install -- --from qlens.exe --sha256 <hash>   # install a release download
```

| Command | Purpose |
|---|---|
| `qlens diff` / `diff-batch` | Screenshot comparison with changed regions and anti-aliasing detection |
| `qlens links` | Link validation with per-host politeness and credential scoping |
| `qlens crawl` | Page discovery (robots.txt, sitemaps, scope rules, private-network guard) |
| `qlens seal` / `verify` | Run evidence |

Set `QL_NATIVE=off` to use the JavaScript engines only, or `QL_NATIVE_BIN` to
point at a specific binary. Benchmarks: `npm run bench:diff`,
`npm run bench:links`, `npm run bench:aa`.

## Evidence

When a run finishes, `evidence.json` in its folder records the SHA-256 of
every file, a root hash over them, and a chain value linking it to the
previous run of the same site. The run page shows **Intact** or names each
changed, missing or added file.

* Without a key, an edit shows up unless someone re-seals that run *and*
  every later one.
* Set `QL_EVIDENCE_KEY` (kept outside the project, for example in your CI
  secrets) and seals are also signed: without the key, a valid re-seal
  cannot be made.

## Configuration

Copy `.env.example` to `.env`.

| Variable | Default | Meaning |
|---|---|---|
| `STUDIO_PORT` | `7891` | Dashboard port (`0` picks a free one) |
| `QUALITYLENS_MODE` | `local` | `hosted` enables the authenticated control-plane preview (target execution stays off) |
| `QL_NATIVE` | `auto` | `on` requires the native engine, `off` disables it |
| `QL_NATIVE_BIN` | — | Path to a `qlens` binary |
| `QL_EVIDENCE_KEY` | — | Signs run evidence |
| `QA_AUDIT_AUTH_MODE` | `scoped` | Lighthouse sends site credentials only to the site's own origin; `all-origins` opts out |
| `QL_AI_ENDPOINT`, `QL_AI_MODEL` | Ollama | Optional local model that summarises findings; it never decides pass or fail |

## Security and privacy

* Site passwords are passed to the browser in memory and are never written to
  disk, logs or reports.
* Lighthouse and link checks send credentials only to the site being tested,
  never to third-party hosts (tested).
* Each run has its own configuration folder, so two runs cannot read each
  other's settings.
* Capture browsers keep same-origin protection on. Turning it off, or making
  certificate errors fatal, is a per-run choice under *Fine-tuning*.
* The dashboard listens on 127.0.0.1 and rejects cross-site requests.

## Project layout

```
cli.js                 entry point (dashboard and CI commands)
studio/                server (platform-server.js, server.js) and the dashboard (app/)
engines/               scan runner, visual, link, image, console, layout, health, a11y, audit, report
native/                Rust engine (qlens)
desktop/               Windows desktop app (Tauri)
forks/backstopjs/      vendored BackstopJS fork (MIT), see its QUALITYLENS.md
platform/              backend for Browser journeys and API tests (/api/v3)
tests/, bench/         test suite and benchmarks
modernization/         audit, decisions, plan, validation and calibration records
backstop_data/         your runs (not in git)
```

## Development

```powershell
npm test                    # unit and integration tests (Node, Chromium)
npm run test:visual-engine  # BackstopJS fork tests
npm run native:test         # Rust tests
```

How the system was audited, modernised and measured is recorded in
[`modernization/`](modernization/README.md). The
[Codebase Guide](QUALITYLENS_CODEBASE_GUIDE.md) is a beginner-friendly walk
through JavaScript and the engines.

## Licence

MIT, see [LICENSE](LICENSE). Third-party components keep their own licences,
listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
