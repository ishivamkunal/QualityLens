"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const http = require("http");
const { Store } = require("./store");
const { validateUrl, redact } = require("./security");
const { execute, gate } = require("./runner");
const { reliability } = require("./reporting");
test("budget gates enforce selected moderate allowance and preserve outcome provenance", () => {
  assert.equal(
    gate([{ severity: "moderate" }], { maxModerate: 0 }).passed,
    false,
  );
  assert.equal(gate([{ severity: "error" }], { maxErrors: 1 }).passed, true);
  const common = {
    projectId: "project",
    type: "api",
    browser: "chromium",
    viewport: { width: 800, height: 600 },
    spec: {
      collection: {
        requests: [
          {
            url: "https://example.test",
            headers: { Authorization: "first-secret" },
          },
        ],
      },
    },
  };
  const trends = reliability([
    { ...common, id: "first", createdAt: "2026-10-01", status: "passed" },
    {
      ...common,
      id: "second",
      createdAt: "2026-10-02",
      status: "failed",
      spec: {
        collection: {
          requests: [
            {
              url: "https://example.test",
              headers: { Authorization: "second-secret" },
            },
          ],
        },
      },
    },
  ]);
  assert.equal(trends.length, 1);
  assert.equal(trends[0].outcomeInconsistency, true);
  assert.equal(trends[0].provenFlakiness, false);
  assert.equal(trends[0].history[1].runId, "second");
  assert.ok(!JSON.stringify(trends).includes("secret"));
});
test("store writes concurrent records atomically and rejects traversal", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-store-"));
  try {
    const store = new Store(root);
    await store.init();
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        store.put("runs", { id: `run-${i}`, status: "queued" }),
      ),
    );
    assert.equal((await store.list("runs")).length, 25);
    assert.equal((await new Store(root).get("runs", "run-4")).status, "queued");
    assert.throws(() => store.file("runs", "../secret"));
    assert.equal(
      (await fs.readdir(path.join(root, "runs"))).filter((n) =>
        n.endsWith(".tmp"),
      ).length,
      0,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
test("URL policy permits local development and blocks hosted SSRF targets and mixed DNS", async () => {
  assert.equal(
    await validateUrl("http://localhost:1234/"),
    "http://localhost:1234/",
  );
  for (const url of [
    "file:///tmp/a",
    "https://u:p@example.com",
    "http://127.0.0.1",
    "http://[::1]",
    "http://169.254.169.254",
    "http://10.0.0.1",
  ])
    await assert.rejects(validateUrl(url, true));
  await assert.rejects(
    validateUrl("http://example.test", true, async () => [
      { address: "8.8.8.8" },
      { address: "192.168.1.2" },
    ]),
  );
  assert.equal(
    await validateUrl("https://public.test", true, async () => [
      { address: "8.8.8.8" },
    ]),
    "https://public.test/",
  );
});
test("HAR redaction removes secret header values and URL query secrets", () => {
  const result = redact({
    request: {
      url: "https://a.test/?token=secret",
      headers: [
        { name: "Authorization", value: "Bearer secret" },
        { name: "Accept", value: "text/html" },
      ],
    },
    cookie: "a=b",
  });
  assert.ok(!JSON.stringify(result).includes("Bearer secret"));
  assert.ok(!result.request.url.includes("token=secret"));
  assert.equal(result.request.headers[1].value, "text/html");
});
test("gate fails serious findings but records moderate issues without failure", () => {
  assert.equal(
    gate([{ severity: "moderate", title: "Manual review" }]).passed,
    true,
  );
  assert.equal(
    gate([{ severity: "serious", title: "Contrast" }]).passed,
    false,
  );
});
test("API execution persists actual assertions and fails mismatches", async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200);
    res.end('{"ok":true}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-api-"));
  try {
    const run = {
      id: "test-run",
      type: "api",
      spec: {
        collection: {
          requests: [
            {
              name: "wrong status",
              url: `http://127.0.0.1:${server.address().port}`,
              assertions: { status: 201, bodyIncludes: "ok" },
            },
          ],
        },
      },
      findings: [],
      artifacts: [],
    };
    await execute(
      run,
      { id: "project" },
      { store: new Store(root), dataRoot: root, hosted: false },
    );
    assert.equal(run.status, "failed");
    assert.equal(run.findings.length, 1);
    const report = JSON.parse(
      await fs.readFile(
        path.join(root, "artifacts", "test-run", "api-report.json"),
      ),
    );
    assert.equal(report[0].status, 200);
    assert.equal(report[0].checks[1].passed, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
});
