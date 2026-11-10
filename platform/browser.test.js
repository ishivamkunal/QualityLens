"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const path = require("path");
const os = require("os");
const http = require("http");
const { execute } = require("./runner");
const { Store } = require("./store");
test("real Chromium axe and visual baseline capture create reviewable artifacts", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-browser-"));
  const store = new Store(root);
  await store.init();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(
      '<!doctype html><html lang="en"><head><title>QualityLens fixture</title></head><body><main><h1>Fixture</h1><img src="data:image/png;base64,a"><button id="test">Continue</button></main></body></html>',
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const project = {
    id: "fixture",
    url: `http://127.0.0.1:${server.address().port}/`,
    ignoreRegions: [],
  };
  const run = (type) => ({
    id: `${type}-${Date.now()}`,
    type,
    browser: "chromium",
    viewport: { width: 800, height: 600 },
    spec: {},
    findings: [],
    artifacts: [],
  });
  try {
    const accessibility = run("accessibility");
    await execute(accessibility, project, {
      store,
      dataRoot: root,
      hosted: false,
    });
    assert.ok(accessibility.findings.some((f) => f.ruleId === "image-alt"));
    assert.equal(accessibility.status, "failed");
    assert.ok(accessibility.artifacts.some((a) => a.kind === "trace"));
    assert.ok(accessibility.artifacts.some((a) => a.kind === "annotated"));
    assert.ok(accessibility.findings.some((f) => f.boundingBox));
    assert.ok(accessibility.accessibilityHighlights.highlighted > 0);
    assert.equal(
      accessibility.accessibilityHighlights.highlighted +
        accessibility.accessibilityHighlights.omitted,
      accessibility.findings.length,
    );
    const altFinding = accessibility.findings.find(
      (f) => f.ruleId === "image-alt",
    );
    assert.ok(altFinding.wcag.criteria.includes("1.1.1"));
    assert.equal(altFinding.wcag.level, "A");
    assert.ok(accessibility.accessibility.engine.version);
    assert.equal(
      accessibility.accessibility.summary.total,
      accessibility.findings.length,
    );
    const first = run("visual");
    await execute(first, project, { store, dataRoot: root, hosted: false });
    assert.equal(first.visual.needsBaseline, true);
    assert.equal(first.status, "needs-review");
    assert.equal(first.gate.passed, false);
    assert.ok(first.browserVersion);
    await store.put("baselines", {
      id: "baseline",
      key: first.baselineKey,
      runId: first.id,
      version: 1,
    });
    const second = run("visual");
    await execute(second, project, { store, dataRoot: root, hosted: false });
    assert.equal(second.visual.diffPixels, 0);
    assert.equal(second.status, "passed");
    assert.ok(second.artifacts.some((a) => a.kind === "diff"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }
});
