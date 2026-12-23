# Install QualityLens on a laptop and test it

Two ways to run it. Use the installer to test what users will get; use the
source checkout when you also want to change code.

## A. Installer (Windows)

1. Copy `desktop/target/release/bundle/nsis/QualityLens_3.1.0_x64-setup.exe`
   to the laptop (USB, cloud drive). About 146 MB. It contains everything:
   Node, the Rust engine `qlens.exe`, the dashboard and a headless Chromium.
2. Run it. A local build is unsigned and Windows shows "Windows protected
   your PC": **More info → Run anyway**. A signed release names its verified
   publisher, but SmartScreen may still warn on a new release until it has
   built reputation (see `RELEASE.md`). It installs for your user only; no administrator rights
   needed. Signing requires a code-signing certificate; see `RELEASE.md`.
3. Start **QualityLens** from the Start menu. The dashboard opens in its own
   window. The installer includes a pinned headless Chromium shell, so the
   first start works offline. If those browser files are missing, the app
   downloads them once (about 270 MB) and says so on screen. Screenshots use
   Google Chrome or Microsoft Edge when one is installed.

Where things are kept:

| What | Where |
|---|---|
| Saved setups | `%APPDATA%\com.qualitylens.desktop\saved-configs` (kept on uninstall) |
| Runs, screenshots, reports | `%APPDATA%\com.qualitylens.desktop\backstop_data\` (kept on uninstall; delete the folder yourself to remove it) |

Uninstall from **Settings → Apps → Installed apps → QualityLens**.

## B. From source (Windows, macOS or Linux)

Needs Node 22.19+ and Git. Rust is optional (without it the JavaScript engines are used).

```powershell
git clone <your repository> QualityLens
cd QualityLens
npm install
npx playwright install chromium
npm run native:install        # optional: needs Rust (https://rustup.rs)
npm run studio
```

Open the address it prints (default http://localhost:7891).

## Smoke test (10 minutes)

Do these in order on a fresh install. Each line says what you should see.

| # | Do | Expect |
|---|---|---|
| 1 | Overview | Empty table with one **New scan** button. No errors. |
| 2 | New scan → `https://books.toscrape.com/` → all checks → Launch | Live progress; finishes in 1–3 minutes. |
| 3 | Open the run → **Summary** | A score, a result badge, timings. |
| 4 | **Issues** tab | Findings grouped by check, each with a severity and the page it is on. |
| 5 | **Links** tab | "Nothing to fix" or a short list to fix, then a map of the pages. |
| 6 | **Accessibility** tab | axe results; the overlay draws boxes on the screenshot. On **Summary** the Accessibility row has a score, not "Could not run". |
| 7 | Run the same scan again (visual on) | **Visual changes**: no changes (the site did not change). Any change here is a false alarm: note it. |
| 8 | Theme button (top right) | Light, dark, system; text stays readable. |
| 9 | Ctrl K | Command palette opens; type "runs", Enter. |

## Thorough test with known answers

Each site below has answers known in advance, so you can tell right from wrong.

| Check | Site | The right answer |
|---|---|---|
| Accessibility | `https://www.w3.org/WAI/demos/bad/before/home.html` | Many violations (missing alt text, low contrast, missing labels). The "after" version, `.../after/home.html`, should show far fewer. |
| Broken links and images | `https://the-internet.herokuapp.com/broken_images` | 2 broken images. |
| Status codes | `https://the-internet.herokuapp.com/status_codes` | Links to 200/301/404/500 pages: 404 and 500 reported as broken, 301 as redirect. |
| Password-protected site | `https://the-internet.herokuapp.com/basic_auth` | Without a password: "guarded". With the site's published demo login (shown on its home page) under Access → Password-protected site: loads. |
| Visual change | Your own site: baseline, change one heading or colour, run again | Exactly that change reported, with the element named. Nothing else. |
| Live vs staging | New scan → compare two addresses | Differences between the two sites, element by element. |
| Monitors | Save a setup, Monitors → add it, **Run now** | An alert only when something new or worse appears. |
| Lighthouse | Any public page, performance on | Scores within a few points of PageSpeed Insights for the same page (desktop). |

Repeat step 7 of the smoke test five times on two or three of your own
sites. More than one false visual change in those runs is a bug: send the run.

## Sites behind Akamai, Cloudflare or other bot protection

QualityLens runs a real browser (Chromium, new headless mode) and presents
the same browser identity everywhere: the current Chrome version and your
operating system in the user-agent and in the client-hint headers. It does
not disguise itself further; bot managers also look at network-level and
behaviour signals that no header can change.

If a page still answers 403, the run says so by name, for example
"HTTP 403 from Akamai bot protection", and marks the page **not tested**
instead of broken.

For a site you own or test for a client, the dependable fix is an allowlist:

1. Ask whoever runs the CDN to allow requests that carry a secret header,
   for example `X-QA-Allow: <long random value>`. Akamai Bot Manager,
   Cloudflare WAF custom rules and Imperva all support this.
2. In QualityLens: New scan → Access → **Site headers**, one `Name: value`
   per line.
3. The header goes only to the site's own addresses (never to analytics or
   CDNs on the page) and is never saved. For monitors, set `QL_SITE_HEADERS`
   in `.env` (see `.env.example`).

## Report a problem

Open the run, copy its address, and note: what you did, what you expected,
what you saw. On the run's **Summary**, under "Full reports", **Download
evidence pack** gives a zip with the settings and results you can attach.
