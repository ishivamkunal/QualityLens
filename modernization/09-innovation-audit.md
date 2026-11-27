# 9. Innovation audit

Date 2026-11-27. Method: walked every screen of the current build with real
data (random9128: 16 pages × 2 screens, 166 findings), then compared each
workflow with the products that do it best. Every idea names what it borrows,
what is already built, and a rough size (S ≤ 1 day, M 2–4 days, L a week+).

## What the walk-through showed

| Observation | Evidence | Why it matters |
|---|---|---|
| Findings are a list of occurrences, not issues | 166 findings; 16 are the same "twitter.com → HTTP 520" link on 16 pages | Reviewers wade through repeats; real problems drown |
| No memory between runs | Nothing says *new*, *fixed* or *regressed*; a known problem looks the same every run | The core question after a deploy ("did we break anything?") has no direct answer |
| No triage state | A finding cannot be marked *ignored*, *accepted* or *ticketed* | The same false alarm returns forever |
| Visual changes stop at pixels | Regions are boxed, but nothing says *which element* changed or *that the same header change appears on 30 pages* | Approving one sitewide change takes 30 decisions |
| Site map becomes a hairball past ~40 pages | Labels overlap in the force graph | The most striking screen is unreadable on real sites |
| Score ring counts up for 3+ s | Screenshot 3 s after load still showed 36 of 91 | Feels slow; mid-animation values mislead |
| Runs only happen when you press the button | No schedule, no alerts | QualityLens catches regressions only if someone remembers to look |

## Ideas, ranked

### Tier 1 — changes what the product *is* (build these first)

| # | Idea | Borrowed from | Built today? | Size |
|---|---|---|---|---|
| 1 | **Issues, not findings.** Fingerprint every finding (engine + rule + normalised target + selector) and group occurrences: "Broken link to twitter.com — 16 pages". Counts, affected pages and screens, first seen / last seen. | Sentry issue grouping | No (flat list) | M |
| 2 | **Since last run.** Each run compared with the previous run of the same site: *New*, *Fixed*, *Regressed*, *Still open*. Overview leads with "3 new problems since yesterday". Score delta per engine. | Sentry regressions, Lighthouse CI compare, Ahrefs "new / fixed issues" | Score delta only | M |
| 3 | **Triage that sticks.** Mark an issue *Ignore (reason)*, *Accepted risk*, *Ticketed (link)* or *Fixed — verify*. Stored by fingerprint, so it survives across runs; ignored issues stop counting against the score but stay visible. Keyboard: `i` ignore, `a` accept, `t` ticket. | Sentry resolve/ignore, Linear triage, Superhuman keys | No | M |
| 4 | **Visual root cause.** At capture time record the bounding box, selector and text of visible elements; map each changed region to the element(s) under it: "`.price` text `$29` → `$35`", "`img.hero` src changed", "`nav` moved 12 px down". | Applitools Root Cause Analysis | Regions only | L |
| 5 | **One decision for a sitewide change.** Group visual changes whose region crops are identical across pages ("header changed on 30 pages") and approve or reject them together. | Chromatic / Percy batch review | Approve one or all | M |

### Tier 2 — the "jaw on the floor" interface

| # | Idea | Borrowed from | Built today? | Size |
|---|---|---|---|---|
| 6 | **Command palette (`Ctrl K`).** Jump to any site, run, page or issue; run actions ("Re-run failed pages", "Approve all header changes", "Open Lighthouse for /checkout"). | Linear, Raycast, Vercel | No | S |
| 7 | **Change contact sheet.** Every changed region of a run as a zoomed tile grid (before / after / diff per tile); scan 50 changes in ten seconds, click to open in context. | Figma version compare, Applitools grid | Per-finding slider only | S |
| 8 | **Comparison modes.** Slider (have it), onion-skin opacity, blink (auto-flip 2×/s, the astronomer's trick that makes 1-px shifts pop), side-by-side with synchronised zoom and pan. | Percy, Kaleidoscope, Figma | Slider | S |
| 9 | **Run replay.** Per page: filmstrip of the load, network waterfall, console, stabiliser steps and gate evidence on one timeline. "Why did this capture look like that?" answered without rerunning. | Playwright Trace Viewer, Chrome DevTools Performance | Evidence recorded, not shown | M |
| 10 | **Readable site map at any size.** Cluster by URL section (`/catalogue/*` as one bubble that expands), labels only on hover or zoom, edges bundled, nodes sized by issues and coloured by health. Optional 3D "site city": one building per page, height = issues, colour = health. | Ahrefs site structure, CodeCity, Obsidian graph | Force graph, no clustering | M (2D) / L (3D) |
| 11 | **Quality timeline.** Per site: score and Core Web Vitals over every run with deploy markers, a run picker strip, and "what changed" on hover. | Vercel Speed Insights, Datadog | Small trend sparkline | S |
| 12 | **Page × screen heatmap.** Matrix of every page against every screen, each cell coloured by worst finding; spot "only fails on phones" instantly. | BrowserStack, Sauce Labs | Radar only | S |
| 13 | **Motion polish.** Score ring in < 600 ms, staggered card entrance, live run as a "mission control" with each page tile flipping from radar sweep to screenshot as it completes; respects reduced motion. | Linear, Vercel deploy view | Partly | S |

### Tier 3 — always-on and team-ready

| # | Idea | Borrowed from | Built today? | Size |
|---|---|---|---|---|
| 14 | **Monitors.** Schedule a saved setup (hourly / nightly / on a cron); the desktop app sits in the tray and sends a native notification only on *new* or *regressed* issues. | Datadog Synthetics, Checkly, UptimeRobot | No | M |
| 15 | **Budgets that fail a run.** Per site: LCP ≤ 2.5 s, no new serious a11y issues, visual change ≤ N regions; the CLI exits 1 and the run shows which budget broke. | Lighthouse CI budgets, bundlesize | Pass/fail per engine | S |
| 16 | **Pull-request comment.** CI posts one comment: score delta, new/fixed issues, a contact sheet of visual changes, evidence chain hash. | Percy / Chromatic GitHub checks, Lighthouse CI | CLI only | M |
| 17 | **Evidence pack.** One shareable signed HTML/PDF: executive summary, issues, screenshots, and the run's seal and chain so a client can verify nothing was edited. | Siteimprove reports, notarised audit logs | Separate per-engine reports | M |
| 18 | **One-click ticket.** Issue → GitHub/Jira markdown with screenshot crop, steps, selector, and the evidence hash; copy or open a prefilled new-issue URL (no tokens needed). | Sentry → Jira, Marker.io | No | S |
| 19 | **Flake detection.** A visual or health failure is re-captured once automatically; a pair that passes on retry is marked *flaky* and the zone is suggested as a mask. | Chromatic, Cypress flaky detection | No | M |
| 20 | **Draw-to-ignore.** Drag a rectangle on a screenshot to mask a carousel or timestamp; saved to the setup as a region or the element's selector. | Percy / Applitools ignore regions | Masks by selector in config only | S |

### Tier 4 — the frontier

| # | Idea | Borrowed from | Built today? | Size |
|---|---|---|---|---|
| 21 | **Ask your runs (local model).** "Which product pages lost accessibility since Monday?" answered from run data by the local Qwen model, with links to the exact issues; it never decides pass/fail. | Datadog Bits AI, Sentry Seer | Local model wired for summaries | M |
| 22 | **Fix suggestions.** For contrast failures, compute the nearest passing colour; for missing alt text, draft text from the image (local model) for a human to accept. | axe DevTools, Stark | No | M |
| 23 | **Accessibility overlay.** On the page screenshot: failing elements outlined, focus order drawn as numbered path, landmarks shaded. | Accessibility Insights, Polypane | List view | M |
| 24 | **Crawl diff.** New, removed and redirected pages between runs; orphan pages from the sitemap. | Ahrefs Site Audit | No | S |

## Recommendation

Build Tier 1 items 1–3 first as one piece: a fingerprinted issue store with
run-to-run state and triage. Everything else (palette actions, monitors that
alert only on *new* issues, PR comments, budgets, evidence packs) depends on
knowing what is new, fixed or ignored. Pair it with the cheap, high-visibility
UI items 6, 7, 8 and 13 so the upgrade is felt immediately.

Then item 4/5 (visual root cause and batch approval), which no local tool
offers today and is the strongest differentiator against hosted visual
testing services.
