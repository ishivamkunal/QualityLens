# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The dashboard is a web app served by a local Node server on `127.0.0.1` and shown inside a Tauri desktop window on Windows (and macOS, not released yet); it also runs in any browser from a source checkout. It must work fully offline. A server edition (`server/`, `deploy/`) puts the same screens on an organisation's own domain with sign-in, People and Activity.

## Users

All four groups use it, with different depth:

- **QA engineers** run scans daily and triage issues in depth (Issues, Visual changes, Accessibility, replay).
- **Agency / consultants** test client sites and hand over reports and evidence packs.
- **Developers** check their own sites before release, often from the CLI or CI, and read the results in the dashboard.
- **Site owners / managers** want a clear verdict and what to fix first, without the engineering detail.

The same screens must serve a five-second verdict and a one-hour triage session.

## Product Purpose

QualityLens checks a website the way a careful tester would, on the user's own machine: visual regression, links, images, browser errors, layout, page health, accessibility (axe) and Lighthouse, across screens and devices. It turns the results into one prioritised list of issues with evidence (screenshots, the element, the page, the occurrence) and tracks them run to run: new, still open, fixed, regressed. Success is a user trusting the verdict enough to act on it and to show it to someone else.

## Positioning

- **Local-first and private.** Scans, credentials and results never leave a machine the customer controls; no telemetry. The desktop app has no account; only the server edition has sign-in.
- **Evidence, not claims.** Every finding links to what was observed; every run is sealed in a SHA-256 chain (`qlens verify`). A page that could not be tested is reported as **not tested**, never as passing or broken. The tool does not evade bot protection.
- **One tool instead of many.** Visual, links, accessibility, health and Lighthouse in one run and one issue list.

## Operating Context

- Long sessions at a desk, often on a laptop beside the site under test; frequent switching between the dashboard and the site.
- Runs take seconds to minutes; users watch live progress, then triage.
- Results are shared as HTML reports, evidence packs (single HTML file) and PR comments.
- Monitors run saved setups on a schedule and raise tray alerts.

## Capabilities and Constraints

- Screens (studio/app): Overview, New scan, Runs, Run (Summary, Issues, Visual changes, Accessibility, Links, site map, replay), Live run, Monitors, Browser journeys, API tests, How it works, Settings, command palette (Ctrl K).
- Plain JavaScript modules and one CSS file; no framework or build step. Keep it that way unless a later decision changes it.
- Fonts must be **open-licence (SIL OFL or equivalent)** and bundled locally; no font or asset CDN at runtime.
- Light and dark themes, following the system by default with a manual toggle.
- Generated HTML reports and the evidence pack are self-contained and must work as standalone files.
- Terminology already in the product: run, setup, site, page, screen, check, issue/finding, baseline, reference, test, not tested, needs review, monitor.

## Brand Commitments

- Name: **QualityLens**. Licence: MIT. No other brand assets exist yet (the current logo mark is a placeholder).
- Voice: plain, factual, calm; says what was observed and what to do next; never hypes or claims certification.
- The user named **innernet.live** as the reference for the feel: minimal, high quality, modern type. Treated as a craft and tone reference for an operational app, not as a landing page to copy.

## Evidence on Hand

- Real run data under `backstop_data/projects/` (sites Random9128, Books demo, Example QA, my-project) for designing with real content.
- Validation results in `validation/out/` and the readiness report in `RELEASE-READINESS.md`.
- No customers, testimonials, pricing or benchmarks exist; none may be invented.

## Product Principles

1. **Verdict first, evidence one step away.** Every screen answers "is it OK and what do I do next" before showing detail.
2. **Honest states.** Not tested, needs review, unstable and failed are distinct and never dressed as success.
3. **Calm under volume.** Hundreds of findings must read as a short, ordered list, not a wall of colour.
4. **Local and private by construction.** Nothing in the desktop UI implies a cloud, an account or data leaving the machine; the server edition says plainly where results are kept.
5. **One system everywhere.** Dashboard, HTML reports, evidence pack and desktop splash look like one product.

## Accessibility & Inclusion

WCAG 2.2 AA for the app itself: keyboard-complete, visible focus, contrast in both themes, no information by colour alone, reduced-motion respected. An accessibility tool must pass its own checks.
