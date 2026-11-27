# 5. Phased plan

Order follows the master prompt, adjusted to evidence: the parts with measured problems moved to Rust first; browser work stays in Node (ADR-2).

| # | Milestone | Status | Acceptance gate | Rollback |
|---|---|---|---|---|
| 1 | Baseline and compatibility contract | **Done** | Baseline numbers recorded (`06-validation.md`); contracts in `03-compatibility-matrix.md` | — |
| 2 | Rust CLI vertical slice: crawl + link check | **Done** | Deterministic on fixtures; bounded; cancellation writes partial results; same link categories as JS | `QL_NATIVE=off` |
| 3 | Browser lifecycle and stabilization | **Kept in Node** (ADR-2); cleanup verified, temp-profile sweep fixed | No managed browser processes after runs (measured) | n/a |
| 4 | Visual comparison | **Done** | Bit-identical metrics and heatmaps on 14 real pairs; visual pipeline uses it; 12.6× faster, 9× less peak memory on 93 pairs | `QL_NATIVE=off`; automatic fallback on native error |
| 5 | Audits, reports, unified results | **Done**: versioned JSON (`schema: 1`), score documented, Lighthouse 13 (ADR-4), tamper-evident run evidence, baseline approval in Findings | Report schema documented and tested | — |
| 6 | Desktop shell | **Done** (Tauri v2, `desktop/`): server on an OS-chosen port, Job Object process tree, first-run browser download | Every check ran in the staged bundle without system Node; installer install/uninstall checked (`06-validation.md`) | Browser dashboard stays |
| 7 | Packaging, CI, release | **Done for Windows**: NSIS installer (`npm run desktop:build`), tag-triggered release of `qlens` for three platforms with `SHA256SUMS`, `npm run native:install` with checksum | Clean-machine install on each OS (Windows checked per-user; macOS/Linux not run) | — |

## Next tasks, in order

Done in this work: unblock cloning (A1), licence (A2), security fixes (A7, A8), per-run configuration (A11), next-change review (ADR-6), anti-aliasing calibration (A16), run evidence, baseline approval, desktop shell and Windows installer, release workflow, zero dependency advisories.

1. **Code-sign the installer and `qlens`.** Without a certificate Windows SmartScreen warns on first run. *Gate:* signed installer opens without a warning on a clean PC.
2. **Prebuilt `qlens` on `npm install`.** The release workflow publishes binaries and `native:install --from` installs one by checksum; a postinstall download for the current platform would remove the manual step. *Gate:* `npm install` on a machine without Rust gets a verified binary.
3. **Calibrate on your own sites.** Run `npm run bench:aa` with your page list, especially pages with live content, and record masks for unstable zones.
4. **Gated-site regression for A7/A8** on your real protected sites.
5. **macOS and Linux desktop builds** (the shell compiles there; the Job Object part is Windows-only, so add process-group cleanup).
6. **Optional:** `qlens audit-links` from crawl output directly, so a site can be link-checked without a browser scan.
