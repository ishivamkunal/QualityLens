# REA-TASK.md — QualityLens × BrowserStack

Reverse Engineer Anything (REA) task record. Resume here.

## 1. Ask (answers)

- **What to reverse:** BrowserStack as a *benchmark* — its public product surface
  (visual review / Percy-style approval flow, accessibility, test management,
  reporting, automation, live sessions, mobile, MCP/AI), used to plan QualityLens
  features.
- **Where:** public site `https://www.browserstack.com` and its public docs.
- **One feature in focus (this pass):** the *visual review / approval* workflow —
  compare snapshots, record review decisions, export evidence. It is the
  highest-fit area and matches the QualityLens work in flight.
- **Goal:** (B) SPEC-style report **and** (C) build it into QualityLens. No
  BrowserStack code is copied; only publicly described behaviour is a benchmark.

## 2. Setup

- Node: `>= 20` (see `package.json` engines).
- REA: used for passive local-page DOM / accessibility / script / resource
  inspection. Raw evidence is retained under `docs/browserstack-study/evidence/`.

## 3. Route (target type)

- **Website.** Route = browser runtime observation of a user-owned local page +
  reading public documentation. No Electron / APK / native / binary target.
- **Consequence (unknowns kept explicit):** no BrowserStack account, authenticated
  dashboard, private-tunnel protocol, proprietary visual algorithm or device
  infrastructure was inspected. BrowserStack internals are **not** recovered;
  findings are public-workflow benchmarks and QualityLens design proposals.

## 4. Trace / 5. Report — done

- `docs/browserstack-study/REPORT.md` — full findings and implementation plan.
- `docs/browserstack-study/features.json` — 16-feature feasibility map.
- `docs/browserstack-study/overview.html` — shareable copy of the report.
- `docs/browserstack-study/evidence/` — before/after UI-audit JSON + screenshots.

## 6. Build — in progress

- Visual review workflow lives in `forks/backstopjs/compare/qualitylens/`.
- Unified workspace shell, design system and verification gates live in
  `studio/platform-server.js`, `studio/assets/{tokens,components,platform}.css`,
  `studio/assets/platform.js` and `scripts/design-audit.cjs`.
- Latest verified increment and limitations: `forks/backstopjs/CHECKPOINT.md`.

## 7. Repo

- This folder is **not yet a git repository**. Publishing is pending user approval
  (would be `git init` + a **private** GitHub repo via `gh repo create --private`).
  No remote has been created or pushed.

## Status

- **Last verified:** platform suite **26/26** pass (19 previous + 7 new design-system
  gates); engine suite **14/14** pass; design audit passes with 58 axe scans,
  0 WCAG 2.2 A/AA violations, 0 horizontal overflow 320→1920, 28 committed visual
  baselines, and green keyboard/dialog checks (`npm run test:design`, evidence in
  `docs/platform-release/design/`).
- **Done (previous pass):** dedicated accessibility workspace — WCAG/severity/level
  mapping on every axe finding, run-level scan summary with engine version,
  fingerprint-grouped issue history (`GET /api/v3/accessibility`) with a
  group-level resolve action, and a reworked workspace view.
- **Done (this pass): Step 0 consolidation + production-grade design system.**
  - One `run.bat` / `npm run studio` → one server on one origin: quality workspace
    at `/`, engine studio at `/engines`, component inventory at `/components.html`.
    The composable engine handler is exported from `studio/server.js` and mounted by
    `studio/platform-server.js`; the engine's same-origin check uses the socket port
    so any number of instances work. `npm run studio:legacy` runs the engine studio
    alone.
  - Token layer (`studio/assets/tokens.css`), component set
    (`studio/assets/components.css`) and a Grid layout stylesheet
    (`studio/assets/platform.css`); dark mode, reduced motion, skeletons and
    real empty/loading/error/stale states. No magic-px spacing, no colour literals
    outside tokens, every custom property resolves to a token.
  - Gates: `platform/design.test.js` (tokens, contrast, payload budget) runs in
    `npm test`; `scripts/design-audit.cjs` (axe, overflow, keyboard, dark theme,
    visual baselines) runs via `npm run test:design`.
- **Not verified:** screen-reader conformance beyond axe's automatable rules; the
  engine studio keeps its legacy CSP and inline handlers and is excluded from the
  strict-policy gates; contrast is asserted for the token pairs, not for arbitrary
  third-party page content.
- **Not yet done from the report's sequence:** unified run-detail/history spine and
  test-case management.
- **Next step:** choose the next single feature from `features.json` (phase 1–3
  candidates: unified run detail, or the test-case repository).
