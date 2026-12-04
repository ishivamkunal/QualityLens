# Prompt for Claude — final deep release-readiness round

**Date of handoff:** 2026-12-04
**Repository root:** `C:\Users\ishiv\Desktop\Automation\QualityLens`
**Objective:** I have already had one security/correctness audit and one commercial-readiness pass on QualityLens. Several defects were found and fixed, but the product is **not yet launch-ready**. Do **one focused, deep release check** and make it ready for launch in every sense. Target perfection: where something genuinely cannot be perfected here (for example, a code-signing certificate I must buy, or legal review I must commission), do not fake it — implement everything you can, and report the exact residual risk, its owner, and the precise step I must take.

You are allowed to change code, add tests, add missing features, rewrite docs and edit CI. You are **not** allowed to hand-wave.

---

## 0. Ground rules (read first)

1. **Preserve my work.** The working tree already contains uncommitted source changes and several untracked files from previous rounds. Treat all of them as mine. Do not revert, overwrite, or "tidy" them without a concrete reason and an explicit note in your report. `git status --short` at handoff shows these modifications plus untracked docs/tests.
2. **No git operations that publish.** Do not commit, push, create tags, or open PRs unless I explicitly ask in a later message. Work in the existing working tree.
3. **No package installation sprees.** Do not run `npm install <new package>` or `npx <arbitrary package>`. Use what is in `package.json`. `cargo test`/`cargo build` must use `"$env:USERPROFILE\.cargo\bin\cargo.exe"` because `cargo` is not on PATH in this shell.
4. **No real credentials, no active security scans.** Tests use local throwaway servers and generated passwords only. Never enter real credentials. Do not run ZAP active scans or load tests. Allowed test targets: localhost, `example.com`, `the-internet.herokuapp.com`, `books.toscrape.com`.
5. **Evidence for every claim.** Use `file:line`, the exact trigger/state, what happened, what should happen, and the test or command that proves it. Mark findings `VERIFIED` (reproduced/traced conclusively) or `SUSPECTED`. Never write "consider adding tests" or generic advice; name the test you add.
6. **Do not relicense third-party code.** Keep the MIT licence on the vendored BackstopJS fork, the notices in `THIRD_PARTY_NOTICES.md`, and the licences for Playwright/Chromium, Lighthouse, axe-core, ExcelJS, Qwen weights, etc. Do not propose relicensing the fork.
7. **Do not undo the space cleanup.** `models/` (4 GB), `node_modules/`, `backstop_data/`, `qualitylens-data/`, `desktop/target/release/`, `bin/qlens.exe` and all committed `validation/out/*.json` are intentional. Ignored build/test artefacts (`desktop/target/debug`, `desktop/stage`, `native/target`, `validation/out/shots`, `forks/backstopjs/test-results`) were deliberately removed; if you regenerate them for verification, remove them again before finishing.

---

## 1. Product and architecture context

QualityLens is a local-first website QA tool: a Tauri Windows shell starts a Node server bound to `127.0.0.1`; the dashboard is in `studio/app/`; engines live in `engines/` (scan, link, image, console, layout, health, a11y, audit, visual/BackstopJS fork); `native/` (`qlens.exe`, Rust) provides faster links/crawl/diff/evidence; `platform/` is the isolated v3 workspace preview; `utils/browser-profile.js` owns one browser identity and host-scoped site headers.

Decisions already made — do not re-argue them:

- BackstopJS stays in JS; only compute-heavy parts are in Rust.
- No bot-detection evasion. The supported route for protected sites is an owner allowlist header. A Googlebot-UA retry exists in `validator.js` and `links.rs` and was reviewed; it is now credential-free.
- Hosted mode is a control-plane preview only and intentionally refuses target execution.
- `QL_ASK=1` and `QL_AI_ALLOW_REMOTE=1` are opt-in; no telemetry exists.

---

## 2. Work already completed — verify, do not repeat blindly

### Security/correctness fixes (audit IDs QL-01…QL-11)

| ID | Fix already applied | Where |
|---|---|---|
| QL-01 | Sitemap basic auth scoped to the original **origin**; rebuilt per hop; stripped before TLS-lenient retry and Googlebot retry. | `engines/link/sitemap.js` |
| QL-02 | Rust link engine scopes `Authorization`/site headers to the original origin; crawler-UA retry is credential-free; JS and Rust agree. | `native/src/links.rs`, `engines/link/validator.js` |
| QL-03 | URL userinfo stripped at ingestion and before saving setups; `sanitizeFormDataUrls` exported. | `studio/config-generator.js`, `studio/server.js` |
| QL-04 | Inner login uses the entered username, not `process.argv[2]`. | `engines/visual/runtime/session-login.js` |
| QL-05 | New `untested` health verdict for bot-walled/guarded pages; fails CLI gate, counts as critical finding, scores 0. | `engines/scan/page-scanner.js`, `engines/health/health-reporter.js`, `cli.js`, `engines/report/insights.js` |
| QL-06 | Partial visual capture chunks set `failure`, are recorded in `run-summary.json`, suppress budgets. | `studio/server.js` |
| QL-07 | LHR `configSettings.extraHeaders` stripped before persistence/HTML embedding. | `engines/audit/lighthouse-runner.js` |
| QL-08 | Missing flake retries recorded as `stable:null` / `status:'unknown'`. | `studio/server.js`, `engines/report/insights.js`, findings view |
| QL-09 | Baseline `.versions` pruned to newest 5 (configurable). | `forks/backstopjs/core/qualitylens/baselines.js` |
| QL-10 | Flaky native-crawl and stabiliser tests stabilised. | `tests/native.test.cjs`, `tests/capture-stabilizers.test.cjs` |
| QL-11 | `/api/crawl` requires explicit `allowPrivate` for private/loopback/link-local seeds; dashboard sends it only on explicit user discovery. | `studio/server.js`, `studio/app/js/views/launch.js` |

Tests added: `tests/credential-scope.test.cjs`, `tests/secret-persistence.test.cjs`, `tests/health-gate.test.cjs`, `tests/flake-check.test.cjs`, `tests/audit-secrets.test.cjs`, `tests/data-location.test.cjs`.

### Commercial-readiness work already applied

- `QL_BACKSTOP_DATA_DIR` in `src/utils/project-paths.js`; installed copies set it to `%APPDATA%\com.qualitylens.desktop\backstop_data`. `toServeUrl` keeps stable `/backstop_data/` URLs. Consumers updated in `cli.js`, `page-scanner.js`, `runtime-before.js`, `lighthouse-runner.js`, `config-generator.js`.
- Desktop bundles the pinned `chromium_headless_shell` revision from the Playwright cache; `desktop/src/main.rs` sets `PLAYWRIGHT_BROWSERS_PATH`; fallback download uses `--only-shell`; probe accepts the shell.
- App identifier changed from `dev.qualitylens.desktop` to `com.qualitylens.desktop`.
- `.github/workflows/release.yml` builds native engines + Windows installer, supports **Azure Artifact Signing** via OIDC (`SIGNING_MODE=azure`) and a clearly-labelled legacy PFX path (test/internal certs only), timestamps and verifies the signature, and publishes a draft release with `SHA256SUMS`. `.github/workflows/qualitylens.yml` adds visual-engine tests and a staging check.
- Added `SECURITY.md`, `PRIVACY.md`, `TERMS.md` (draft for counsel), `RELEASE.md`; README/INSTALL/settings updated. These are staged into the installer.

### Verification already done (you must re-run, not trust)

- `npm test`: 81 tests, 80 pass, 1 pre-existing skip (OpenSSL missing for one TLS test).
- `npm run test:visual-engine`: 21/21 pass.
- `cargo test --release --manifest-path native/Cargo.toml`: 25/25 pass.
- `cargo check --manifest-path desktop/Cargo.toml`: passed.
- `npm run desktop:stage`: bundled `chromium_headless_shell-1228`, docs staged.
- Installed-mode simulation with `QL_BACKSTOP_DATA_DIR` succeeded: scan results written only to app data, report URLs served, no leak into repo.
- Original credential-leak reproductions now clean (same-host/different-port included).
- Workflow YAML parses; JS syntax checks pass; 0 tracked deletions.

---

## 3. Known open items — close or report each

| Item | Status | Your job |
|---|---|---|
| Code signing | Prepared, **not configured** (no certificate/secrets) | Verify workflow correctness; do not pretend it is signed. Report exactly what I must configure. |
| Clean-machine signed-installer acceptance | Not done | If feasible locally, build and install the NSIS installer; otherwise document the exact acceptance checklist and why it could not run here. |
| Legal review of `TERMS.md` / `PRIVACY.md` | Draft only | Flag every claim that needs counsel; do not invent policy. |
| Buyer/WTP research | Only adjacent-market inference | Do not invent pricing. Report what is evidence vs inference. |
| EN 301 549 V4.1.1 OJ citation | Not cited as of 2026-12-02 | Ensure no "compliant with V4.1.1" claim exists anywhere. |
| OpenSSL TLS test skip | Pre-existing skip | Investigate whether it can run without installing packages; otherwise document residual risk. |
| Updater | Not implemented | Decide whether launch requires one; if you add one, use Tauri's supported mechanism and do not break signing. |

---

## 4. Your mandate — four phases

### Phase A — Establish the truth (before changing anything)

1. Run `git status --short`, `git diff --stat`, and list untracked files. Record the baseline.
2. Re-run **all** suites: `npm test`, `npm run test:visual-engine`, native `cargo test`, `cargo check` for desktop. Run `npm test` **twice** to expose flakes. Use the absolute cargo path.
3. Start the app (`node cli.js studio` with `VQA_SKIP_OPEN=1`) and probe: `/health`, `/`, `/app/js/main.js`, `/api/status`, `/api/templates`, `/api/engine`, `/api/catalog`; verify bad Host, bad Origin, traversal and private `/api/crawl` seed are rejected. Stop the server cleanly; confirm no orphan `node`/`chromium` processes.
4. Verify `bin/qlens.exe.sha256` matches the binary and `/api/engine` reports `checksum: verified`.
5. Read `RELEASE.md`, `SECURITY.md`, `PRIVACY.md`, `TERMS.md`, both workflows, `INSTALL-AND-TEST.md`, `README.md` for contradictions, stale claims, or instructions that cannot work.

### Phase B — Close gaps (in priority order)

Work top-down; do not skip a level because a lower one is more fun.

1. **Security & privacy.** Re-trace every secret end to end: basic-auth passwords, inner-login credentials, site headers, session cookies, `QL_EVIDENCE_KEY`, model endpoint. Check setups, logs, reports, run folders, evidence-pack HTML, evidence zips, SSE events and child-process environments. Re-check Host/Origin/CSRF, path traversal in `/backstop_data/` and `/app/`, unvalidated JSON bodies, argument injection, SSRF via sitemap/crawl/monitors, and the opt-in LLM egress path. Add or fix tests for anything you change.
2. **Correctness of verdicts.** Hunt false positives/negatives in link classification, health grading (`untested` vs `needs-review` vs `down`), visual diff/flake handling, axe counts, timeouts/retries/redirects/concurrency/partial failures, and JS↔Rust parity. A page that was not tested must never be reported as passing or as a confirmed regression. Add parity fixtures where they are missing.
3. **Reliability.** Desktop startup/shutdown, port races, orphaned node/Chromium processes, first-run browser download failure, long runs, disk growth, data-dir relocation, uninstall/reinstall survival, stale cookies, backup/restore of baselines. Add tests or explicit acceptance steps.
4. **Release engineering.** Make the signing workflow actually correct for modern certificates: OIDC, correct secrets, timestamp, verification, checksum generation **after** signing, artifact contents, version alignment across `package.json`, `desktop/Cargo.toml`, `native/Cargo.toml`, `desktop/tauri.conf.json`. Confirm no stale `dev.qualitylens.desktop` or install-folder data-location wording remains anywhere user-visible.
5. **Open-source/commercial packaging.** Verify `LICENSE`, `THIRD_PARTY_NOTICES.md`, SBOMs, staged docs, trademark guidance, CLA/DCO decision, `SECURITY.md` reporting path. Do not claim compliance certification. Add missing `CONTRIBUTING.md`/trademark policy only if they close a real gap.
6. **Launch-blocking features only.** Evaluate the researched opportunities below and implement only those that are genuinely blocking launch or are low-risk/high-value; list the rest in the report rather than building everything.

Researched opportunities (from the 2026-12-02 pass): (1) Windows-native authenticated staging vault + scan receipt — strongest wedge, medium effort; (2) read-only MCP server + compact CLI — you already have `scripts/qualitylens-mcp.cjs`, expand tools but keep them read-only; (3) compliance evidence pack mapped to WCAG 2.2/EN 301 549/EAA, sold as *evidence toward conformance*, never certification; (4) deterministic-first offline diff triage (pixels decide, local model only explains); (5) environment fingerprint / baseline provenance; (6) manual-test backlog from axe `incomplete`; (7) SARIF + in-toto/SHA-256 attestation export; (8) offline evidence viewer with local hash verification; (9) design-token drift gate; (10) Rust quick preflight; (11) pinned browser matrix with per-engine baselines; (12) baseline approval with named owners. Do **not** build bot evasion, hosted execution/cloud re-render, a generic QA dashboard, an accessibility overlay/widget, AI that silently filters diffs or auto-approves baselines, or cloud-LLM-by-default Ask.

### Phase C — Prove it

- Every change gets a test or an explicit, reproducible manual check.
- Re-run all suites after your changes, including the duplicate `npm test` flake check.
- Re-run the installed-mode simulation with `QL_BACKSTOP_DATA_DIR` and a temp `PLAYWRIGHT_BROWSERS_PATH`; confirm results land in app data and report URLs still serve.
- Re-verify no tracked deletions, no orphan processes, and that regenerated ignored artefacts were cleaned again.
- If you add a feature, prove it with a test and document its opt-in/default state and any new data egress.

---

## 5. Definition of done

Do not report "ready" unless all of these are true:

- [ ] All JavaScript, visual-engine and Rust suites pass (two consecutive `npm test` runs).
- [ ] App starts, responds on all key endpoints, rejects hostile requests, and shuts down without orphan processes.
- [ ] No secret is written to any artifact by any traced flow.
- [ ] No page that was not tested can be reported as passing or as a confirmed regression.
- [ ] JS and Rust engines agree on classification and credential scoping.
- [ ] Installed-mode data location survives uninstall; report URLs are stable.
- [ ] Signing workflow: OIDC or documented hardware path, RFC 3161 timestamp, verification, checksums after signing, valid YAML.
- [ ] Docs contain no false claims (signing, compliance, data location, telemetry, model egress).
- [ ] Third-party licences and notices intact; no relicensing.
- [ ] `git status --short` shows 0 tracked deletions; generated artefacts cleaned.
- [ ] Every residual gap has an owner, a reason it cannot be closed here, and the exact next action for me.

---

## 6. Deliverables

1. The code/test/docs/CI changes in the working tree.
2. A new root-level **`RELEASE-READINESS.md`** containing:
   - a table `ID | Severity | VERIFIED/SUSPECTED | Area | Finding | Evidence | Status | Fix/Next action`;
   - a section "What I changed" with file paths;
   - a section "Tests and commands run" with exact commands and results;
   - a section "Human actions still required" (certificate, legal, store account, pricing/buyer validation, EN citation watch);
   - an honest final verdict: **READY / NOT READY**, plus the single biggest remaining risk.
3. A short final chat summary: verdict, what you changed, what you could not change, and the top three things I must do next.

---

## 7. Working style

Be skeptical, precise and economical. Prefer small, correct changes over rewrites. Do not add features to look productive; add them only when they close a named gap. If you disagree with a previous fix, prove it with a reproduction and replace it rather than layering on a workaround. If something cannot be made perfect, say so plainly — an honest "NOT READY, here is the exact blocker" is far more useful than a false green light.
