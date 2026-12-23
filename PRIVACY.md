# Privacy statement

## Short version

QualityLens runs on your computer. There is no account, no telemetry, no
analytics and no crash-report upload. We do not receive your URLs, screenshots,
findings, credentials or site headers.

If your organisation runs the server edition, setups and results are kept on
that server instead, and the people who run it can read them. We still receive
nothing.

## What is stored locally

- **Saved setups** — the scan form, with passwords and site headers removed.
  Windows: `%APPDATA%\com.qualitylens.desktop\saved-configs`.
- **Runs** — screenshots, HTML and JSON reports, logs, baselines, the SHA-256
  evidence chain, and a browser session-cookie file during an active run.
  Windows: `%APPDATA%\com.qualitylens.desktop\backstop_data`. Uninstalling the
  app does not delete this folder; remove it yourself if you want the data
  gone.
- On a Mac both are under
  `~/Library/Application Support/com.qualitylens.desktop/`.
- **Workspace records** (optional v3 preview) — under `qualitylens-data/`.

## Network traffic

- **Target sites you choose.** Every page, link, image, sitemap and audit
  request goes from your machine to the host named in the URL. Credentials are
  only sent to the origin they belong to.
- **First browser install.** Installed builds carry a headless Chromium shell.
  If it is missing, the app downloads it from Playwright's CDN once and tells
  you on screen.
- **Optional local model.** With `QL_ASK=1`, a compact digest of run findings
  is sent to the model endpoint you configure, which defaults to localhost.
  Setting `QL_AI_ALLOW_REMOTE=1` is the only way to send that digest off the
  machine, and the UI states when it happens.
- Nothing else is uploaded. Generated reports are self-contained HTML files.

## Credentials

Passwords, allowlist headers and one-time login details are used in memory and
in the run's child-process environment only. They are stripped from saved
setups, logs, reports and the evidence pack. URL userinfo is removed before
anything is written. See `SECURITY.md` for the exact rules and opt-in flags.

## Removing your data

Uninstall the app, then delete the `%APPDATA%\com.qualitylens.desktop` folder
(on a Mac, `~/Library/Application Support/com.qualitylens.desktop`) if you no
longer want your setups or results. No server-side copy exists. On the server
edition, ask whoever runs it; it also stores your email address, a password
hash and an activity log of who did what.
