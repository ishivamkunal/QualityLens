# 13. UI redesign: from demo reel to working tool

Goal: QualityLens should look and behave like an open-source testing tool a
team picks first — calm, dense, predictable — not like a launch video.
Reference points: Playwright's trace viewer and HTML report, Sentry's issue
list, GitHub's checks pages, Grafana. Nothing here adds a feature; it is
subtraction and consolidation.

## What makes it read as "vibe-coded" today

Measured in `studio/app` on 2026-11-27:

| Signal | Where | Count |
|---|---|---|
| Animated star field and horizon grid behind every screen | `fx.js` `startBackground`, `index.html` `#fx-bg` | every page |
| Cyan → violet → magenta gradient on headings, buttons, rings | `--grad` in `app.css` | 30 gradients |
| Glows and glass (shadows, `backdrop-filter`) | `app.css` | 48 shadows, 5 blurs |
| Decorative score ring and radar on the home screen | `command.js` | — |
| "Eyebrow" label above every title, display-size titles (32–34 px) | every view | 14 views |
| Glowing "orb" in empty states | `.orb` | 10 places |
| Marketing copy as titles ("Launch a quality sweep", "Every run, scored") | views | — |
| Ten menu entries whose screens overlap | `NAV` in `main.js` | 10 + 4 |

## Information architecture

Today a run's results are spread over six top-level places (Findings,
Accessibility, Site map, Runs, a run page, Changes, Page replay, City, Site
timeline). A user has to know which one holds what.

New model: **Sites → Runs → one run page with tabs.**

| Menu (new) | Replaces | Contents |
|---|---|---|
| **Overview** | Overview | Every site as a row: last result, score, open issues by severity, trend, last run time. "Needs attention" first. One "New scan" button. |
| **New scan** | New scan | Unchanged flow; quieter styling. |
| **Runs** | Runs, Site timeline | All runs, filter by site. A site's row opens its history (the timeline charts). |
| **Monitors** | Monitors | Unchanged. |
| Browser journeys, API tests | same | Grouped under "More tests". |
| Help, Settings | same | — |

**Run page** (`#/run/<site>/<run>`), one header (site, time, score, result,
evidence seal) and tabs:

| Tab | Replaces |
|---|---|
| Issues | Findings |
| Visual changes | Changes |
| Accessibility | Accessibility (overlay) |
| Links | Site map |
| Pages | Page replay |
| Details | the old run page (timings, settings used, files, evidence pack) |

Live progress is the same run page while the run is going (header shows
progress); "Live" leaves the menu and the top-bar chip links to it.
Every old address redirects to its new place, so links in PR comments,
monitors and evidence packs keep working.

**Cut: the 3D site city.** It repeats the site map in a form that cannot be
read precisely, needs a mouse or orbit keys, and has no evidence of use.
`#/city/...` redirects to the Links tab.

**Ask** stays as it is: off by default (`QL_ASK=1`), see `10-evidence-report.md`.

## Visual system

- **Light and dark themes**, following the system setting, with a toggle.
- **Neutral greys and one accent** (blue). Colour carries meaning only:
  red = failing/critical, amber = major/changed, green = passing, grey = info.
  No gradients, no glows, no glass, no animated background.
- **Type:** system UI font at 14 px; titles 20 px semibold; tabular numbers
  for scores, counts and times; monospace only for selectors, URLs and code.
- **Density:** tables and lists over cards; 8 px spacing grid; 6 px radii;
  1 px borders instead of shadows.
- **Plain titles:** the screen's name ("Runs", "New scan"), no eyebrows, no
  slogans. Empty states say what to do, with one button, no orb.
- **Motion:** only state changes (progress, toasts); none decorative.

## Kept as is

Keyboard shortcuts and the command palette (Ctrl K), the evidence seal,
every check and its results, the accessibility overlay, draw-to-mask,
sitewide approval, all API routes. Accessibility stays at 0 axe violations
and full keyboard reach (re-run `validation/app-a11y.cjs`).

## Done when

1. Every old route redirects; no dead links (`validation/app-a11y.cjs` walks them all).
2. 0 axe violations, full keyboard reach, visible focus, light and dark.
3. `npm test` passes; screenshots of each screen in both themes in the report.
4. Navigation guide in `NAVIGATION.md` describing where everything is.
