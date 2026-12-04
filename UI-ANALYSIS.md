# QualityLens UI — analysis and redesign plan

Date: 2026-12-04. Scope: the dashboard (`studio/app`), its HTML reports, the
evidence pack and the desktop splash. Evidence: screenshots of Overview, Run
summary and Issues at 1440×900 in both themes; computed styles; the
Impeccable design detector over `studio/app`; a study of innernet.live.

## Why it reads as "vibe coded"

It is not one bad decision; it is many small, unrelated ones that never
became a system. Each item below is measured, not a matter of taste.

| # | Problem | Evidence | Effect |
|---|---|---|---|
| 1 | **No type scale.** | 8 sizes on the Overview, 5 of them between 12 and 14 px (12, 12.5, 13, 13.5, 14); 5 weights including 650 and 750. | Nothing is clearly more important than anything else, so the eye has no path. |
| 2 | **No typeface.** | `system-ui` → Segoe UI on Windows; mono is whatever the OS has. | The app looks like the OS default, not a product; it also differs per machine. |
| 3 | **Colour used as decoration.** | Each check has its own icon colour (orange, blue, pink, yellow, green, purple); score pills are green while the row says "Issues found" in amber. | Colour stops meaning anything; signals contradict each other. |
| 4 | **A former "Mission Control" theme painted over.** | `--cyan`, `--violet`, `--magenta`, `--grad`, `--glow-*` tokens still exist, all aliased to one blue. | The system has no intent of its own; leftovers leak into components. |
| 5 | **Generated-UI tells.** | Detector: coloured glow shadow, a pulsing "live" dot, an endlessly looping "flow" animation on the active step, decorative stripe gradients, side-tab accent bars, bouncy easing (`cubic-bezier(.2,.9,.3,1.2)`). | These are the exact signatures people recognise as AI-made. |
| 6 | **Everything is a box.** | Run summary: 8 identical metric cards with progress bars; tables, filters and details all in bordered panels; 8 different corner radii (5–12 px, 999px, 50%). | Boxes inside boxes; dense but not organised. |
| 7 | **Competing scroll areas.** | Issues view: page scroll + list scroll + detail scroll + occurrence-list scroll; a stray ▲▼ scroll control sits at the right end of the run tabs. | Hard to use and visibly broken. |
| 8 | **Shouting severity.** | The "every page on every screen" matrix fills every cell with dark red; "Issues found" appears on every row of Overview. | When everything is alarming, nothing is. |
| 9 | **Mono used for labels, not data.** | Run IDs, ETAs, chip counts, step numbers, stage labels all set in mono. | Mono loses its job of marking measured values. |

What is already good and must survive: the information architecture (Overview
→ Run → Issues/Visual/Accessibility/Links), honest states (not tested, needs
review), keyboard support and the command palette, light/dark themes, and
plain-language copy.

## What to take from innernet.live, and what not to

innernet.live is a marketing landing page (warm amber field, a large particle
"flower" of app icons, white pill buttons). QualityLens is a working tool, so
the page cannot be copied; its **discipline** can.

Take:

- **Type at regular weight, tight tracking.** Its 56 px headline is weight 400
  at −2.5 px tracking, not bold. Hierarchy from size and space, not weight.
- **Mono only for measured numbers.** "89.4%", "84.6×", "5 of 10" in large
  mono; everything else in the grotesk.
- **Hairline ledger rows instead of cards.** Its benchmark section has no
  boxes: a ruled list, a number, a claim, and a mono "where it lost" line.
  That is QualityLens's own ethos (evidence, not claims) in visual form.
- **One committed warm colour** used as a field, not sprinkled as accents.
- **Calm, lowercase-friendly voice** and generous space around few elements.
- **Product UI shown at small scale is crisp:** white panels, grey secondary
  text, small pill toggles, a segmented control.

Do not take: the particle art, gradient atmospheres behind content, glassy
chips, or the all-lowercase headings on functional labels (they hurt scanning
in tables and forms).

Its text face (Alte Haas Grotesk) is freeware, not open-licence, so it is out
under the font rule. It also loads Geist and Geist Mono (SIL OFL), which
qualify.

## Fonts (open-licence, bundled offline)

Candidates, all SIL OFL, each paired in the direction sketches:

| Pair | Character | Used in |
|---|---|---|
| Geist + Geist Mono | Closest to innernet; precise, neutral, superb mono numerals. Risk: common in developer tools. | Measured Ledger |
| Host Grotesk + JetBrains Mono | Warmer, slightly wider grotesk; very legible at 13 px; JetBrains Mono has clear 0/O and 1/l. | Survey Sheet |
| Schibsted Grotesk + Martian Mono | Editorial, firm; Martian Mono is wide and technical. | Plate Section |
| Funnel Sans + Commit Mono | Contemporary, compact; Commit Mono is calm and neutral. | Gate Board |

Whichever direction wins, its pair ships as WOFF2 files inside `studio/app`
(no CDN), with tabular figures for all numbers. Reports and the evidence pack
embed the same faces.

## Design system the redesign will deliver

- **Type scale:** 6 steps (12, 13, 14, 16, 20, 28/34 display), 2 weights
  (400, 500). Mono only for values.
- **Colour:** one committed world colour + ink + neutrals tinted from the
  world; status colours (critical, major, minor, clean, not tested) defined
  once, each with a shape or label so colour is never the only signal; both
  themes tuned for WCAG AA.
- **Space and shape:** 4 px base, 3 radii (4, 8, full), hairline rules
  instead of nested panels, one elevation for overlays only.
- **Motion:** 150–250 ms ease-out, no loops, no pulsing; respects
  `prefers-reduced-motion`.
- **Components:** button (primary, secondary, quiet), input, select,
  segmented control, tabs, table (sortable, sticky header, no zebra),
  status label, issue row, detail pane, empty/loading/error states, toast,
  command palette. One scroll region per view.

## Rollout (whole app, as requested)

1. **Foundation:** tokens, fonts, base elements, shell (rail, top bar, command
   palette), and removal of every detector finding.
2. **Core screens:** Overview, New scan, Live run, Run summary, Issues, Visual
   changes, Accessibility, Links.
3. **Remaining screens:** Runs, site page, site map, replay, Monitors, Browser
   journeys, API tests, How it works, Settings.
4. **Outputs:** HTML reports, evidence pack, desktop splash.
5. **Proof:** screenshots of every screen in both themes at 1440 and 1024 px,
   the app's own accessibility check on itself, detector clean, existing
   tests green.

## Decision needed now

Pick a direction on the decision page (http://127.0.0.1:3601/). Each card is a
first-viewport sketch with real data from your runs:

- **Survey Sheet** (the roll): the site as surveyed ground; untested pages
  hatched. Most distinctive; the coverage map does real work.
- **Measured Ledger** (my pick): innernet's benchmark ledger as the app's
  language. Closest to your reference; also the most familiar.
- **Plate Section**: screenshots as registered plates, runs sealed with a
  stamp (the SHA-256 evidence chain made visible).
- **Gate Board**: sites ranked worst-first; a regression stays lit until seen.
- **Category standard**: a Linear/Vercel-class app, done well.

You can also re-roll, steer ("safer", "bolder"), or adopt a declined one.
