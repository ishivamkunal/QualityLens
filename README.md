# QualityLens

The visual regression engine now uses the full-source, independent BackstopJS
fork in `forks/backstopjs`. It includes native comparisons, browser matrices,
versioned baselines and an interactive visual report. See the
[fork guide and configuration](forks/backstopjs/QUALITYLENS.md) for approval,
restore, standalone usage and operational limits. Run `npm run test:visual-engine`
to exercise its comparison, baseline and browser/report workflows.

## Start here

QualityLens runs as **one local server on one origin**: the modern quality workspace (overview, runs, visual review, accessibility, responsive lab, automation, API, AI, settings) and the original engine studio (links, console, images, layout, Lighthouse, visual regression) are served together, so a single address reaches every engine. `run.bat` and `npm run studio` both start it.

```bash
npm run studio             # Open http://127.0.0.1:7891 — one dashboard, everything
                           # in the left menu:
                           #   Website quality: Overview · New scan · Live · Findings
                           #                    Accessibility · Site map · Runs
                           #   Tools:           Browser journeys · API tests
                           #   Help:            How it works · Settings
                           # (/workspace and /engines forward into it; add ?legacy=1
                           #  to reach the earlier screens, used only by their audits)
                           #   design-system inventory at /components.html
npm run studio:legacy      # Engine studio only, isolated runner: http://127.0.0.1:7893
npm test                   # Platform, browser, persistence, security, design-token and MCP tests
npm run test:design        # axe (WCAG 2.2 A/AA), overflow 320→1920, keyboard, dark mode, visual baselines
npm run test:design:update # Refresh the committed visual baselines after an intentional change
npm run mcp                # Platform MCP tools; set QUALITYLENS_URL to the serving port
```

The design system is the single source of truth for every surface: `studio/assets/tokens.css` (4px spacing grid, modular type scale, radius, elevation, motion, and contrast-checked colour roles with a dark set), `studio/assets/components.css` (button, card, table, nav, dialog, badge, toast, form, states) and `studio/assets/platform.css` (layout and views). The live inventory is at `/components.html`. Verification evidence and committed baselines live in `docs/platform-release/design/`.

The original engines, reports and user data are preserved. New workspace data is isolated under `qualitylens-data/workspaces/`. See [implementation and release evidence](docs/platform-release/RELEASE.md), [backend API](platform/README.md), and [Mobile FIRST REA study](docs/mobilefirst-study/REPORT.md).

**Qwen is optional.** Website checks do not use it. In the experimental workspace, it can summarize recorded findings and suggest tests for human review. It does not run checks or determine pass/fail. No model needs to run for the original studio; your downloaded model is preserved.

Hosted mode provides an authenticated **control-plane preview** with separate workspace directories. Public target execution deliberately remains disabled pending isolated workers, outbound network controls and the deployment requirements in the release report. No service was published.

The sections below and the original Codebase Guide describe the engine studio, which is now reached from the workspace navigation (or directly at `/engines`). The workspace shell, the design tokens and the verification gates are described in [implementation and release evidence](docs/platform-release/RELEASE.md).

For a beginner-friendly explanation of JavaScript, the libraries, every major engine, and the complete execution flow, read the [QualityLens Codebase Guide](QUALITYLENS_CODEBASE_GUIDE.md). It includes annotated source excerpts, practice exercises, interview explanations, and implementation limitations.

QualityLens is a local orchestration layer for website quality testing. It provides visual regression testing, link validation, console-error capture, image checks, mobile layout inspection, and Lighthouse audits via a single local dashboard. It coordinates established open-source tools without requiring a hosted QA platform or external API subscriptions.

The orchestration and reports run on your local machine. Testing requests can reach configured websites, their third-party resources, and linked destinations; dependency installation also downloads packages during setup.

---

## Features

- **Visual Regression Testing:** Captures and compares baseline screenshots to detect unintended UI changes.
- **Link Validation:** Detects broken links, redirects, and environment-link leaks.
- **Console Monitoring:** Captures browser console errors during page loads.
- **Image Audits:** Identifies missing, broken, or lazy-loading-failed images.
- **Mobile Layout Inspection:** Checks for mobile viewport issues such as overlapping elements, clipped text, and undersized touch targets.
- **Lighthouse Audits:** Produces comprehensive performance, accessibility, best-practices, and SEO scores.
- **Local Dashboard:** A browser-based UI to manage test configurations and execute runs.

---

## Architecture & How It Works

QualityLens acts as a central orchestrator. You interact with a local web dashboard to define test targets and configurations. When a run is triggered, the Node.js server generates a temporary configuration and spawns background tasks using the underlying engines.

```text
+----------------+      +----------------+      +----------------------+
| Local Browser  | ---> | Node.js Server | ---> | Test Configurations  |
| (Dashboard UI) |      | (Orchestrator) |      | (JSON files)         |
+----------------+      +----------------+      +----------------------+
                                |
             +------------------+------------------+
             |                  |                  |
      +------------+     +--------------+   +---------------+
      | Playwright |     |  BackstopJS  |   |  Lighthouse   |
      | (Scraping/ |     | (Visual Reg) |   | (Web Vitals/  |
      | DOM checks)|     |              |   | Accessibility)|
      +------------+     +--------------+   +---------------+
```

- **Dashboard Server (Node.js):** Runs locally on port `7891` to serve the UI and act as the command center.
- **Playwright:** Handles complex browser interactions, bypasses cookie banners, triggers lazy-loaded elements, and extracts DOM state.
- **BackstopJS:** Executes visual comparisons against baseline reference images using the configurations generated by the dashboard.
- **Lighthouse:** Audits pages for performance and SEO metrics.

---

## Technology Stack

- **[BackstopJS](https://github.com/garris/BackstopJS):** Visual regression testing engine.
- **[Playwright](https://playwright.dev/):** Drives browser interactions, lazy-load triggers, and DOM state checks.
- **[Lighthouse](https://github.com/GoogleChrome/lighthouse):** Core auditing engine.
- **Node.js:** Local server and command-line orchestration.

---

## Prerequisites

- Node.js 18 or later
- Google Chrome or Chromium (for local execution)

---

## Installation

1. Clone this repository (or download the source).
2. Install dependencies:

```bash
npm install
```

*(Note: A post-install script `scripts/patch-backstop-stealth.js` will automatically configure the environment for reliable execution).*

---

## Quick Start

To launch the local dashboard and manage tests:

```bash
npm run studio
```
Navigate to `http://127.0.0.1:7891` in your browser. From here, you can add pages, choose the checks to run, and trigger test suites. 

*(On Windows, you can alternatively launch the `run.bat` file).*

---

## Running Tests via CLI

If you prefer to run tests from the command line instead of the dashboard, you can use the built-in npm scripts:

```bash
npm run studio              # Open the local configuration dashboard
node cli.js scan            # One browser visit per page × screen: collects evidence for
                            #   links, images, browser errors, layout and health
node cli.js links           # Validate the collected links, write link-report.html
node cli.js images          # Verify the collected images, write image-report.html
node cli.js console         # Write the browser-error report (+ Excel workbook)
node cli.js layout          # Write the layout report
node cli.js health          # Write the health / smoke report
npm run audit               # Run Lighthouse (clears gates first), write audit-report.html
npm run backstop:reference  # Create initial visual baselines for comparison
npm run backstop:test       # Run visual tests and compare against baselines
npm run backstop:approve    # Approve the latest visual test results as the new baselines
```

Each command reads `runtime-config.json` (written by the studio when a run starts) and exits 1 when it finds problems, so any of them can gate a CI job.

### How the engines fit together

- **Visual comparison** runs through the BackstopJS fork and only takes screenshots.
- **The scan runner** (`engines/scan/page-scanner.js`) visits every page × screen once and feeds links, images, browser errors, layout and health. It never touches a visual baseline.
- **Lighthouse** launches its own browser profile, clears gates in it, drops the HTTP cache, then measures.
- All three prepare a page with the same pipeline (`engines/visual/runtime/prepare-page.js`), so a cookie banner or access gate is cleared identically everywhere.

---

## Project Structure

```text
.
├── engines/
│   ├── link/             # Link validation and crawler logic
│   └── visual/           # Playwright runtimes and handlers
├── scripts/
│   └── patch-backstop-stealth.js # Environment preparation scripts
├── src/                  # Core device presets and network profiles
├── studio/               # Local Dashboard UI and Node server
│   ├── dashboard.html    # Frontend interface
│   ├── server.js         # API and execution server
│   ├── site-catalog.json # Domain configurations
│   └── saved-configs/    # Auto-generated run configurations
├── utils/                # Global utilities and loggers
├── cli.js                # Command-line interface entry point
└── package.json          # Dependencies and script definitions
```

---

## Configuration & Environment Variables

QualityLens relies on local JSON configurations generated by the studio dashboard. These configurations are saved to `studio/saved-configs/`. 

To support authentication gateways or dynamic environments, you can define environment variables in a `.env` file at the root of the project (this file is ignored by Git).

Example `.env`:
```env
SHIELD_USER=YOUR_USERNAME_HERE
SHIELD_PASS=YOUR_PASSWORD_HERE
```

---

## Privacy and Repository Hygiene

QualityLens is designed for local execution and relies on user-configured test targets. 
- Generated reports, screenshots, local run configurations, and environment variables are explicitly excluded from version control via `.gitignore`.
- **Do not commit real credentials, client URLs, or sensitive `.env` files.** 
- All data and logs generated remain on your local machine unless you choose to share them.

---

## License

This project is currently not licensed. All rights are reserved unless otherwise stated.
