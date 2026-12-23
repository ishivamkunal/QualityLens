# Release process

## What is automated

Pushing a `v*` tag runs `.github/workflows/release.yml`:

1. Build and test the native engine for Windows, Linux and macOS, package it
   with `LICENSE` and `THIRD_PARTY_NOTICES.md`, and upload the archives.
2. On Windows, install Node dependencies and the pinned headless Chromium
   shell, stage the application and build the app executable
   (`tauri build --no-bundle`).
3. If a signing method is configured: sign `qualitylens-desktop.exe` and the
   bundled `qlens.exe`, re-record `qlens.exe.sha256` (signing changes the
   file), build the NSIS installer from those signed files (`tauri bundle`),
   sign the installer, and verify all three signatures and their RFC 3161
   timestamps. Signing secrets are passed only to the signing steps, never to
   `npm ci` or the build.
4. Create a **draft** GitHub release with every artifact and `SHA256SUMS`
   (computed after signing). Publish only after the smoke test below passes.
   An unsigned build is marked with a workflow warning; do not publish it.

`npm run desktop:build` does the same staging/build step locally.

## Choosing a signing method (read this before buying a certificate)

Since 2024, **EV no longer bypasses SmartScreen**: Microsoft removed the
special treatment, so EV and OV build reputation the same way ([Microsoft](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)). Paying the EV premium solely for a warning-free first run is
not justified. Expect warnings on new files for several weeks and hundreds of
clean installs; sign every release with the **same identity** so publisher
reputation carries forward ([Microsoft](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)).

| Method | SmartScreen | Key handling | Notes |
|---|---|---|---|
| Microsoft Store (MSIX) | No warning; Microsoft re-signs | Microsoft | Most reliable, but you give up direct EXE distribution. |
| **Azure Artifact Signing** (formerly Trusted Signing) | Reputation builds; initial warning | HSM, no local token | ~$10/month, identity validation, OIDC from GitHub Actions. Organisations in US/CA/EU/UK and more; **individuals only US/CA**. Recommended for non-Store distribution. |
| OV/EV from a CA (DigiCert, Sectigo, SSL.com, Certum) | Reputation builds; initial warning | Hardware token or CA cloud HSM | Needed outside Artifact Signing regions or when a customer requires a specific CA/EV. Typically $150–300/yr (OV), $400+ (EV). |
| Legacy PFX in CI secrets | Only for certificates issued before 2023-06-01, or internal/test certs | PFX file | CA/B Forum now requires keys to be generated and used in certified hardware. Do **not** export a new public cert to a PFX for CI. |

Sources: [Tauri Windows signing](https://v2.tauri.app/distribute/sign/windows/),
[Microsoft code-signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options),
[Microsoft SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation),
[Azure artifact-signing-action](https://github.com/azure/artifact-signing-action).

### Recommended setup: Azure Artifact Signing

1. Create an Azure Artifact Signing account and complete identity validation.
2. Create a certificate profile and an Entra app registration. Add a
   **federated credential** for GitHub Actions (OIDC) so no long-lived secret
   is stored.
3. Add repository secrets: `AZURE_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`,
   `AZURE_CERTIFICATE_PROFILE`, `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`,
   `AZURE_SUBSCRIPTION_ID`.
4. Add the repository variable `SIGNING_MODE` = `azure`.
5. Push a `v*` tag. The workflow signs the installer with a timestamp from
   `http://timestamp.acs.microsoft.com` and verifies it with `signtool`.
   Artifact Signing certificates are short-lived (72 hours), so timestamping
   is essential.

The action runs only on Windows runners and uses OIDC; the job has
`id-token: write` for this reason. An alternative is Tauri's
`bundle.windows.signCommand` with `artifact-signing-cli` if you want signing
to happen inside `tauri build` instead of as a separate step.

### Alternative: CA certificate with hardware or cloud signing

A USB token usually cannot be attached to GitHub-hosted runners. Use a
self-hosted Windows runner with the token, a CA cloud-signing service with a
human login step, or a cloud HSM integration. Never paste a new certificate's
private key into a CI secret. If you have a **legacy or internal** PFX, the
workflow's fallback path (repository variable `SIGNING_MODE` = `pfx`) accepts
`SIGNING_CERTIFICATE_BASE64`, `SIGNING_CERTIFICATE_PASSWORD` and optional
`SIGNING_CERTIFICATE_SHA1`; `scripts/sign-pfx.ps1` timestamps with DigiCert's
RFC 3161 server and the workflow verifies afterwards.

## Mac: Developer ID and notarisation

macOS refuses downloaded apps that are not signed and notarised. You need an
[Apple Developer Program](https://developer.apple.com/programs/) membership (99
USD a year). Then, in GitHub → Settings → Secrets and variables → Actions:

| Name | Kind | Value |
|---|---|---|
| `APPLE_CERTIFICATE_BASE64` | secret | the *Developer ID Application* certificate, exported as `.p12`, base64 |
| `APPLE_CERTIFICATE_PASSWORD` | secret | the password of that `.p12` |
| `APPLE_SIGNING_IDENTITY` | secret | `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_API_KEY_P8` | secret | an App Store Connect API key with the Developer role |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | secret | shown beside that key |
| `MAC_SIGNING` | variable | `on` |

The mac job then signs every program inside the app first
(`scripts/mac-sign-stage.sh`), then the app, notarises it and the `.dmg`, and
runs `scripts/mac-smoke.sh`. With `MAC_SIGNING` unset the job is skipped and the
release has no Mac download. **This job has never run**: expect to fix small
things the first time, and try it with an `-rc` tag.

## Verify manually

```powershell
Get-ChildItem desktop\target\release\bundle\nsis\*setup.exe | ForEach-Object {
  Get-AuthenticodeSignature $_.FullName | Format-List Status,StatusMessage,SignerCertificate
}
```

`signtool verify /pa /v <installer>` must exit 0. Check that the signature
remains valid after the certificate expires — that is what the timestamp is
for.

## Release-candidate acceptance

1. Install on a clean Windows machine with no prior app data.
2. A signed installer shows your verified publisher; a first run may still
   show a SmartScreen "unrecognized app" warning until reputation builds —
   tell early adopters to confirm the publisher and source.
3. Start the app: the dashboard opens without a browser download.
4. Run the ten-minute smoke test in `INSTALL-AND-TEST.md`.
5. Close and reopen: saved setups and the previous run are still present.
6. Uninstall and reinstall: results under
   `%APPDATA%\com.qualitylens.desktop\backstop_data` survive.
7. Verify an artifact: `qlens verify <run folder>` exits 0. With
   `QL_EVIDENCE_KEY` set, the seal reports `signed: yes`.

## Versioning

Keep `package.json`, `desktop/Cargo.toml`, `native/Cargo.toml` and
`desktop/tauri.conf.json` on the same version before tagging. A test fails if
they differ.
