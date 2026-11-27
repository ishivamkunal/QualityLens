# 11. Threat model (STRIDE)

Date 2026-11-27. Scope: the QualityLens local server (`studio/`), the engines
it runs (Playwright browsers, Lighthouse, BackstopJS fork, `qlens`), the
desktop shell (`desktop/`), the data folder (`backstop_data/`), and the local
model integration. Hosted mode is out of scope except where noted: it already
refuses target execution.

## Assets

| Asset | Where | Why it matters |
|---|---|---|
| Site credentials (Basic auth, entry-gate logins) | request body → child env vars | Access to protected staging/production |
| Session cookies captured after login | `backstop_data/cookies.json` | Same as credentials while valid |
| Run evidence | run folders, `evidence.json` | Basis for decisions and client reports |
| Baselines | `projects/<site>/reference` | Approving a bad baseline hides regressions |
| Triage, masks, budgets, monitors | JSON beside the runs | Can silence real problems |
| The user's machine | browsers and engines run as the user | Code execution surface |

## Trust boundaries

1. Browser tab ↔ local server (`127.0.0.1:<port>`): any website the user visits is on the other side of this boundary.
2. Local server ↔ websites under test: QualityLens loads arbitrary third-party pages in real browsers.
3. Local server ↔ local model endpoint (Ollama).
4. Desktop shell ↔ server process (job object, HTTP).
5. Files on disk ↔ anything else on the machine.

## Threats and controls

Each row says what stops the threat today and how that was checked. "Probe"
means an HTTP request sent to the running server on 2026-11-27.

| STRIDE | Threat | Control | Evidence | Residual risk |
|---|---|---|---|---|
| **S**poofing | A website the user visits drives the local API (cross-site request forgery) | Host allow-list, Origin check, `Sec-Fetch-Site: cross-site` refused | Probe: POST with `Origin: https://evil.example` → 403; with `Sec-Fetch-Site: cross-site` → 403; `/api/v3` POST cross-site → 403 | A malicious local process can still call the API (same user); accepted for a local tool |
| **S** | DNS rebinding (attacker hostname resolving to 127.0.0.1) | Host header must be localhost/127.0.0.1 with the right port | Probe: `Host: attacker.example:7894` → 403 | — |
| **S** | Credentials sent to the wrong origin by Lighthouse | Origin-scoped by default (`authMode: scoped`) | `tests/audit-gate.test.cjs` (third-party server receives no Authorization) | Opt-in `all-origins` re-opens it; documented |
| **T**ampering | Run results edited after the fact | SHA-256 seal per run, chained; optional HMAC with `QL_EVIDENCE_KEY` | `tests/evidence.test.cjs`; manual edit detected in app and `qlens verify` | Without a key, re-sealing every later run defeats the chain; with a key it cannot be forged |
| **T** | A forged or stale baseline approval | Approval checks both image hashes against the run's review manifest; previous baseline versioned | `tests/approve.test.cjs`; stale request refused in practice | Anyone who can use the dashboard can approve; there are no user roles in local mode |
| **T** | Masks or triage silently hiding real problems | Masks are listed per site; triaged issues stay visible behind a toggle and are counted | UI | Nothing stops a careless mask; audit trail is the JSON file only |
| **T** | Path traversal through static or run routes | Resolved path must stay under the served root; slugs and run ids are pattern-checked | Probe: `/backstop_data/../package.json` → 404; `..%2f` → 403; run-id traversal → 404; `/app/..%2fserver.js` → 404 | — |
| **R**epudiation | "That result was never produced" / "the report was changed" | Seal records time, file hashes and chain; evidence pack embeds them | Evidence pack shows seal and verification steps | Local clock is trusted; no third-party timestamp |
| **I**nformation disclosure | Passwords written to disk | Credentials go to children as env vars; saved setups strip passwords | `validation/stress.cjs` greps every run file and log for the test password (see `10-evidence-report.md`) | — |
| **I** | Session cookies at rest | `backstop_data/cookies.json` is emptied (`[]`) when a run ends (`studio/server.js`, fixed in this study) | File was 2 bytes after the stress run | During a run the captured session is on disk in plain text, readable by any local process; encrypting it with the OS keystore would close that window |
| **I** | Link checker sending credentials to a host whose certificate failed | The retry without certificate checks drops `Authorization`; `--strict-tls` / `strictTls` refuses the retry entirely (JS and Rust engines, fixed in this study) | Semgrep finding; `tests/validation-fixes.test.cjs` (self-signed server receives no Authorization; strict mode completes no request); `native/src/links.rs` test `credentials_never_ride_an_unverified_connection` | Without `--strict-tls`, a link on a host with a bad certificate is still fetched (anonymously), as preview origins need |
| **I** | Server reachable from the network | Listens on 127.0.0.1 only in local mode | `netstat`: `127.0.0.1:7894` only | Hosted mode binds wider on purpose (authenticated, execution off) |
| **I** | Page content reaching the local model (prompt injection) | Model answers are shown as escaped text; links only to issues that exist in the index; the model never changes results | `tests/assist.test.cjs` (unknown ids dropped) | A page could make the model say something misleading in prose; the UI labels answers as model output |
| **I** | Remote model endpoint leaking results | Non-local endpoints refused unless `QL_AI_ALLOW_REMOTE=1` | `engines/report/ask.js` | — |
| **D**enial of service | Huge request bodies | Body limit 10 MB | `readBody` | — |
| **D** | A site that never settles or a crawl that never ends | Per-page timeouts, crawl page/depth/time limits, cancellation that keeps partial results | `tests/native.test.cjs` (cancel within 1.3 s) | — |
| **D** | Hostile page exhausting memory in the capture browser | Browsers run per run and are swept afterwards | `utils/browser-cleanup.js` | A page can still slow a run; there is no per-page memory cap |
| **E**levation of privilege | The checked website escaping the browser sandbox | Chromium sandbox; same-origin protection on by default (`--disable-web-security` opt-in only) | `tests/runtime-isolation.test.cjs` | Browser exploits are out of our control; keep Playwright browsers updated |
| **E** | Dependency vulnerabilities | `npm audit --omit=dev`, `cargo audit`, `cargo deny` | See the scan results below | — |
| **E** | Desktop shell giving pages access to native APIs | Window loads the local dashboard over HTTP with no Tauri capabilities granted | `desktop/capabilities/default.json` (empty permissions) | — |
| **S** | Clickjacking the dashboard in a frame | CSP `frame-ancestors 'none'` (strict pages) / `'self'` (report pages), `Permissions-Policy` (added after the ZAP scan) | ZAP baseline re-check | — |
| **E** | Unsigned installer replaced in transit | — | — | **Open**: needs a code-signing certificate (user action) |

## Scanner results

Run on 2026-11-27 on this machine. Raw output in `validation/out/security/`.

| Scanner | Scope | Result | Action |
|---|---|---|---|
| `npm audit --omit=dev` | Production npm dependencies | 0 vulnerabilities (`npm-audit.json`) | — |
| `cargo audit` | `native/` (qlens) | 0 vulnerabilities (`cargo-audit-native.json`) | — |
| `cargo audit` | `desktop/` (Tauri) | 0 vulnerabilities; 5 "unmaintained" and 1 "unsound" warnings, all in GTK/glib crates used only on Linux (`cargo-audit-desktop.json`) | Re-check when building for Linux |
| `cargo deny check` | Both crates: advisories, licences, bans, sources | Pass with `native/deny.toml`, `desktop/deny.toml` (permissive licences plus MPL-2.0) | — |
| Semgrep (`p/default`, `p/javascript`, `p/nodejs`, `p/rust`) | Repository | 19 findings (`semgrep.json`). **2 real, both fixed**: a `shell: true` spawn that would pass arguments through `cmd.exe` (now only for `.cmd`/`.bat`), and the TLS retry that re-sent `Authorization` over an unverified connection (JS and Rust). Rest: 1 false positive (escaped HTML in `tools.js`), expected `unsafe` in desktop FFI, upstream BackstopJS remote/docker code not reachable from QualityLens, `native-install` spawning `cargo` by design | Fixed in this study |
| OWASP ZAP baseline (passive, GET only) | Local server `127.0.0.1:7894` | 0 FAIL, 63 PASS, 5 WARN (`zap-baseline.html`): missing CSP `frame-ancestors` and `Permissions-Policy` (**fixed**), suspicious comments in JS, non-storable content, no COEP (accepted for a local tool) | Active scan **not run**: it sends POST/DELETE requests that would delete runs and baselines |
| CycloneDX | Shipped components | `sbom/qlens.cdx.json` (189 crates), `sbom/desktop.cdx.json` (255 crates), `sbom/installer-npm.cdx.json` (401 npm packages actually in the installer) | `sbom/qualitylens-npm.cdx.json` from `cyclonedx-npm` over-counts (884): it treats the linked fork's dev tools as production |

**Licence finding.** The installer ships `sentry@0.50.0` (the Sentry command-line tool) under **FSL-1.1-Apache-2.0**, a source-available licence that turns into Apache-2.0 two years after each release and forbids competing uses until then. It arrives through Lighthouse: `lighthouse` → `@sentry/node` 11.19 (MIT) → `@sentry/bundler-plugins` (MIT) → `sentry`. Lighthouse uses Sentry only for opt-in error reporting, and QualityLens never runs the CLI. This needs a legal view before distribution, or the package can be dropped from the staged installer; recorded in `THIRD_PARTY_NOTICES.md`.
