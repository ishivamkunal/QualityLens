# QualityLens platform backend

`createPlatform({ root })` returns an HTTP handler: call `await handle(req, res, parsedUrl)` before legacy routes. A handled request returns `true`. It is mounted by `studio/platform-server.js`, which also serves the workspace shell and mounts the legacy engine studio at `/engines` on the same origin and port. Data lives under `platform/data/` and screenshots, traces, and videos are isolated by run UUID. Restarted queued/running records become errors instead of silently passing. Run execution is a single-process queue; this is a local-first vertical slice, not a distributed service.

## API

- GET/POST `/api/v3/projects`; create `{ name, url }`.
- GET `/api/v3/overview`, `/runs`, `/runs/:id`, `/issues`, `/baselines?projectId=...`, `/hars/:id`.
- GET `/api/v3/accessibility?projectId=...` groups axe-core findings by fingerprint with WCAG criteria, severity totals and open/resolved history. POST `/api/v3/accessibility/resolve` with `{ fingerprint, status, note }` records one review decision for every stored finding in that group.
- POST `/api/v3/runs`: `{ projectId, type, browser, viewport, steps, mocks, collection, devices, orientation, colorScheme }`. Types: `visual`, `accessibility`, `web`, `api`, `responsive`. Response 202 is queued. Poll detail for final status.
- GET `/api/v3/runs/:id/artifacts/:name` only serves artifact names in that run's manifest.
- POST `/api/v3/runs/:id/approve` with `{ note }` creates an immutable baseline version keyed by project, URL, engine, and viewport. Approval does not rewrite historical results.
- POST `/api/v3/projects/:id/ignore-regions` with `{ regions: [{ x, y, width, height }] }`. Regions are screenshot CSS pixel coordinates at default scale; full-page comparison excludes these rectangles. Baseline dimensions must match current capture.
- POST `/api/v3/issues/:id/manual` with `{ status: 'open' | 'resolved', note }` updates issue review state. Historical run gates retain original evidence.
- GET `/api/v3/devices` lists Playwright device descriptors. `responsive` captures each requested descriptor independently; it does not operate real devices or synchronized sessions. Firefox mobile contexts fail explicitly.
- POST `/api/v3/har` with `{ projectId, har }` ingests metadata and headers; response bodies and request payloads are dropped. Secret headers and sensitive URL query parameters are redacted.
- GET `/api/v3/ai/status` reports GGUF file magic/size and actual inference runtime probe. POST `/api/v3/ai/summary` with `{ runId }` generates an advisory summary from the stored findings and status.

Web steps support `click`, `fill`, `assertVisible`, `assertText`, each with `selector` and optional `value`. Browser mocks are exact URL overrides scoped to that context, with optional `status`, `contentType`, `body`. API collections accept `{ requests: [{ name, url, method, headers, body, assertions: { status, bodyIncludes } }] }`. API redirects are not followed; configure the final endpoint explicitly. Artifacts may contain application data and must be access controlled before hosting.

## Runtime and limits

Use existing installed Playwright browsers and axe-core. Uninstalled engines produce an error, never a fabricated pass. Visual comparison uses pixelmatch with a default 0.1% changed-pixel gate; `threshold` accepts a fraction. Serious/critical accessibility findings and failed assertions fail quality gates; moderate/minor findings remain reviewable. Accessibility findings carry the axe rule, the WCAG success criteria parsed from its tags and the strictest stated level (A/AA/AAA), and each run records the axe-core version and a severity/level/criteria summary. Guided manual checks are instructions, not automated proof of accessibility conformance. Flakiness detection, persisted suite editing, CI publication, and a public MCP server are not implemented here. Repeated finding fingerprints support failure grouping, but are not a flakiness classifier.

AI defaults to Ollama's OpenAI-compatible `http://127.0.0.1:11434/v1/chat/completions` with `qualitylens-qwen`. Configure `QL_AI_ENDPOINT` and `QL_AI_MODEL`. Remote AI endpoints require explicit `QL_AI_ALLOW_REMOTE=1`. A downloaded GGUF is not an inference server.

`QL_HOSTED=1` rejects private/reserved URL addresses including mixed public/private DNS answers and browser subrequests. This boundary does not pin DNS answers at connection time; public deployment still requires an outbound proxy/firewall against DNS rebinding, authentication, workspace authorization, quotas, encryption, secret retention policy, and a durable multiworker job store. Do not represent this local server as ready for an untrusted public network.

Run `node --test platform/platform.test.js platform/accessibility.test.js platform/browser.test.js` with localhost networking and installed Chromium available.

Additional endpoints: GET/POST /api/v3/collections stores named API request definitions. Raw authentication headers and request bodies are omitted; secretHeaders map header names to QL_SECRET_* environment variable references. POST runs may use collectionId. GET /api/v3/reliability and overview.reliability group stable run specs and retain outcome/run provenance. outcomeInconsistency is a review signal, never proof of flakiness. POST /api/v3/ai/suggest uses the same grounded advisory inference path to propose reviewable tests. POST /runs/:id/manual-checks persists checks with id/status/note. Optional run gates maxErrors, maxSerious, maxModerate are nonnegative integer budgets. A visual capture lacking a baseline has needs-review status and a nonpassing gate. Immutable baseline versions include browser runtime version and viewport. Hosted execution is disabled until external worker isolation is implemented.
