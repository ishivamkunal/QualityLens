# Third-party notices

QualityLens is MIT-licensed (see `LICENSE`). It builds on the work below,
each under its own licence. Nothing here is relicensed.

## Bundled and vendored

| Component | Use | Licence |
|---|---|---|
| BackstopJS (vendored fork, `forks/backstopjs`) | visual capture and comparison runner | MIT — `forks/backstopjs/LICENSE`, copyright Garris Shipon and contributors |
| Playwright / playwright-core | browser automation | Apache-2.0 |
| Chromium (downloaded by Playwright on first use) | browser engine | BSD-3-Clause and others, see `chrome://credits` |
| Lighthouse | performance, SEO and best-practice audits | Apache-2.0 |
| axe-core | WCAG accessibility rules | MPL-2.0 — unmodified; source at https://github.com/dequelabs/axe-core |
| ExcelJS | spreadsheet export | MIT |
| chalk | terminal colour | MIT |
| dotenv | `.env` loading | BSD-2-Clause |
| Node.js (bundled runtime in the desktop installer) | JavaScript runtime | MIT and others, see https://github.com/nodejs/node/blob/main/LICENSE |

The full licence text of each npm package ships in its folder under
`node_modules/`.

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
