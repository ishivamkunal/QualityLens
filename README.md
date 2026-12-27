# QualityLens

**Website quality assurance that runs on your own machine, or on your own
server.** One dashboard
checks any website for visual regressions, broken links and images, browser
errors, layout problems, page health, WCAG accessibility and Lighthouse
performance, then seals every result so you can prove it was not changed
afterwards.

No per-seat subscription, and no screenshots leaving a machine you control.

| | |
|---|---|
| **Eight checks, one run** | Visual comparison · links · images · browser errors · layout · health · accessibility (axe-core, WCAG 2.2) · Lighthouse |
| **Native engine** | A Rust engine (`qlens`) compares screenshots 7–8× faster than the JavaScript engine with 9× less memory, checks links 2× faster, and crawls a site to find its pages. Results are identical to the JavaScript engine, which remains the fallback. |
| **Calibrated visual comparison** | The pass/fail rule was measured on real pages: it caught 24 of 24 real edits where the usual 1 % threshold caught 7, with no false alarms ([how](modernization/08-visual-calibration.md)). Each change is boxed, numbered and reviewable with one key. |
| **Issues, with memory** | Findings group into issues ("broken link to x — 16 pages"); every run says what is **new, regressed, still open or fixed**; ignore, accept or ticket an issue once and it stays that way. |
| **Visual root cause** | Not just "pixels changed": "`.price` text $29 → $35", "`div.banner` inserted — everything below moved 67 px down". A change repeated across pages is one decision. Moving parts (clocks, carousels) are caught by a re-capture and named for masking; drag on a screenshot to mask them. |
| **Always on** | Monitors run a saved setup on a schedule and alert only when something is new or worse — in the app and as a Windows notification. Quality budgets (score, new issues, LCP, CLS…) fail a run. |
| **Proof you can hand over** | Every finished run is sealed: each file hashed (SHA-256) and chained to the previous run, optionally signed. One click exports a self-contained evidence pack. |
| **Desktop app** | An installer with its own window and a tray icon; nothing to set up, and nothing left running when you quit. Windows today; the Mac app builds in CI and is not released yet. |
| **In the browser, for a team** | The same app on your own domain, with sign-in, roles, workspaces and an activity log ([deploy/README.md](deploy/README.md)). |
| **CI-ready** | Every check is a CLI command that exits 1 on problems; `gate` enforces budgets, `pr-comment` writes the pull-request summary, and `export` writes JUnit, SARIF or CSV. |

---

## Get started

### Desktop app (Windows)

Run `QualityLens_<version>_x64-setup.exe`. It installs for your user only, with
no administrator rights, and includes Node.js plus a pinned headless Chromium
shell, so the first start works offline. Saved setups and run results live under
`%APPDATA%\com.qualitylens.desktop\` and survive uninstall; delete that folder
yourself if you want the data gone. The release workflow signs the installer
when a code-signing certificate is configured (see `RELEASE.md`); until then,
SmartScreen will warn on first run.

Build it yourself with `npm run desktop:build` (needs Rust and the Playwright
headless shell; the result is in `desktop/target/release/bundle/nsis/`).

### Desktop app (Mac)

The Mac app needs macOS 13.5 or later. On every push, GitHub builds it on an
Intel and an Apple silicon Mac, starts it, runs a scan and quits it. The Intel
check has passed; the Apple silicon one is still waiting for a machine. The app
is not signed by Apple, no person has tried it yet, and it is not published. On a Mac, `npm run desktop:build` makes the `.app` and
`.dmg`; `RELEASE.md` explains signing and notarisation. Until then, use it from
source.

### On your own domain

For a team that should only need a browser: a Linux server with Docker, a
domain and about ten minutes. See [deploy/README.md](deploy/README.md).

### From source

Requires Node.js 22.19 or later (Lighthouse 13.6 needs it). Rust is optional
(for the native engine).

```powershell
npm install
npx playwright install chromium
npm run native:install      # optional: builds the Rust engine; skipped if Rust is missing
npm run studio              # opens http://127.0.0.1:7891
```

`run.bat` does the same with a double-click.

## Using it

One dashboard, organised as **websites → runs → one run page with tabs**.
[NAVIGATION.md](NAVIGATION.md) walks through where everything is.

| Menu | What it is for |
|---|---|
| **Overview** | Every website you check, the ones that need attention first: last result, score, open issues, trend. Click a site to open its latest issues |
| **New scan** | Pages (paste, discover by crawling, or import a sitemap), screens, checks, comparison mode, fine-tuning |
| **Runs** | Every run, filterable by site. A running scan shows its progress here (and in the top-bar status chip) |
| **Monitors** | Scheduled runs of saved setups and their alerts |
| **Browser journeys · API tests** | Scripted flows and HTTP checks |
| **How it works · Settings** | How the score is calculated, engine status, CI commands, GitHub repository for tickets |

Each run has one page with the same header (site, time, score, result, a
switch to other runs of the site, its **History**) and these tabs:

| Tab | What it shows |
|---|---|
| **Summary** | Score per check, quality budgets, a page × screen heatmap, Core Web Vitals, screenshots, full reports, and the **evidence seal** with a downloadable evidence pack |
| **Issues** | Issues from every check, marked New / Regressed / Still open, with what was fixed since the last run. Triage with `i` ignore, `a` accept, `t` ticket. Visual changes: slider, onion skin, blink, side by side or difference; each region boxed and explained; `n`/`p` steps through them; approve one page or the same change on all pages |
| **Visual changes** | Every changed region as before/after tiles, with changes that repeat across pages grouped for one-click approval |
| **Accessibility** | WCAG issues grouped by rule with suggested fixes (including the nearest passing colours), the checks a person must do, and an overlay that outlines failing elements and draws the keyboard focus order |
| **Links** | What to fix first (broken links and links to test sites, with the pages they are on), then a map of how the pages connect |

A page's own view (**Page replay**: screenshots per screen, load timeline,
issues, console, and with Lighthouse the filmstrip and request waterfall)
opens from the Summary heatmap or an issue.

Press `Ctrl K` (or `/`) anywhere to jump to any site, run, issue or screen.
Light and dark themes follow the system; the button in the top bar switches.

**Ask your runs** (experimental, off by default): with a local model server
(for example Ollama) running, start QualityLens with `QL_ASK=1` and end a
search with `?` to ask a question about your results. Answers come with links
to the issues and never decide pass or fail.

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
node cli.js gate <run folder>         # exit 1 when the run broke its quality budgets
node cli.js pr-comment <run folder> --out comment.md   # then: gh pr comment --body-file comment.md
node cli.js export <run folder> --format junit --out results.xml     # test reports in any CI
node cli.js export <run folder> --format sarif --out results.sarif   # GitHub code scanning
node cli.js export <run folder> --format csv --out issues.csv        # spreadsheets
```

The same three files can be downloaded from the Summary tab of any run. In
JUnit, a check that could not run is an error, never a pass.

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
| `QL_AI_ENDPOINT`, `QL_AI_MODEL` | Ollama | Optional local model for “Ask” (Ctrl K, end with ?); `QL_AI_MODEL` if installed, else the first Qwen model. Never decides pass or fail |
| `QL_SAVED_CONFIGS_DIR` | `studio/saved-configs` | Where saved setups live (the desktop app uses its data folder so uninstalling keeps them) |

## Security and privacy

* Site passwords are passed to the browser in memory and are never written to
  disk, logs or reports.
* Lighthouse and link checks send credentials only to the site being tested,
  never to third-party hosts (tested).
* Each run has its own configuration folder, so two runs cannot read each
  other's settings.
* Capture browsers keep same-origin protection on. Turning it off, or making
  certificate errors fatal, is a per-run choice under *Fine-tuning*.
* The dashboard listens on 127.0.0.1 and rejects cross-site requests. The
  server edition is a separate, sealed setup: see `SECURITY.md`.

## Project layout

```
cli.js                 entry point (dashboard and CI commands)
studio/                server (platform-server.js, server.js) and the dashboard (app/)
engines/               scan runner, visual, link, image, console, layout, health, a11y, audit, report
native/                Rust engine (qlens)
desktop/               desktop app for Windows and Mac (Tauri)
server/                server edition: sign-in, roles, workspaces, egress filter
deploy/                Docker setup to run it on your own domain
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
