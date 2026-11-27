# 10. Evidence report: is QualityLens correct and useful?

Measured 2026-11-27 on one machine (Windows 11 Home, Intel i7-10750H, 12
threads, 16 GB). Every number below names the file in `validation/out/` it
comes from; the scripts that produce them are in `validation/` (see
`validation/README.md`). Tables marked "before" were measured on the code as
it stood at commit `9f5d489`; "after" on the code in this change.

## Verdict

| Detector | Before | After | Verdict |
|---|---|---|---|
| Visual pass/fail (injected faults, 136 cases) | P 92.1 %, R 97.2 %, F1 0.946 | **P 100 %, R 98.1 %, F1 0.991** | Correct. Keep |
| False alarms (200 unchanged repeats, 10 real pages) | **18.0 %** (36/200) | **0.0 %** (0/200, 95 % CI 0–1.9 %) | Fixed |
| Root cause: names the changed element and says what changed | 53.3 % | **76.4 %** | Useful; 1 px moves still weak |
| Root cause on real deploys (Wayback, 28 text claims) | — | **28/28 verified**, mentions 31 % of changed lines | Precise, incomplete |
| Grouping the same change across pages | P 56.3 %, R 100 % | **P 100 %, R 100 %** | Fixed |
| Flake detection (40 trials) | 40/40 | 40/40; moving element named 15/15 | Correct. Keep |
| Links (233 real links + 12 constructed) | 100 % / 100 % | unchanged | Correct; matches or beats lychee |
| Accessibility (701 W3C ACT cases) | P 98.7 %, R 70.1 % | P 85.2 %, R 82.1 % with "check by hand" items | As good as axe-core, by construction; automated testing finds 6 of 19 failed criteria on the W3C BAD demo |
| Lighthouse | rank agreement 0.80 with Lighthouse CI | unchanged | Agrees on order; one page differs widely (unexplained) |
| Budgets | — | follow from the above; "check by hand" items excluded | Correct by construction |
| Ask your runs (18 questions) | 16/18 | 18/18, median 13 s | Works on simple questions; off by default |
| The app's own accessibility (15 screens) | 10 axe violations | **0** in light and dark; every control keyboard-reachable | Fixed |

Escaped bugs: **N/A** — no ticket history was available, so "how many past
escaped bugs would have been caught" could not be measured.

## Method

**Ground truth, nothing invented.**

* *Fault injection* (`validation/fault-injection.cjs`): 14 real pages
  (books.toscrape.com ×4, biharunpacked.com ×5, the-internet.herokuapp.com ×3,
  W3C BAD before/after). On each, 10 scripted mutations of a randomly chosen
  visible element (seeded): text, colour, hide, remove, insert, 1 px shift,
  image swap, font size, a non-visual attribute, and none. The answer for each
  case is known: the first eight must fail with the element named, the last
  two must pass. Captures use the product's own stabiliser, element map and
  native comparison engine with the shipped strict profile
  (`validation/lib/capture.cjs`).
* *Repeat runs* (`repeat-and-flake.cjs`): 10 real pages captured 21 times with
  nothing changed; every repeat compared with the first. Any "fail" is a false
  alarm by construction.
* *Flake*: pages that randomise by design (the-internet `/dynamic_content`,
  `/challenging_dom`), static pages, and static pages with an injected ticking
  clock; 5 trials each.
* *Real deploys* (`wayback.cjs`): consecutive Internet Archive snapshots of
  w3.org/WAI, python.org, gov.uk and biharunpacked.com; truth is the visible
  text of each archived document.
* *Links* (`links.cjs`): every link on 4 real pages, truth = the server's
  answer to curl; plus 12 constructed URLs with known status.
* *Accessibility* (`a11y.cjs`): the 701 W3C ACT Rules test cases for the 52
  rules axe-core implements; the W3C BAD demo against W3C's own evaluation.
* *Lighthouse* (`lighthouse.cjs`): mobile, median of 3, product vs Lighthouse
  CI 0.14 (Lighthouse 12.1) on 5 pages.

Confidence intervals are Wilson 95 %. Precision = of the things flagged, how
many were real; recall = of the real things, how many were flagged.

## Visual comparison

### Fault injection
Files: `fault-injection.json` (before), `fault-injection-after.json` (after).

| | Before | After |
|---|---|---|
| True positives | 105 | 106 |
| False positives | 9 | **0** |
| False negatives | 3 | 2 |
| True negatives | 19 | 28 |
| Precision | 92.1 % | **100 %** |
| Recall | 97.2 % | **98.1 %** (93.5–99.5 %) |
| F1 | 0.946 | **0.991** |

All 9 "before" false positives were on biharunpacked.com and came from the
page moving by itself (below). Per mutation, after the fixes:

| Mutation | Cases | Detected | Located | Described correctly |
|---|---|---|---|---|
| text | 14 | 13 | 13 | 13 |
| colour | 14 | 13 | 13 | 13 |
| hide | 14 | 14 | 10 | 10 |
| remove | 14 | 14 | 14 | 12 |
| insert | 14 | 14 | 13 | 12 |
| 1 px shift | 14 | 14 | 2 | 2 |
| image | 10 | 10 | 10 | 9 |
| font size | 14 | 14 | 11 | 10 |
| none / attribute only | 28 | 0 flagged | — | — |

The weak spot is a 1 px nudge of one element: always detected, rarely named.
The page-wide "layout shift" heuristic still claims it. Recorded as the top
remaining root-cause fix.

### False alarms
Files: `repeat-and-flake.json` (before), `repeat-and-flake-after.json` (after).

| Page | Before (strict) | After (strict) |
|---|---|---|
| books.toscrape.com ×2, the-internet tables, W3C BAD, w3.org/WAI, python.org, gov.uk | 0/140 | 0/140 |
| biharunpacked.com home, /districts/gaya/, /economy/ | **36/60** (up to 29,658 px) | **0/60** (0 px) |
| **All** | **36/200 = 18.0 %** (13.3–23.9 %) | **0/200 = 0.0 %** (0–1.9 %) |

Causes, found by locating the changed pixels: a looping background video that
the stabiliser paused but did not rewind, and an animated SVG logo loaded
through `<img>` whose CSS animation the page's freeze rule cannot reach.
The tolerant profile went from 18/200 to 0/200 as well.

**Not measured:** the second machine. Only this PC was available, so the
cross-machine false-alarm rate is unknown.

### Real deploys (Wayback Machine)
File: `wayback.json`. 13 snapshot pairs.

* Every pair whose visible text changed was reported as changed: **8/8**.
* Two gov.uk pairs with no change passed with 0 px.
* Three w3.org/WAI pairs with no text change failed (6,402–122,307 px). The
  archive's rendering or images may have changed; without a ground truth for
  non-text changes these are **unresolved**, not counted either way.
* Text claims ("text 'a' → 'b'") made by root cause: **28/28** match the
  archived documents. Root cause mentions on average **31 %** of the changed
  lines: what it says is right, but it does not say everything.

### Grouping
Same file as fault injection, 91 screenshot pairs with the same change on
several pages. Precision 56.3 % → **100 %**; recall 100 % → 100 %. The
"before" errors grouped unrelated noise on biharunpacked.com pages under one
"looks different" signature; such generic summaries are no longer grouped.

### Flake detection
40 trials, 40 correct, before and after (`repeat-and-flake*.json`). On pages
with an injected clock, the product named the clock as the moving element in
15/15 trials.

## Links
File: `links.json`.

| | Precision | Recall | n |
|---|---|---|---|
| QualityLens end to end (4 real pages) | 100 % | 100 % | 233 |
| Native engine, constructed URLs | 100 % | 100 % | 12 |
| JavaScript engine, constructed URLs | 100 % | 100 % | 12 |
| lychee 0.24.2, same inputs | 91.7 % | 100 % | 243 |

Where they disagree, and who is right:

| URL | QualityLens | lychee | Who is right |
|---|---|---|---|
| the-internet `/status_codes/301` | ok (301) | failed | Arguable: a 301 with no target. QualityLens treats a redirect answer as reachable |
| three pages answering 401 | blocked (needs access) | failed | QualityLens: the link works for someone who can sign in |

w3.org answers curl with 403, so its links were left out of the truth set.

## Accessibility
Files: `a11y.json`, `a11y-bad.json`.

QualityLens runs axe-core, so it inherits axe's accuracy. On the W3C ACT test
cases (701 cases, 52 rules):

| | Precision | Recall |
|---|---|---|
| Violations only (as before) | 98.7 % | 70.1 % |
| Violations + "check by hand" items (after) | 85.2 % | 82.1 % |
| AAA-only rules removed (QualityLens checks A/AA) | 98.7 % | 75.5 % |

The "check by hand" items are now shown as minor issues a person must
confirm; they never move the score or budgets. Misses that remain are
mostly rules no automated tool decides alone: captions, transcripts, bypass
blocks, duplicate IDs, header cells.

On the W3C BAD demo, W3C lists 19 failed A/AA criteria. QualityLens found 5;
pa11y (HTML_CodeSniffer) found 5; together 6 (31.6 %). **Automated
accessibility testing is a floor, not an audit**, and the product says so.

*axe-core CLI* was not run separately: it is the same engine the product
embeds. pa11y with HTML_CodeSniffer was used as the independent second tool.

## Lighthouse and field data
File: `lighthouse.json`. Mobile, median of three runs.

| Page | QualityLens | Lighthouse CI | Note |
|---|---|---|---|
| python.org | 88 | 79 | |
| gov.uk | 97 | 78 | LHCI measured CLS 0.565, QualityLens 0; QualityLens's own three runs ranged 76–98. **Unresolved** |
| biharunpacked.com | 62 | 63 | |
| books.toscrape.com | 99 | 99 | |
| w3.org/WAI | refused (Cloudflare 403 challenge) | 26 | QualityLens is right: LHCI scored the challenge page |

Rank agreement (Spearman) 0.80. Lighthouse 13.6 (product) and 12.1 (LHCI)
differ in scoring weights, so scores are not expected to match exactly.

**Chrome UX Report field data: not available.** The keyless PageSpeed
Insights API returned no quota on every attempt. Comparing lab LCP with field
LCP needs an API key (see "What needs you").

## Stress

File: `stress.json` (script `stress.cjs`), driven end to end through the
dashboard's own API.

| Case | What happened | Verdict |
|---|---|---|
| **Login-gated page** (local fixture, HTTP Basic auth, generated test password) | With credentials: page checked (HTTP 200). Without: reported **down** with the browser's reason (`ERR_INVALID_AUTH_CREDENTIALS`), not passed. A real 401 page (the-internet `/basic_auth`) without credentials: the same. The test password was found in **0** files under `backstop_data/` afterwards | Correct |
| **Single-page app** (demo.playwright.dev TodoMVC), baseline then compare | No visual change reported; the same 3 accessibility findings both times; 26 s per run | Correct |
| **Cookie wall** (www.gov.uk) | The first attempt **failed outright**: gov.uk's Content-Security-Policy blocked the stabiliser's injected styles. Fixed (capture browsers bypass the page CSP; regression test added). After the fix: two runs, no visual change. The cookie banner is **in** the capture: the built-in consent handler does not dismiss gov.uk's banner (a custom selector under Access does) | Fixed; banner handling is a known gap |
| **A/B test** (the-internet `/abtest`, variant chosen at random per visit), 5 baseline-and-compare runs | Change reported in 2/5 runs (when the variant differed from the baseline). The flake check called one of those two unstable and the other stable: a variant that stays the same across two back-to-back captures looks like a real change | Expected; the product cannot tell an A/B variant from a regression by itself. Pin the variant (cookie) or mask the area |
| **Crawl** (`qlens crawl`, books.toscrape.com) | 1,044 pages discovered in 66 s, all answering 200; the crawler marked its result partial before its 1,200-page and 600 s limits (reason not recorded) | Fast; partial flag needs a reason |
| **500-page scan** (links + page health) | 500/500 scanned, 0 failed, 498 healthy, 2 needs review; 10,625 links, all verified in the browser (all 200) | Correct |

**Where the time goes** (500-page scan, 655 s in total, 1.31 s per page):

| Stage | Seconds | Share |
|---|---|---|
| Visiting pages in the browser (load, stabilise, collect links, health) | ~634 | 97 % |
| Link check (only addresses the browser had not already verified) | 7 | 1 % |
| Health report, sealing, reports | ~14 | 2 % |

Browser page visits dominate; the Rust engines are not the bottleneck.

**Memory:** the script samples the working set of every `node`, Chrome and
`qlens` process on the machine, which includes the user's own browser. Idle
before the crawl: 7.0 GB. Peak during the 500-page scan: 7.7 GB, so QualityLens
added **about 0.7 GB** at peak (mean 7.3 GB). The crawl itself added 22 MB.
A per-process measurement would be more exact.

The 500-page **site city** performance was not measured: the city was cut
(see below).

## Ask your runs
Files: `ask-eval.json`, `ask-eval-after.json`. 18 questions generated from
the same data the model reads, answers computed from that data.

| | Before | After |
|---|---|---|
| Correct | 16/18 | **18/18** |
| Errors | 2 counts off by one or two | — |
| Median time | 14.7 s | 13.3 s |

Model: qwen3.5 4B on this computer. The fix gives the model precomputed
totals instead of making it count. n = 18 is small (95 % CI for 18/18:
82–100 %) and the questions are simple lookups the dashboard already shows.
**Decision: kept, off by default** (`QL_ASK=1`), labelled experimental.

## The app's own usability and accessibility
File: `app-a11y.json`. Every screen of the dashboard, axe-core WCAG 2.2 A/AA
in light and dark themes, then keyboard only (Tab through the whole screen).

| | Before | After (redesign) |
|---|---|---|
| axe violations | 10 (missing select names, unlabelled charts, heading order, empty header, scroll region, contrast) | **0** in light and dark, 15 screens |
| Controls reachable by keyboard | all but collapsed settings (expected) | all |
| Visible focus on every stop | yes | yes |
| Command palette (Ctrl K) opens, focuses, closes with Esc | yes | yes |
| Old addresses redirect | — | 4/4 |

**Screen reader (NVDA): not done.** It needs a person; the protocol is in
`12-usability-protocol.md`. The five-person moderated usability test is
written but not run.

The redesign (`13-ui-redesign.md`) replaced the "mission control" look
(animated star field, neon gradients, glows) with a calm light/dark system,
and folded six top-level screens into one run page with tabs.

## Security
Details: `11-threat-model.md` and `validation/out/security/`.

| Check | Result |
|---|---|
| Probes of the local server | cross-site POST 403, `Sec-Fetch-Site: cross-site` 403, DNS rebinding 403, path traversal 403/404, listens on 127.0.0.1 only |
| npm audit (production) | 0 vulnerabilities |
| cargo audit (both crates) | 0 vulnerabilities; desktop has 5 unmaintained and 1 unsound warning in Linux-only GTK crates |
| cargo deny | pass |
| Semgrep | 19 findings; 2 real, both fixed (shell spawn; credentials re-sent over unverified TLS) |
| OWASP ZAP baseline (passive) | 0 fail, 63 pass, 5 warn; 2 fixed (frame-ancestors, Permissions-Policy). Active scan not run: it would delete data |
| SBOM | CycloneDX for the Rust crates (189, 255) and the 401 npm packages the installer ships |
| Licences | `sentry` 0.50.0 (FSL-1.1, via Lighthouse) and `buffers` 0.1.1 (no licence) need legal review |

## Fixes, ranked by measured impact

| # | Fix | Measured effect | Evidence |
|---|---|---|---|
| 1 | Rewind paused videos; freeze animated SVG images | False alarms 18.0 % → 0.0 %; precision 92.1 % → 100 % | `repeat-and-flake*.json`, `fault-injection*.json` |
| 2 | Paint `content-visibility: auto` sections in captures | A whole section of biharunpacked.com rendered blank, so changes in it were invisible. Of the 13 misses in the intermediate run, 2 were this bug | `fault-injection-after-svg.json` → `fault-injection-after.json` |
| 3 | Element map skips unpainted elements (closed `<details>`) | The other 11 of those 13 misses were mutations of elements inside closed `<details>`: laid out, never painted, so no visible change (a harness truth error the product shared). Root cause can no longer name them. Recall after #1–#3: 98.1 % | same; `tests/validation-fixes.test.cjs` |
| 4 | Bypass the page CSP in capture browsers | Visual capture of www.gov.uk failed outright; now two clean runs. Any site with a strict style CSP was affected | `stress.json`, `tests/validation-fixes.test.cjs` |
| 5 | Root-cause wording (removed/inserted by absence, 1 px moves, named shifts) | Described correctly 53.3 % → 76.4 % | `fault-injection*.json` |
| 6 | Don't group generic "looks different" changes | Grouping precision 56.3 % → 100 % | `fault-injection*.json` |
| 7 | Show axe "needs review" items as "check by hand" | ACT recall 70.1 % → 82.1 % (precision 98.7 % → 85.2 %) | `a11y.json` |
| 8 | Never send credentials over unverified TLS; `--strict-tls` | Credential leak closed in both link engines | Semgrep, tests |
| 9 | Dashboard accessibility and redesign | 10 → 0 violations; 6 places → 1 run page | `app-a11y.json` |
| 10 | Ask gets precomputed totals | 16/18 → 18/18 | `ask-eval*.json` |
| 11 | Absolute changed-pixel floor (4 px) in the strict profile | Catches small changes on long pages that 1 % misses; 0 new false alarms | `floor-sweep-fault-injection.json` |

Next fixes by expected impact:

1. Name the element in a 1 px nudge (2/14 today).
2. Dismiss common government and CMP cookie banners (gov.uk's is captured today).
3. Record why a crawl stops early.

## What to cut

| Feature | Evidence | Decision |
|---|---|---|
| 3D site city | Repeats the Links graph; cannot be read precisely; needs mouse or orbit keys; no usage evidence | **Cut** (route redirects to Links) |
| Ask your runs | 18/18 on simple lookups, 13 s each, needs a local model most users won't have; the dashboard shows the same facts instantly | **Kept, off by default** |
| Ambient effects (star field, radar, confetti, glowing ring) | No information; cost contrast and attention | **Cut** |
| Separate Findings / Accessibility / Site map / Live menu items | Each chose a run separately; confusing | **Folded into the run page** |

Nothing else was cut: every remaining detector measured correct.

## Not done, and why

| Asked for | Status |
|---|---|
| False alarms on two machines | One machine only (the user's PC) |
| Escaped bugs caught | N/A: no ticket history |
| Percy / Applitools comparison | Not run: paid trials declined |
| Chrome UX Report comparison | Not run: needs a PageSpeed Insights API key |
| Windows Sandbox install | Not possible: Windows 11 **Home** has no Sandbox |
| CI on three operating systems | Not run: needs a push to GitHub (the user pushes) |
| Login-gated pages on real third-party sites | Not done: entering credentials into third-party sites is not allowed; a local login fixture with generated test values was used instead |
| Five-person usability test, NVDA | Protocol written; needs people |

## What needs you

1. **A code-signing certificate** for the Windows installer (unsigned today).
2. **A PageSpeed Insights API key** to compare lab metrics with Chrome UX Report field data.
3. **Percy or Applitools** tokens, if you want that comparison.
4. **A second machine, or a push to GitHub** so the three-OS CI matrix and the cross-machine false-alarm run can happen.
5. **Five users and an NVDA session** for the usability protocol.
6. **Your escaped-bug tickets** (any tracker export) to measure what would have been caught.
7. **A legal view** on `sentry` (FSL-1.1) and `buffers` (no licence) in the installer.
8. **Your test data:** validation runs created projects named `validation_*`, `lab` and `isolation_probe` in `backstop_data/projects/`. Say if they should be deleted.
