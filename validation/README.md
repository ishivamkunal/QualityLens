# Validation

Evidence that QualityLens is correct and useful, measured against answers
known in advance. The report is `modernization/10-evidence-report.md`; every
number in it comes from a file in `validation/out/` written by a script here.

Nothing here is invented ground truth. Pages are real public sites (and the
owner's site, biharunpacked.com); faults are scripted mutations applied to
those real pages, so each case has a known answer; accessibility truth is the
W3C ACT test-case suite and the W3C "BAD" demo's published failure list.

| Script | Measures | Output |
|---|---|---|
| `fault-injection.cjs` | Visual pass/fail, root-cause location and wording, grouping: 10 mutation kinds × 14 real pages, plus the same change across many pages | `fault-injection*.json` |
| `floor-sweep.cjs <json> <shots>` | Re-compares saved screenshots under candidate absolute pixel floors (no recapture) | `floor-sweep-*.json` |
| `repeat-and-flake.cjs` | False alarms from 20 repeat captures of 10 unchanged pages; flake detection on pages that move by design or carry an injected clock | `repeat-and-flake*.json` |
| `wayback.cjs` | Real deploy pairs from the Internet Archive: does the product flag snapshots that differ and pass identical ones? | `wayback.json` |
| `links.cjs` | Link classification vs. status codes served by real endpoints, and vs. lychee | `links.json` |
| `a11y.cjs` | axe (as the product runs it) and pa11y/HTML_CodeSniffer on 701 W3C ACT test cases and the W3C BAD demo | `a11y.json`, `a11y-bad.json` |
| `lighthouse.cjs` | The product's Lighthouse scores vs. Lighthouse CI on the same pages | `lighthouse.json` |
| `stress.cjs` | Login-gated page (local fixture), SPA, cookie wall, A/B test, 500+ page crawl; time and memory | `stress.json` |
| `ask-eval.cjs` | "Ask your runs" answers graded against values computed from the same data | `ask-eval*.json` |
| `app-a11y.cjs` | The dashboard's own accessibility: axe on every screen, keyboard-only reachability and visible focus | `app-a11y.json` |
| `sbom-shipped.cjs` | CycloneDX SBOM of the npm packages the installer really ships | `sbom/installer-npm.cdx.json` |
| `report.cjs` | Turns `out/*.json` into the tables in the evidence report | stdout |
| `scrub.cjs` | Makes paths repository-relative and drops host names in `out/*.json` before committing | in place |

`lib/capture.cjs` captures exactly as the product does (its `preparePage`
stabiliser, its element map, its native comparison engine and the shipped
"strict" profile), so the harness measures the product, not a reimplementation.

## Running

Prerequisites: `npm install`, the native engine (`npm run native:install`),
Chrome, and the comparison tools in `validation/.tools`:

```powershell
cd validation/.tools; $env:PUPPETEER_SKIP_DOWNLOAD='1'; npm install pa11y@8 @lhci/cli@0.14 @cyclonedx/cyclonedx-npm
```

```powershell
cargo install lychee cargo-audit cargo-deny cargo-cyclonedx
```

Results in `out/*.json` are committed as evidence (run `scrub.cjs` first);
screenshots (`out/shots/`) and logs are not.

Then run each script with `node validation/<script>`; `stress.cjs`,
`ask-eval.cjs` and `app-a11y.cjs` need the dashboard running on port 7894.
Expect about 90 minutes for `fault-injection.cjs` and 60 for
`repeat-and-flake.cjs` on a laptop. Results depend on the live sites: rerun
both the "before" and "after" sides together when comparing.

## Limits

One machine (Windows 11, i7-10750H); no second machine. No paid tools
(Percy, Applitools). No Chrome UX Report field data (the keyless PageSpeed
Insights API returned no quota). No escaped-bug history. See the report.
