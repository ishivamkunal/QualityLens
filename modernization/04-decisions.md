# 4. Architecture decision records

## ADR-1 · A Rust engine beside Node, not a rewrite

**Decision.** Build `native/` (crate and binary `qlens`) for the work that is CPU-, memory- or network-bound and self-contained: image comparison, link resolution, crawling. Keep Node for orchestration, Playwright browser work and Lighthouse. Node calls `qlens` through one bridge (`engines/native/qlens.js`); every caller keeps its JavaScript implementation as a fallback (`QL_NATIVE=auto|on|off`).

**Why.** These parts had measured problems (A3, A4) or were missing (A5), and have clean input/output contracts that make parity provable. Browser automation and Lighthouse carry the product's hardest-won behaviour (gates, stabilizers, audit fidelity); rewriting them would put that at risk for no measured gain.

**Alternatives.** Full Rust rewrite (rejected: highest risk, loses Lighthouse parity, months before the first useful release). N-API addon via napi-rs (rejected for now: ties the build to Node ABI versions; a process boundary isolates crashes and is reused by a future desktop shell and CI unchanged).

**Consequences.** Node remains a runtime dependency. Every native feature must keep a JS fallback until the fallback is deliberately retired. **Reversible:** `QL_NATIVE=off`.

## ADR-2 · Keep Playwright for browser work; no Rust CDP client yet

**Decision.** Do not adopt `chromiumoxide`/`headless_chrome`. Browser lifecycle stays in Playwright.

**Why.** The product needs Chromium, Firefox and WebKit, device emulation, HTTP credentials, tracing and video; Playwright supplies them, and its cleanup was verified (A10). A Rust CDP client would be Chromium-only and would require re-validating every stabilizer and gate.

**Revisit when** a Chromium-only fast path is wanted for the scan runner, with stabilizer parity tests first.

## ADR-3 · Process boundary with versioned JSON and NDJSON events

**Decision.** `qlens` writes one versioned JSON document (`schema: 1`, atomic write-then-rename) and streams progress as NDJSON on stderr (`--events`). Cancellation is closing stdin (`--stdin-cancel`), which works identically on Windows, macOS and Linux, unlike signals.

**Why.** One contract serves the server, CI logs and a future desktop shell. Results are never parsed out of mixed console output. A stopped run still produces a result marked `partial`.

## ADR-4 · Keep true Lighthouse

**Decision.** Lighthouse stays (Node). No CDP-derived replacement is labelled "Lighthouse".

**Why.** Users compare scores with PageSpeed Insights; only Lighthouse produces those numbers. If a Node-free audit is ever needed, it ships as separately named "lab metrics", validated against Lighthouse on a corpus.

## ADR-5 · Desktop shell: Tauri v2 around the existing dashboard (planned, not built)

**Decision.** When a desktop app is pursued, wrap `studio/app/` in Tauri v2, call `qlens` as a sidecar through the ADR-3 contract, and keep Node + Playwright as a bundled sidecar.

**Unknowns to measure before committing.** Installer size with Node and browsers bundled (likely dominated by Chromium, ~150 MB+), WebView2 availability on managed Windows, code-signing. Until measured, do not claim a small or dependency-free desktop app.

## ADR-6 · Diff engine: parity first, innovation as separate fields

**Decision.** `qlens diff` reproduces the JavaScript algorithm exactly — same formulas, f64 arithmetic, 8×8 windows, and tile scores folded in the original row-major order so floating-point sums match bit for bit, while rows are computed in parallel (rayon). New capabilities are additive: changed **regions** (8-connected changed tiles, largest first, with per-region worst SSIM) for "jump to next change" review, and **anti-aliasing** detection (pixelmatch-style edge test) reported separately and only applied to pass/fail when `ignoreAntialiasing` is set.

**Why.** Users keep their thresholds and baselines, and any change in results is a deliberate, visible opt-in.

## ADR-7 · Crawler safety and determinism

**Decision.** Bounded breadth-first crawl: max pages, depth, duration, global and per-host concurrency, per-host spacing, 3 MB body cap, 10 redirects. URLs normalised (fragment dropped, tracking parameters removed, query sorted). Scope host/site/prefix; redirects out of scope are recorded, not followed. robots.txt respected by default. Private-network guard after DNS resolution unless the seed is private. Pages with identical whitespace-normalised HTML are folded (FNV-1a fingerprint) so `/` and `/index.html` are scanned once.

**Limits.** Links added by JavaScript after load are not seen (the browser scan still sees them); robots.txt support is the `*` group with longest-prefix match, not every wildcard form.

## ADR-8 · TLS on Windows via the system stack

**Decision.** reqwest with `native-tls` (SChannel on Windows, Secure Transport on macOS, OpenSSL on Linux).

**Why.** Uses the OS certificate store, so corporate inspection certificates work without extra configuration, and needs no extra build tools (NASM/CMake) on Windows. **Trade-off:** Linux builds need OpenSSL headers; switch to rustls if that becomes a problem.
