# Modernization: QualityLens + Rust engine

Status 2026-11-26. Read in order:

1. [Repository fact sheet](01-fact-sheet.md) — what exists, how a run flows, the real stabilizer pipeline, dependencies, network behaviour.
2. [Audit](02-audit.md) — 17 evidence-based findings with priority, confidence and status.
3. [Compatibility matrix](03-compatibility-matrix.md) — every behaviour kept, changed or added, and how it is verified.
4. [Architecture decisions](04-decisions.md) — Rust beside Node, process contract, Lighthouse, Playwright, desktop plan.
5. [Plan](05-plan.md) — milestone status and the next tasks in order.
6. [Validation](06-validation.md) — tests, benchmarks with method and caveats, cleanup checks.
7. [Product guidance](07-product.md) — what can be claimed, comparison caveats, licensing choices, launch.
8. [Visual calibration](08-visual-calibration.md) — measured pass/fail rule for screenshots; strict and tolerant profiles.
9. [Innovation audit](09-innovation-audit.md) — 24 ranked ideas from a walk-through against leading tools.
10. [Evidence report](10-evidence-report.md) — is it correct and useful? Precision, recall and false alarms measured on real pages with known answers, compared with other tools; fixes ranked by measured impact; what to cut. Scripts and raw data in `validation/`.
11. [Threat model](11-threat-model.md) — STRIDE with probe evidence, scanner results, SBOMs, licence findings.
12. [Usability protocol](12-usability-protocol.md) — a five-person moderated test, ready to run.
13. [UI redesign](13-ui-redesign.md) — from demo reel to working tool: one run page with tabs, light and dark themes, effects removed. User guide: [NAVIGATION.md](../NAVIGATION.md).

## In one paragraph

A Rust engine (`native/`, binary `qlens`) now does visual comparison (bit-identical to the previous engine, 7.9–12.6× faster, ~9× lower peak memory on the measured workloads), link checking (same categories, bounded and polite, cancellation-safe) and a new bounded, scope-safe crawler behind the dashboard's **Discover** button. Node keeps orchestration, Playwright browser work and true Lighthouse. Every native feature falls back to JavaScript, and `QL_NATIVE=off` turns it off. One issue still blocks distribution and needs your decision: the project has no licence (A2). The visual-engine fork is now vendored into this repository (A1, fixed), with a separate clone kept for publishing it on its own.

## Quick start for the native engine

```bash
npm run native:build          # needs Rust stable and a C/C++ linker
npm test                      # 44 tests, including native parity
npm run bench:diff -- <folder-with-pngs>
qlens crawl https://example.com --max-pages 50 --events
```
