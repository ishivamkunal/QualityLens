# QualityLens 3.1.0 — release readiness

> The verdict and the owner actions below still hold for 3.1.0. What changed since
> is in [Round 3](#round-3-december-2026-310-mac-server-edition-honest-checks).

Date: 2026-12-04. Scope: the deep release check requested in
`CLAUDE-RELEASE-READINESS-PROMPT.md`, run against the uncommitted working
tree. Nothing was committed, pushed or tagged.

## Verdict

**NOT READY to publish.** The code is ready for a release candidate; the
release itself is blocked by things only the owner can do:

1. **No code-signing identity is configured.** The workflow is now correct,
   but until `SIGNING_MODE` and the Azure secrets exist every installer is
   unsigned.
2. **No clean-machine acceptance of a signed installer** (needs item 1).
3. **TERMS.md / PRIVACY.md are drafts** without legal review.

**Biggest remaining risk:** shipping an unsigned installer. SmartScreen and
Smart App Control block or warn on it, and the bundled `qlens.exe` and
`qualitylens-desktop.exe` would run unsigned on every customer machine.

## Findings

| ID | Severity | V/S | Area | Finding | Evidence | Status | Fix / next action |
|---|---|---|---|---|---|---|---|
| RR-01 | **Critical** | VERIFIED | Product integrity | Bot-detection evasion shipped in every process, contradicting SECURITY.md ("does not evade bot protection"), TERMS.md and the standing "no evasion" decision. `stealth-patch.js` forced `navigator.webdriver = false` and was injected into every child Node process via `NODE_OPTIONS` (`cli.js:11-20`, `studio/server.js:3-12`); `--disable-blink-features=AutomationControlled` in 4 engines; `webdriver` overrides in `sitemap.js:333`, `session-login.js:101`, `runtime-before.js:39`; a postinstall script patched BackstopJS. Present since the first commit (`fb8c746`); both earlier audits missed it. | `npm test` log printed `[stealth-patch] Playwright found, applying patch...` | **Fixed** | Removed all of it; honest identity (UA, client hints, site headers) kept. `tests/no-evasion.test.cjs` scans shipped code and checks `navigator.webdriver === true` in a real browser. Behaviour change: some bot-protected sites that loaded before may now be reported **not tested**, as the docs already promised. |
| RR-02 | High | VERIFIED | Packaging | The installer did **not** contain the bundled Chromium. `desktop-stage.cjs` writes `stage/browsers/`, but `tauri.conf.json` mapped only `app/` and `runtime/`; `target/release/` had no `browsers/`. Installs fell back to a ~270 MB download on first start, contradicting PRIVACY.md, INSTALL-AND-TEST.md and RELEASE.md acceptance step 3. The handoff's "Desktop bundles the pinned chromium_headless_shell" was not true. | `Get-ChildItem desktop\target\release` → `app, runtime` only | **Fixed** | Added `"stage/browsers/": "browsers/"`; release-config test asserts all three resource folders. Installer size rises (see below). THIRD_PARTY_NOTICES row updated; Chromium credits ship as `LICENSE.headless_shell`. |
| RR-03 | High | VERIFIED | Release / signing | Only the NSIS `setup.exe` was signed; `qualitylens-desktop.exe` and `qlens.exe` were packed unsigned and run unsigned after install. | `release.yml` signed `bundle/nsis/*.exe` after `tauri build` | **Fixed** | Build with `tauri build --no-bundle`, sign the app and `qlens.exe`, rebuild `qlens.exe.sha256`, `tauri bundle`, sign the installer, verify all three plus timestamps. |
| RR-04 | High | VERIFIED | Release / signing | All signing secrets (Azure IDs, PFX + password) were in **job-level** `env`, readable by `npm ci` lifecycle scripts of every dependency and by the build. | `release.yml` desktop job `env:` | **Fixed** | Secrets only on signing steps; test asserts no `secrets.` in job env. |
| RR-05 | High | VERIFIED | Release / signing | Azure path had no `azure/login` step; the artifact-signing action's documented OIDC flow logs in first, so the federated credential was never used. | Action README example (azure/artifact-signing-action) | **Fixed** | Added `azure/login@v2` with client/tenant/subscription IDs. Not executed: needs the owner's Azure account. |
| RR-06 | Medium | VERIFIED | Release / signing | Signing `qlens.exe` changes its hash, so the bundled `qlens.exe.sha256` would mismatch and the app would show "does not match its recorded checksum". | `studio/server.js:2396-2403` | **Fixed** | Workflow re-records the checksum after signing, before bundling. |
| RR-07 | Medium | VERIFIED | Upgrade | The identifier change `dev.` → `com.qualitylens.desktop` and the move of results out of the install folder left earlier users' setups and runs invisible after upgrade. | `main.rs` used only the new `app_data_dir` | **Fixed** | `migrate_legacy` copies old setups (never overwrites/deletes) and moves old install-folder runs once when the new folder is empty; logged to `server.log`. Rust unit test added. |
| RR-08 | Medium | VERIFIED | Security / SSRF | `/api/crawl` private-address guard checked only the hostname text. `localtest.me` (→127.0.0.1), `localhost.`, `[::ffff:127.0.0.1]` and `0.0.0.0` passed without `allowPrivate`. Requires the local user (Origin/Host checks block cross-site). | Live probe: `localtest.me` seed → 200 | **Fixed** | Checks mapped IPv6, `0.0.0.0/8`, `::`, and every DNS-resolved address. `tests/crawl-private.test.cjs` (QL-11 had no test before). Residual: DNS rebinding between check and crawl (TOCTOU), low. |
| RR-09 | Medium | VERIFIED | Secrets at rest | Session cookies are cleared only when a run completes; a crash or closed window left live cookies in `backstop_data/cookies.json`. | `server.js:2064-2068` only on normal completion | **Fixed** | Server clears stale cookies at startup. `tests/stale-cookies.test.cjs`. |
| RR-10 | Medium | VERIFIED | Tests | `audit-access.test.cjs` timed out (30 s) under full-suite load; passes alone in 17 s. The handoff's "80 pass, 1 skip" was in fact 80 pass, 1 cancelled. | first `npm test`: `cancelled 1` | **Fixed** | Timeout 120 s (two Lighthouse runs). |
| RR-11 | Low | VERIFIED | Versions | `native/Cargo.toml` was 0.1.0 while the rest is 3.0.0; `qlens --version` reported `qlens 0.1.0`. | `/api/engine` → `"version":"qlens 0.1.0"` | **Fixed** | 3.0.0 in Cargo.toml and Cargo.lock; version test added. |
| RR-12 | Low | VERIFIED | Docs | INSTALL-AND-TEST.md claimed a signed installer has no SmartScreen warning (contradicts RELEASE.md); codebase guide described the stealth patch; SECURITY.md had no concrete reporting route. | — | **Fixed** | Corrected. |
| RR-13 | Low | VERIFIED | Tests | The OpenSSL TLS test skips when `openssl` is not on PATH. | `validation-fixes.test.cjs:61` | **Fixed** | Also finds Git for Windows' bundled OpenSSL. No skips in this round. |
| RR-14 | Low | VERIFIED (not reproducible) | Dev tooling | The codebase guide said `run.bat` kills whatever listens on port 7891. The current `run.bat` kills nothing; the guide was stale. Separately, a taken port crashed the server with a raw `EADDRINUSE` stack. | `run.bat` read in full; second server on a used port | **Fixed** | Guide corrected; the server now prints "port N is already in use… set STUDIO_PORT" and exits 1. |
| RR-15 | Info | VERIFIED | Packaging | SBOMs in `sbom/` predated this round. | file dates | **Fixed** (3 of 4) | `qlens.cdx.json` and `desktop.cdx.json` regenerated with cargo-cyclonedx 0.5.10 (qlens now 3.0.0); `installer-npm.cdx.json` regenerated from the final stage by `validation/sbom-shipped.cjs`. `qualitylens-npm.cdx.json` left as is: `package-lock.json` is unchanged since it was made, and `cyclonedx-npm` is not installed here (no new packages). Chromium is listed in THIRD_PARTY_NOTICES, not in an SBOM: no tool here inventories a binary browser. |
| RR-16 | Medium | VERIFIED | UI / honesty | Live-run counters showed 0 in red and teal before anything was found; colour implied problems that did not exist. | live screen during a real scan | **Fixed** | Counts are ink; only a non-zero problem count takes a status colour. |
| RR-17 | Low | VERIFIED | Reports | Link, console and layout reports still used emoji and glyph icons (🔗 🐞 📐 ✗ ⚠ 🔴…), raw ISO dates, two dark-themed selects and, in the layout report, collapse arrows stacked in the page corner. | regenerated reports from run Random9128 | **Fixed** | Words and drawn chevrons, readable UTC dates, theme tokens, arrows anchored to their rows. |

Earlier fixes QL-01 … QL-11: their tests were re-run and pass (see below);
QL-11 had no test and now has one (RR-08). I did not re-derive each fix by hand.

## What I changed

- Removed evasion: `stealth-patch.js`, `scripts/patch-backstop-stealth.js`
  (deleted; copies in `%TEMP%\ql-removed-*.js`), `package.json` postinstall,
  `cli.js`, `studio/server.js`, `engines/audit/lighthouse-runner.js`,
  `engines/link/sitemap.js`, `engines/scan/page-scanner.js` (also exports
  `launchArgs`), `engines/visual/runtime/runtime-before.js`,
  `engines/visual/runtime/session-login.js`, `studio/config-generator.js`,
  `scripts/desktop-stage.cjs`, `QUALITYLENS_CODEBASE_GUIDE.md`.
- Release: `.github/workflows/release.yml`, new `scripts/sign-pfx.ps1`,
  `RELEASE.md`, `desktop/tauri.conf.json` (browsers resource),
  `native/Cargo.toml` + `native/Cargo.lock` (3.0.0), `THIRD_PARTY_NOTICES.md`.
- Desktop: `desktop/src/main.rs` (`migrate_legacy` + unit test).
- Security: `studio/server.js` (`isPrivateHost`, `resolvesPrivate`),
  `studio/platform-server.js` (stale cookie cleanup).
- Docs: `SECURITY.md`, `INSTALL-AND-TEST.md`.
- Tests added: `tests/no-evasion.test.cjs`, `tests/release-config.test.cjs`,
  `tests/crawl-private.test.cjs`, `tests/stale-cookies.test.cjs`; changed
  `tests/audit-access.test.cjs`, `tests/validation-fixes.test.cjs`.

### Round 2 (2026-12-05): redesign and development follow-ups

- **Redesign** (commit `6839fe3`): the dashboard, all reports, the evidence
  pack and the desktop splash use one system, "Measured Ledger" (see
  `DESIGN.md`, `PRODUCT.md`, `UI-ANALYSIS.md`). Geist and Geist Mono (SIL OFL)
  are bundled and embedded in reports.
- **Follow-ups this round:** RR-14 (port message, guide), RR-15 (SBOMs),
  RR-16 (live counters), RR-17 (link, console and layout report leftovers);
  ledger animation now starts visible (only a 4px rise animates).
- **Installer:** rebuilt from the final code, `QualityLens_3.0.0_x64-setup.exe`,
  146.3 MB, 2026-12-05 01:07.
- **Upgrade install on this machine** (silent `/S` over the earlier 3.0.0 dev
  build, old runs backed up first to `%LOCALAPPDATA%\QualityLens-runs-backup-20261205`):
  installer exit 0; app started; `/health` 3.0.0; new UI and fonts served;
  native `qlens 3.0.0`, checksum verified; bundled browser present, no
  download; migration logged "Moved earlier runs…" and all 1,318 files
  (project `my_website1`, 1 run) appear in
  `%APPDATA%\com.qualitylens.desktop\backstop_data`; no orphan processes after
  close. This is an upgrade on a developer machine, not the clean-VM
  acceptance, which still needs a signed build.
- **Real scan** through the live screen on
  `the-internet.herokuapp.com/broken_images` and `/status_codes`: live tiles,
  counts and log updated; verdict "9 findings to review. Images lost the
  most."; images found exactly the 2 known broken images (plus 1 missing alt);
  links found the 404 and 500 targets as broken.
- **Checks after round 2:** `npm test` 91/91; axe on 6 screens in light and
  dark: 0 violations.

### Round 3 (December 2026, 3.1.0): Mac, server edition, honest checks

**Defects found and fixed**

| ID | Severity | Finding | Fix |
|---|---|---|---|
| RR-18 | **Critical** | Installed copies had **no accessibility check**. `axe-core` was only there through a test tool, so the development checkout worked and the installer lacked it. The 3.0.0 installer has this defect. | Declared as a dependency (with `pngjs` and `pixelmatch`). Packaging now resolves every module the shipped code loads and stops if one is missing; a test checks the declarations. |
| RR-19 | **High** | When accessibility could not run at all, the run still ended normally with a score of 99 and only a line in the log. | No data is a failed check. The run names the check and the reason, the ledger says "Could not run", partial failures are counted, and JUnit reports an error. |
| RR-20 | Medium | `isPrivateAddress` in the dashboard judged look-alike names by their first characters. | Only whole addresses and `localhost` count; tests added. |
| RR-21 | Medium | Browser journeys in Firefox or WebKit failed with a raw stack trace when that browser was not installed. | The choice is disabled and says why. |
| RR-22 | Low | The crawl test could fail under load on a reused connection. | One connection per request. |

**New**

- **Server edition** (`server/`, `deploy/`): the app on your own domain with
  sign-in, three roles, workspaces and an activity log. See
  `deploy/README.md` for its limits.
- **Mac app**: shell, packaging, signing scripts and CI jobs.
- **Exports**: JUnit, SARIF and CSV.
- **Screens**: Links leads with what to fix; the page grid lists problems shared
  by nearly every page once; Settings is one ordered column.

**Checked on 27 December 2026**

- `npm test` parts: 157/157 unit and integration, 18/18 browser, 21/21
  comparison engine.
- Installer `QualityLens_3.1.0_x64-setup.exe` (146 MB, unsigned) installed over
  3.0.0: opens in 1.5 s, one window only, earlier results kept. The installed
  copy scanned a page with planted faults and found the broken link, broken
  image, script error and six accessibility problems.
- Server image, fresh start: self-check 14/14; sign-in, forced password change,
  people and activity work; private addresses are refused with the reason; a
  real scan of books.toscrape.com took 22 s with accessibility included; a
  viewer cannot scan or manage people; axe finds nothing on the pages checked.

**Not verified**

- **Mac app on Apple silicon:** it builds and signs for testing, but its start
  and scan check has not run, because GitHub had no machine free (run
  52143995193). On an Intel Mac the whole check passed in that run: start, a
  scan that found the planted broken link, quit and force quit with nothing left
  running.
- **Mac app for users:** nobody has tried it by hand, and signing with an Apple
  Developer ID and notarisation have never run. The release job builds for Apple
  silicon only.
- **Release workflow:** it has never run, because no version tag was pushed. The
  checks workflow has run: the test suite, the comparison engine in three
  browsers, packaging, and the server image with its self-check pass on GitHub.
- The server edition ran only on a developer machine under Docker Desktop with a
  local certificate: not on a public server, and not with a real domain.
- SBOMs in `sbom/` still describe 3.0.0. Regenerate them for the release.

## Tests and commands run

Baseline (before changes): 34 modified, 13 untracked, 0 deletions.

| Command | Before | After |
|---|---|---|
| `npm test` (run 1) | 81: 80 pass, **1 cancelled** (audit-access timeout) | 91: **91 pass**, 0 fail, 0 skip |
| `npm test` (run 2, flake check) | — | 91: **91 pass**, 0 fail, 0 skip |
| `npm run test:visual-engine` | — | 21/21 pass |
| `cargo test --release --manifest-path native/Cargo.toml` | 25/25 | 25/25 |
| `cargo test --manifest-path desktop/Cargo.toml` (after `npm run desktop:stage`) | `cargo check` failed: `stage\app` absent (expected after cleanup) | 1/1 (migration test) |
| Workflow YAML parse (`yaml` package) | — | both parse; desktop job 16 steps |
| `npm run native:install` | binary reported `qlens 0.1.0` | `qlens 3.0.0`, sha256 `290e1128…c50c3` |
| `npm run desktop:build` | 64 MB installer, no browser | `QualityLens_3.0.0_x64-setup.exe`, **146.2 MB**, `target/release/browsers` present |

**Live server probe** (`node cli.js studio`, `VQA_SKIP_OPEN=1`, port 0):
`/health`, `/`, `/app/js/main.js`, `/api/status`, `/api/templates`,
`/api/engine`, `/api/catalog` → 200; `/api/engine` checksum `verified`.
Refused: foreign Host 403, Host without port 403, foreign Origin POST 403,
`Sec-Fetch-Site: cross-site` 403, five traversal forms 403/404 (no content
leaked), private crawl seed 400, malformed JSON 400. Before RR-08:
`localtest.me` seed 200. Server stop → no orphan processes.

**Release exe, bundled browser only** (`PLAYWRIGHT_BROWSERS_PATH` = empty
temp folder): desktop and engine alive, `/health` 3.0.0, native `qlens 3.0.0`
checksum verified, empty cache still empty (no download), bundled Chromium
149.0.7827.55 renders a page with `navigator.webdriver === true`; after close,
no process from `target/release` left.

**Installed-mode simulation** (`QL_BACKSTOP_DATA_DIR` + `QL_SAVED_CONFIGS_DIR`
temp, bundled browser): visual + health + links on `https://example.com/`,
26 s; 47 files only in the temp folder; repository `backstop_data` untouched;
three report URLs under `/backstop_data/...` → 200; `cookies.json` = `[]`; no
`QL_SITE_HEADERS`/`SHIELD_PASS`/`Authorization: Basic` in any output. One
health finding, "No main heading (h1)", **checked and correct**: the current
example.com page has no heading element.

**Not run:** installing the NSIS installer on this machine (it would overwrite
your own installed copy and move its data), any signing (no identity), any
GitHub Actions run (no push allowed).

Cleanup: removed regenerated `desktop/stage` (627 MB), `native/target`
(468 MB), `desktop/target/debug` (2.5 GB), `forks/backstopjs/test-results`.
`desktop/target/release` kept, now holding the new installer. Tracked
deletions: exactly two, both intentional (RR-01).

## Human actions still required

| Owner action | Why it cannot be done here | Exact next step |
|---|---|---|
| Code-signing identity | Needs your identity validation and payment | Azure Artifact Signing (orgs: US/CA/EU/UK; individuals: US/CA only) or a CA OV certificate on hardware/cloud HSM. Then set repo secrets `AZURE_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_CERTIFICATE_PROFILE`, `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, a federated credential for this repo's tag refs, role "Artifact Signing Certificate Profile Signer", and variable `SIGNING_MODE=azure`. See `RELEASE.md`. |
| First signed tag run | Needs the above | Push `v3.1.0-rc.1`; confirm the three signatures verify in the job log. |
| Clean-machine acceptance | No clean VM here | Fresh Windows VM, no prior app data: RELEASE.md "Release-candidate acceptance" 1–7, plus: install offline once to prove the bundled browser (RR-02), and upgrade over a 3.0.0 dev build to prove migration (RR-07). |
| Mac signing identity | Needs an Apple Developer Program membership (99 USD a year) | See "Mac: Developer ID and notarisation" in `RELEASE.md`, then test the `.dmg` on a real Mac. |
| Server and domain | Needs a purchase and DNS access | Follow `deploy/README.md`; the self-check must pass on that server. |
| Legal review | Needs counsel | TERMS.md: licence grant scope, redistribution, liability cap, warranty disclaimer, governing law, refunds/support (deliberately blank). PRIVACY.md: "no telemetry" and data-location statements are true for this code; counsel should confirm wording for GDPR/UK GDPR controller status (you are not a processor of scan data). |
| Vulnerability intake | Repository setting | Enable GitHub private vulnerability reporting (Settings → Code security), which SECURITY.md now points to. |
| Updater | Needs your signing key and hosting decision | Not implemented. Not launch-blocking for a first release, but without it security fixes reach users only when they reinstall. Add Tauri's updater plugin with a key you generate and keep offline, and publish `latest.json` from the release job. |
| Pricing / buyers | No evidence here | Everything about willingness to pay so far is adjacent-market inference, not evidence. Run 5–10 buyer interviews before setting a price. |
| EN 301 549 watch | External event | No "V4.1.1 compliant" claim exists anywhere (checked). Re-check when the Official Journal citation appears. |
| SBOM refresh | Tool choice | Regenerate `sbom/*.cdx.json` for the release build (RR-15). |

## Definition of done

| Criterion | State |
|---|---|
| All JS, visual-engine and Rust suites pass, two consecutive `npm test` | ✅ 91/91 ×2, 21/21, 25/25, desktop 1/1 |
| App starts, answers key endpoints, rejects hostile requests, no orphans | ✅ dev server and release exe |
| No secret written to any artifact by a traced flow | ✅ for the flows traced (setups, run outputs, cookies at rest, evidence pack via existing test, child env via shield env only); evidence-signing key is read from env and never written |
| No untested page reported as passing or as a confirmed regression | ✅ by existing `health-gate`/`flake-check` tests (re-run, pass); not re-derived by hand |
| JS and Rust agree on classification and credential scoping | ✅ existing parity tests pass against the rebuilt 3.0.0 binary |
| Installed-mode data survives uninstall; report URLs stable | ✅ data outside install folder, URLs serve; ⚠ real uninstall/reinstall not executed here |
| Signing workflow: OIDC, RFC 3161, verification, checksums after signing, valid YAML | ✅ by construction and tests; ❌ never executed (no identity) |
| Docs contain no false claims | ✅ after fixes (RR-01, RR-02, RR-12) |
| Third-party licences and notices intact | ✅ MIT fork licence kept; Chromium credits shipped; SBOM refresh pending (RR-15) |
| 0 tracked deletions; generated artefacts cleaned | ⚠ 2 deliberate deletions (evasion code), artefacts cleaned |
| Every residual gap has an owner and next action | ✅ table above |
