# 7. Product and release guidance

## Positioning (only what is proven today)

**Lead message:** *Check a whole website in a real browser on your own machine — broken links, staging leaks, browser errors, WCAG accessibility, layout, Lighthouse and visual changes — with nothing uploaded.*

Proven and safe to say:

* Runs locally; QualityLens code contains no telemetry (`01-fact-sheet.md`). Traffic goes only to the sites being checked. Say "we found no telemetry in our code"; do not promise anything about third-party dependencies you have not traced.
* One dashboard covers discovery (crawl/sitemap), eight checks, live progress, a findings explorer, a site map and baseline review.
* The visual comparator is bit-for-bit identical to the previous engine and was 7.9–12.6× faster with ~9× lower peak memory on the benchmarks in `06-validation.md` — quote these figures with that hardware and those workloads, never as general multipliers.
* Accessibility checks use axe-core against WCAG 2.2 A/AA and say plainly that automation covers only part of WCAG.

Do **not** claim yet: "pure Rust", "no Node required", "single binary", "zero flakiness", "near-zero false positives", a desktop app, or parity with cloud device farms (WebKit ≠ Safari on Apple hardware) or visual-AI products.

## Audience (hypotheses to validate)

Web and digital agencies running pre-launch checks; QA and front-end engineers needing a CI gate; regulated teams (the gate and sign-in features came from pharma sites) that cannot upload screenshots to a cloud service. Validate with 5–10 interviews and a pilot before investing in a hosted add-on.

## Composite score

Present it as a prioritisation aid with the published formula (How it works page, `engines/report/insights.js`). Always show raw counts next to it. Do not reuse the "94/100" example from the proposal.

## Comparison pages — claims that need sources first

| Competitor | Safe framing | Must verify, with date and source |
|---|---|---|
| BackstopJS | QualityLens builds on a fork (MIT) and adds gates, scans, a review UI and a faster comparator | Upstream issue numbers (#1625, #1587, #1588, #1344, #1586, #1330, #820, #604) exist and still describe current behaviour before citing them |
| Percy / BrowserStack, Applitools | Local vs hosted; you keep screenshots | Current pricing, features and AI capabilities |
| Screaming Frog | Crawl + browser checks in one run | Its current JavaScript rendering, licence limits and price |

## Packaging caveats

* Today the product needs Node ≥ 20, the Playwright browsers (downloaded at install) and, optionally, the `qlens` binary. The BackstopJS fork is vendored, so a clone installs with `npm ci`.
* Ship `qlens` as prebuilt per-platform binaries from CI (`05-plan.md` task 3). Users should not need Rust.
* A desktop installer will be dominated by the bundled browser; measure before advertising a size.

## Licensing (choices, not legal advice)

* The repository currently has **no licence** (A2). Nothing should be published until one is chosen.
* Third-party obligations found: BackstopJS **MIT** (keep its LICENSE in the fork); Lighthouse and Playwright **Apache-2.0** (keep notices); axe-core **MPL-2.0** (file-level copyleft: unmodified distribution is fine, modifications to its files must stay MPL and their source available); Rust crates are MIT/Apache-2.0/ISC.
* **Permissive (MIT or Apache-2.0):** easiest adoption and contribution; anyone can build a hosted competitor. Apache-2.0 adds an explicit patent grant.
* **AGPL-3.0:** hosted competitors must share their changes; deters some companies from adopting or contributing. A common pattern is an AGPL or permissive open core plus a separately licensed hosted team add-on.
* No licence files were added or changed in this work.

## Launch sequence (after A1, A2 and prebuilt binaries)

1. A 60-second demo: paste a URL → Discover → Launch → live matrix → findings → site map.
2. A reproducible benchmark repo (`bench/` scripts + public screenshot set) so others can rerun the numbers.
3. Post where self-promotion is allowed and on-topic (Show HN, relevant subreddits' showcase threads, Rust and QA communities); answer questions, do not cross-post the same text everywhere.
4. Sponsorship (GitHub Sponsors / Open Collective) can start at launch; keep any hosted reporting/team history add-on separate from the local product and never move existing local features behind it.
