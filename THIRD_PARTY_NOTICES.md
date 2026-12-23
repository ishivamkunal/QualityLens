# Third-party notices

QualityLens is MIT-licensed (see `LICENSE`). It builds on the work below,
each under its own licence. Nothing here is relicensed.

## Bundled and vendored

| Component | Use | Licence |
|---|---|---|
| BackstopJS (vendored fork, `forks/backstopjs`) | visual capture and comparison runner | MIT — `forks/backstopjs/LICENSE`, copyright Garris Shipon and contributors |
| Playwright / playwright-core | browser automation | Apache-2.0 |
| Chromium headless shell (bundled in the Windows installer under `browsers/`; downloaded by Playwright on first use in a source checkout) | browser engine | BSD-3-Clause and others; the full credits ship beside the binary as `LICENSE.headless_shell` |
| Lighthouse | performance, SEO and best-practice audits | Apache-2.0 |
| axe-core | WCAG accessibility rules | MPL-2.0 — unmodified; source at https://github.com/dequelabs/axe-core |
| pngjs, pixelmatch | reading and comparing screenshots | MIT, ISC |
| ExcelJS | spreadsheet export | MIT |
| Geist and Geist Mono (bundled in `studio/app/fonts`, `desktop/splash/fonts`, and embedded in generated reports) | interface and report typefaces | SIL Open Font License 1.1 — licence text in `studio/app/fonts/OFL.txt` |
| chalk | terminal colour | MIT |
| dotenv | `.env` loading | BSD-2-Clause |
| Node.js (bundled runtime in the desktop installer) | JavaScript runtime | MIT and others, see https://github.com/nodejs/node/blob/main/LICENSE |

## Server edition (`deploy/`)

| Component | Use | Licence |
|---|---|---|
| `seccomp-chromium.json`, from Playwright | the system calls Chromium's sandbox needs | Apache-2.0, unmodified |
| Caddy (pulled as its official image, not redistributed) | HTTPS and certificates | Apache-2.0 |
| Node.js official image, Debian based (base of the image you build) | runtime | MIT and others |

The full licence text of each npm package ships in its folder under
`node_modules/`. `sbom/installer-npm.cdx.json` lists all 401 npm packages
the Windows installer ships, with their declared licences.

Licences in the installer that are not MIT, ISC, BSD or Apache-2.0:

| Package | Licence | Note |
|---|---|---|
| `sentry` 0.50.0 (Sentry CLI) | FSL-1.1-Apache-2.0 | Source-available; each release becomes Apache-2.0 after two years and forbids competing use until then. Pulled in by Lighthouse through `@sentry/node` → `@sentry/bundler-plugins`; QualityLens never runs it. **Needs a legal review before distribution.** |
| `glob`, `minimatch`, `minipass`, `lru-cache`, `path-scurry`, `@isaacs/nonrecursive-glob-match` | BlueOak-1.0.0 | Permissive (OSI-approved) |
| `tslib` | 0BSD | Permissive |
| `axe-core` | MPL-2.0 | File-level copyleft; shipped unmodified |
| `buffers` 0.1.1 | none declared | No licence in its package, README or files (reached through `exceljs` → `unzipper` → `binary` → `buffers`). Unlicensed code is "all rights reserved" by default: **needs review or replacement** |

## Native engine (`native/`) and desktop app (`desktop/`)

Rust crates, all permissive (MIT and/or Apache-2.0, some also BSD or
Unicode-3.0): anyhow, clap, png, rayon, regex, reqwest, scraper, serde,
serde_json, sha2, hmac, tokio, tokio-util, url, tauri, tauri-build,
windows-sys and their dependencies. `cargo tree --manifest-path native/Cargo.toml`
lists them with versions.

## Optional local model

`models/` may hold Qwen3-4B (GGUF) for the optional local assistant. It is
not part of the source tree or the installer and is Apache-2.0 licensed,
see `models/LICENSE`.
