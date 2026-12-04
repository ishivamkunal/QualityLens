---
version: 1
slug: "studio-app"
primary_target: "studio/app"
related_targets: []
---

# Surface brief: QualityLens dashboard (studio/app)

Mode: Operate. Scope: every dashboard screen, plus HTML reports, evidence pack and desktop splash (whole app, one pass). Audience: QA engineers, agencies, developers, site owners (PRODUCT.md). Constraints: plain JS + one CSS file, offline, OFL fonts bundled, light and dark.

Chosen direction: Measured Ledger (user's choice, the IMPECCABLE'S PICK card). Memorable moment: every score is a measured number with the line that says where it lost.

## Direction contract

THESIS: Results are a ledger of measurements, each stating where it lost points; this refuses the category's grid of identical metric cards, coloured badges and progress bars.

OWN-WORLD: Warm paper ground (#FAFAF9 light, #141312 dark), ink #111316, hairline rules #E4E2DE, one committed rust-amber (#B8571A) as the run header field and selection, status red/amber/green/grey only where meaning lives. Geist 400/500 for text, Geist Mono for measured values only. No cards, no shadows except overlays, radii 4/8/full.

STORY: The visitor sees the verdict in one sentence, reads each check as a ruled row (number, what it measured, where it lost), opens the row to the issues, and acts.

FIRST VIEWPORT: Rail left (232px, warm tint); top bar with breadcrumb, search, New scan. Run page: amber header field with the plain-language verdict at 34px and the score as a mono figure; below, the check ledger rows full width. Overview: sites as ledger rows, verdict sentence, score, open issues, last run. Primary action New scan top right.

FORM: Ledger rows as the universal list form; position 1 of my ordered list; seed: seed:63123ee9d6bf3583.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
