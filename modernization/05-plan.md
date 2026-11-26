# 5. Phased plan

Order follows the master prompt, adjusted to evidence: the parts with measured problems moved to Rust first; browser work stays in Node (ADR-2).

| # | Milestone | Status | Acceptance gate | Rollback |
|---|---|---|---|---|
| 1 | Baseline and compatibility contract | **Done** | Baseline numbers recorded (`06-validation.md`); contracts in `03-compatibility-matrix.md` | — |
| 2 | Rust CLI vertical slice: crawl + link check | **Done** | Deterministic on fixtures; bounded; cancellation writes partial results; same link categories as JS | `QL_NATIVE=off` |
| 3 | Browser lifecycle and stabilization | **Kept in Node** (ADR-2); cleanup verified, temp-profile sweep fixed | No managed browser processes after runs (measured) | n/a |
| 4 | Visual comparison | **Done** | Bit-identical metrics and heatmaps on 14 real pairs; visual pipeline uses it; 12.6× faster, 9× less peak memory on 93 pairs | `QL_NATIVE=off`; automatic fallback on native error |
| 5 | Audits, reports, unified results | **Partly done**: versioned JSON (`schema: 1`), score documented; Lighthouse kept (ADR-4) | Report schema documented and tested | — |
| 6 | Desktop shell | **Not started** (ADR-5) | End-to-end run, cancel, report, baseline flow inside the shell | Browser dashboard stays |
| 7 | Packaging, CI, release | **Started**: CI builds `qlens` on Windows/macOS/Linux and runs tests with it | Clean-machine install on each OS | — |

## Next tasks, in order

1. ~~**Unblock cloning (A1, P1).**~~ **Done:** fork vendored; separate clone kept for a future standalone repository.
2. **Choose a licence (A2, P1).** *Gate:* `LICENSE` file, `package.json` and `native/Cargo.toml` agree; third-party notices include axe-core (MPL-2.0).
3. **Ship prebuilt `qlens`.** Release workflow attaches the CI artifacts; `engines/native/qlens.js` already looks in `bin/`. *Gate:* `npm install` on a machine without Rust gets the binary for its platform, verified by checksum.
4. **Security fixes A7, A8.** Remove `--disable-web-security`; origin-scope Shield credentials in Lighthouse. *Gate:* gated-site regression run passes.
5. **Per-run config files (A11).** *Gate:* two CLI runs in one checkout do not interfere.
6. **Review UX on top of regions (ADR-6).** "Next change" navigation in the Findings slider using `diff.regions`. *Gate:* reviewer can step through every region of a failing comparison.
7. **Calibrate anti-aliasing (A16).** Run a labelled corpus from your sites; enable `ignoreAntialiasing` by default only if it removes noise without hiding real changes.
8. **Desktop shell (ADR-5)** once 1–3 are done; measure installer size first.
9. **Optional:** `qlens audit-links` from crawl output directly, so a site can be link-checked without a browser scan.
