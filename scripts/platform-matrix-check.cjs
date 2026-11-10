const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execute } = require("../platform/runner");
const { Store } = require("../platform/store");
(async () => {
  const root = path.resolve("docs/platform-release/matrix");
  const store = new Store(root);
  await store.init();
  const fixture = http.createServer((q, r) => {
    r.writeHead(200, { "Content-Type": "text/html" });
    r.end(
      '<!doctype html><html lang="en"><title>Browser matrix fixture</title><main><h1 id="result">Ready</h1></main></html>',
    );
  });
  await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
  const results = [];
  try {
    for (const browser of ["chromium", "firefox", "webkit"]) {
      const run = {
        id: `matrix-${browser}`,
        type: "web",
        browser,
        viewport: { width: 800, height: 600 },
        findings: [],
        artifacts: [],
        spec: {
          steps: [
            { action: "assertText", selector: "#result", value: "Ready" },
          ],
        },
      };
      await execute(
        run,
        {
          id: "matrix-fixture",
          url: `http://127.0.0.1:${fixture.address().port}`,
        },
        { store, dataRoot: root, hosted: false },
      );
      assert.equal(run.status, "passed");
      results.push({
        browser,
        version: run.browserVersion,
        status: run.status,
        artifacts: run.artifacts.map((a) => a.kind),
      });
    }
    await fs.writeFile(
      path.join(root, "results.json"),
      JSON.stringify(results, null, 2),
    );
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await new Promise((r) => fixture.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
