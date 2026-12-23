# Finding your way around QualityLens

QualityLens is one dashboard at `http://localhost:7891`. It is organised as
**websites → runs → one run page with tabs**. Everything you can open is one
of these places.

```
Overview ──► a website's latest run ──► Summary | Issues | Visual changes | Accessibility | Links
   │                                        │
New scan ──► (running) ──► the new run ─────┘
   │
Runs ──► any run ──► (same tabs)          History ◄── "History" on any run page
```

## The menu

| Item | Go here to… |
|---|---|
| **Overview** | See every website at a glance, the ones that need attention first. Click a row to open that site's latest issues. A running scan appears as a banner at the top. |
| **New scan** | Check a website: list its pages (or discover them, or import a sitemap), choose checks and screen sizes, start. Saved setups are in the menu at the top of the page. |
| **Runs** | Find any past run; filter by website or result. |
| **Monitors** | Run a saved setup on a schedule and see alerts. |
| **Browser journeys**, **API tests** | Script a user flow, or check an API endpoint. |
| **How it works**, **Settings** | The guide, how the score is worked out, engine status, CI commands. |

## A run page

While a scan runs it has a progress page (open it from the top-bar chip or the
Overview banner); when it finishes it links to the new run. Every finished run
has the same header: website name, when it
ran, how long it took, how many pages and screens, the score and the result.
On the right: a menu to **switch to another run** of the same website, and
**History** (that site's scores over time and its quality budgets).

| Tab | Use it to… |
|---|---|
| **Summary** | See the score per check, budgets, which page on which screen has problems (click a cell for that page's replay), Core Web Vitals, screenshots, the full reports, and whether the run's evidence is intact. Download the evidence pack here, or the results as JUnit, SARIF or CSV for other tools. |
| **Issues** | Work through problems, worst first. Filter on the left, read and act on the right: compare screenshots, mask an area, approve a visual change, ignore, accept or open a ticket. Keys: `j`/`k` move, `[`/`]` page, `i` ignore, `a` accept, `t` ticket, `u` undo, `m` compare mode. |
| **Visual changes** | Scan every changed region at once; approve a change that repeats on many pages in one click. |
| **Accessibility** | WCAG 2.2 A/AA failures by rule with fixes, the checks a person must do, and an overlay on the screenshot. |
| **Links** | See which links to fix and on which pages, then a map of how the pages connect. |

## Moving fast

* `Ctrl K` or `/` opens search: type a website, a page, an issue or a screen
  name and press Enter.
* The status chip in the top bar shows a running scan; click it to watch.
* Old links (from PR comments, monitor alerts, evidence packs) still work:
  they open the matching tab of the run.

## What changed in the redesign

Findings, Accessibility, Site map and Live used to be separate menu items,
each with its own way of choosing a run. They are now tabs of the run page,
so the run is chosen once. The 3D "site city" view was removed: it repeated
the Links graph in a form that was hard to read precisely. See
`modernization/13-ui-redesign.md`.
