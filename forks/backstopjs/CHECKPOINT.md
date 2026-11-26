# Native engine checkpoint — 2026-10-18

## Proven core workflow repair

See ../../docs/visual-workflow-verification.md. A real unified-server run captured
15 protected paths at three viewports (45 snapshots, including spacing/color
changes and denied captures). Before/after checks reproduced and fixed lost
review context and broken HTTP PDF export. Original image bytes were reused for
the after checks. Review decisions, automated outcomes and baseline changes
remain separate; viewer return paths and tablet header wrapping were repaired.

Final evidence: ../../test-results/visual-workflow/after-1792346662969/.
The execution PDF contains 45 snapshots / 129 embedded images; bugs-only contains
three marked snapshots / seven images. Source/target URLs, identity, states,
notes and image pixels match records. Long-page slices cover every original pixel.
Missing/corrupt assets fail explicitly and retry succeeds. Human testing remains
pending. No visual baseline was refreshed.

## Review workflow follow-up

Implemented per-snapshot approve / bug / unreviewed decisions, notes, next-unreviewed
navigation and hash-keyed local persistence. Automated results and human decisions
are now shown separately: a snapshot reports "Approved" or "Bug" as the review
decision, with "No visual change" / "Visual difference" / capture error kept beside
it instead of the earlier contradictory "Needs review · Approved".

Export review report downloads a real PDF in the browser (bundled jsPDF), embedding
the baseline, current and difference screenshots for every in-scope snapshot. The
earlier browser "Save as PDF" dialog was replaced because it left the images to the
viewer and shrank long screenshots; the PDF now always contains the images, and an
optional "Full-width screenshot pages" mode slices long pages so they stay readable.
Baseline update JSON (the approve-command input) stays a separate control.

Navigation and layout: the snapshot list scrolls inside its own panel instead of
scrolling the whole page and pushing the comparison off-screen; Previous / Next with
a position counter ("3 / 12") plus "Next unreviewed" replace the earlier ad-hoc
navigation. Restored full-size screenshot dialogs and expanded comparison with
draggable slider, overlay and synchronized zoom/scroll.

Comparison changes: proportional heatmap tint, optional minimum local-window SSIM
gate, visible lowest local SSIM, and tests for a localized one-pixel spacing change
and exact mismatch-percentage boundary. No automatic alignment hides spacing bugs.

Validation: report/comparison/baseline suites 13/13 passed, and the real
Chromium/Firefox/WebKit browser journey passed, downloading and size-checking the
generated PDFs (both with embedded screenshots) as part of the run. The print-only
markup and stylesheet rules left over from the old export path were deleted. No Jira
upload or issue creation occurred.
Evidence: test-results/native-1792341468316 (bug-report.pdf ≈ 51 KB;
execution-report.pdf ≈ 137 KB, both with embedded screenshots).

The earlier checkpoint below records initial implementation verification.

Implemented the five increments in QUALITYLENS.md and integrated the fork into
the original QualityLens studio. Full upstream Git history and MIT license remain.
Changes are local and uncommitted; no remote publication has occurred.

Latest verification:

- Native suite: 10/10 passed, including the real Chromium/Firefox/WebKit journey.
- Added approval regression afterward: focused baseline/report suite 4/4 passed
  (three overlapping tests plus the new first-baseline/reused-run-ID case).
- QualityLens suite: 14/14 passed.
- Retained upstream unit suite: 24 passed, 3 pending.
- Original studio full journey passed at the previous checkpoint; its results
  remain in ../../test-results/simple-studio/results.json. That full journey was
  not rerun for today's report storage and documentation changes.

Browser evidence: test-results/native-1792325650837/verification.json.
Interactive generated report: test-results/native-1792325650837/report/index.html.
Browser suite also exercises report accessibility rules and desktop/mobile layout.

Today's fixes: historical archives copy only assets used by that run; regression
tests cover retained historical bytes, first-baseline approval and stale approval
after reusing a run ID. Added example configuration and operational documentation.

Remaining production work: representative real-application threshold calibration,
history retention policy, authenticated hosted approval service and isolated
workers, packaging/publication and remote CI validation. Inherited upstream
Docker publish scripts are not supported for this unpublished fork version.
See QUALITYLENS.md for usage and recovery limitations.

## Workspace shell and design system — 2026-10-18

The engine is unchanged, but it is now reached from the unified QualityLens
server: `run.bat` / `npm run studio` serve the quality workspace at `/` and this
engine studio at `/engines` from one origin and port. The engine's same-origin
check now uses the socket port, so it works behind any port, and the composable
`handleRequest` is exported from `studio/server.js` (this file's server) and
mounted by `studio/platform-server.js`. `npm run studio:legacy` still runs this
server alone on 7893.

Engine suites still pass (14/14). New gates for the workspace shell —
`npm run test:design`: 58 axe scans with 0 WCAG 2.2 A/AA violations, 0 horizontal
overflow 320→1920, keyboard/dialog checks green, 28 committed visual baselines.
Full detail: `docs/platform-release/RELEASE.md`.


## Capture readiness and access repair — 2026-10-19

Root cause reproduced: the legacy lazy-load scroll never yielded; native image
readiness excluded lazy images and generated settings allowed stability failure.
The native fork now shares a bounded scroll/asset/DOM readiness gate with the
workspace, rejects HTTP/soft-200 denial documents, and preserves new-headless
compatibility for Chromium without passing Chromium flags to Firefox/WebKit.
Readiness fixtures prove loaded pixels, asset waits, timeout rejection and hidden
carousel handling. Final native suite: 20/20. Application suite: 27/27; additional
legacy/mobile readiness checks passed. Live JOURNAVX native captures succeeded
4/4, and the isolated unified workspace returned capture.ready:true.

See ../../docs/capture-readiness-repair.md for evidence, commands and limits.
Site-side WAF restrictions can still deny other profiles/external resources;
blocked documents are not accepted as valid screenshot or audit evidence.

## Dashboard comparison integration — 2026-10-19

The full native comparison form now appears in the unified workspace under
Website checks, with setup/results/progress routes and shared theme tokens.
The dashboard no longer creates competing visual runs through its normal run
dialog; existing native report history is visible alongside project runs.
Existing backend APIs, saved setups, baseline records and standalone engine URLs
remain compatible. New report return links lead to /#visual-results.

Verification: protected source/staging dashboard journey, saved setup dialogs,
refresh/Back, report returns and history-error recovery passed. Eight targeted
axe scans, 28 application tests and 20 native tests passed. Full design audit had
zero accessibility/overflow failures but six intentional UI snapshot differences;
no screenshot baselines were updated. See ../../docs/workspace-comparison-integration.md.
