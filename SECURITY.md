# Security notes (3.1.x)

## Supported versions

Only the latest 3.1.x release receives security fixes. Older builds should be
upgraded, not patched in place.

## Reporting a vulnerability

Report privately through the repository's **Security → Report a
vulnerability** button (GitHub private vulnerability reporting). Do not open a
public issue with exploit details. Include the version (shown under
**Settings → Version**), what you did, and what you saw.

## The local server

- The desktop app binds the Node server to `127.0.0.1` on an OS-assigned port.
- API and report requests are checked against the `Host` header, the `Origin`
  header and `Sec-Fetch-Site`; cross-site requests, foreign Host values and
  traversal attempts are refused.
- All HTML reports are self-contained and make no network requests.
- `QUALITYLENS_MODE=hosted` is a control-plane preview only: it refuses to
  execute target scans or models from public requests. Running scans for a
  team over the internet is the job of the server edition below.

## The server edition (`server/`, `deploy/`)

For one organisation, or customers you know. `deploy/README.md` has the setup.

- Only the gateway is reachable. It handles sign-in, sessions and roles; each
  workspace has its own engine process on the loopback interface, which answers
  only requests that carry a random key made at start.
- Passwords are stored as salted scrypt hashes, session cookies as SHA-256
  hashes. After 10 tries on one account, or 30 from one address, sign-in waits
  15 minutes.
- Outgoing traffic can only leave through the egress filter. It resolves each
  name itself, refuses private, loopback, link-local and cloud-metadata
  addresses, and connects to the address it checked, so a name cannot change
  between the check and the connection. The app container has no other route.
- The browser runs in Chromium's own sandbox, as an unprivileged user, in a
  read-only container without capabilities it can use.
- Reports quote text from the websites tested, so they open in a sandboxed
  origin and cannot act as the person reading them.
- `node server/selfcheck.js` in the app container tests these promises and
  fails if one is broken. Run it after every update.

Limits: all workspaces share one container and one kernel, so this is not a
safe way to sell scans to strangers. There is no single sign-on or automatic
provisioning yet. Someone who administers the server can read all results.

## Credentials and secrets

- Basic-auth passwords, inner-login credentials and site headers are passed to
  child processes in the per-run environment. They are not written to saved
  setups, run plans, reports or the evidence pack.
- Userinfo embedded in a target URL (`https://user:pass@host`) is stripped at
  ingestion before any file is written. Use the dedicated access fields.
- Site headers are scoped to the hosts of the pages being checked. Redirects to
  another origin, TLS retries without certificate verification, and the
  crawler-UA retry do not carry credentials or site headers. This is enforced
  in both the JavaScript and Rust engines and covered by tests.
- Session cookies captured after a one-time login are written to the results
  folder while a run is active and cleared when it ends. Treat that folder as
  sensitive for the duration of a run.
- The tool does not evade bot protection. A page that refuses the browser is
  reported as **not tested** and fails the quality gate.

## Evidence integrity

- Every finished run is hashed into a SHA-256 chain (`qlens verify <run>`).
  Without a key this proves that files did not change; it does not prove who
  produced them.
- For authenticity, set `QL_EVIDENCE_KEY` to a secret held outside the scanned
  machine. The seal then becomes an HMAC-SHA-256 signature; a wrong key fails
  verification. Keep that key offline and rotate it if it is exposed.

## Deliberate opt-in switches

All are off by default and should be treated as a change in trust boundary:

| Setting | Effect |
|---|---|
| `QL_ASK=1` | Enables the local "Ask your runs" model feature. |
| `QL_AI_ALLOW_REMOTE=1` | Allows a non-local model endpoint; a digest of run findings is sent to it. |
| `QA_AUDIT_AUTH_MODE=all-origins` | Legacy Lighthouse mode that sends a basic-auth header to every origin a page loads. Prefer the default scoped mode. |
| `allowPrivate` on `/api/crawl` | Permits a private, loopback or link-local crawl seed. The dashboard sends it only when you explicitly discover such a URL. |
| `QL_NATIVE_BIN`, `CHROME_PATH` | Override which native binary or browser executable runs. |

## Known limits

- A check that could not run on a page is reported as such and the run says so.
  It is not counted as clean.
- Automated accessibility checks cover a subset of WCAG. A clean axe or
  Lighthouse result is evidence, not a declaration of conformance.
- Anyone with local access to your computer account can read files in the app
  data folder. Use OS-level account separation for sensitive engagements.
- A prompt-injection payload in scanned page content could influence the
  optional local-model feature. Always verify claims against the linked
  evidence; the model never decides pass or fail.
