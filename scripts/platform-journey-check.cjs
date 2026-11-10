const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");
const { start } = require("../studio/platform-server");
(async () => {
  const out = path.resolve("docs/platform-release/journey");
  fs.mkdirSync(out, { recursive: true });
  const app = start({ port: 7905, dataRoot: path.join(out, "data") });
  await new Promise((r) =>
    app.server.listening ? r() : app.server.once("listening", r),
  );
  let changed = false;
  const fixture = http.createServer((req, res) => {
    if (req.url === "/api/check") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(
      `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>QualityLens validation fixture</title><style>body{font:18px system-ui;padding:32px;background:#fff;color:#17233a}button{padding:12px;background:#164bd9;color:white;border:0}main{max-width:600px}img{width:32px;height:32px}</style></head><body><main><h1>Release validation ${changed ? "changed" : "fixture"}</h1><p>This page exists only to validate QualityLens.</p><label>Account name <input id="name"></label><button id="continue" onclick="document.querySelector('#result').textContent='Confirmed'">Continue</button><p id="result">Waiting</p><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZcFoAAAAASUVORK5CYII="></main></body></html>`,
    );
  });
  await new Promise((r) => fixture.listen(7906, "127.0.0.1", r));
  const base = "http://127.0.0.1:7905";
  const request = async (uri, body) => {
    const r = await fetch(base + "/api/v3" + uri, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json();
    assert.ok(r.ok, JSON.stringify(j));
    return j;
  };
  const wait = async (id) => {
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const r = await request("/runs/" + id);
      if (!["queued", "running"].includes(r.status)) return r;
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error("Run timeout");
  };
  const browser = await chromium.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const results = [];
  try {
    await page.goto(base);
    await page.locator("#content h1").waitFor();
    await page.locator("[data-add-project]").first().click();
    await page
      .locator("#project-form [name=name]")
      .fill("Release validation fixture");
    await page
      .locator("#project-form [name=url]")
      .fill("http://127.0.0.1:7906");
    const created = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/v3/projects") && r.request().method() === "POST",
    );
    await page
      .locator("#project-form button")
      .filter({ hasText: "Create project" })
      .click();
    const project = await (await created).json();
    await page.locator("#project-dialog").waitFor({ state: "hidden" });
    const first = await wait(
      (await request("/runs", { projectId: project.id, type: "visual" })).id,
    );
    assert.equal(first.status, "needs-review");
    await request("/runs/" + first.id + "/approve", {
      note: "Approved synthetic fixture baseline",
    });
    const second = await wait(
      (await request("/runs", { projectId: project.id, type: "visual" })).id,
    );
    assert.equal(second.status, "passed");
    assert.equal(second.visual.diffPixels, 0);
    results.push({ type: "visual", status: second.status, diffPixels: 0 });
    changed = true;
    const changedRun = await wait(
      (
        await request("/runs", {
          projectId: project.id,
          type: "visual",
          threshold: 0,
        })
      ).id,
    );
    assert.equal(changedRun.status, "failed");
    results.push({
      type: "visual-change",
      status: changedRun.status,
      diffPixels: changedRun.visual.diffPixels,
    });
    const web = await wait(
      (
        await request("/runs", {
          projectId: project.id,
          type: "web",
          steps: [
            { action: "fill", selector: "#name", value: "Fixture" },
            { action: "click", selector: "#continue" },
            { action: "assertText", selector: "#result", value: "Confirmed" },
          ],
          mocks: [
            {
              url: "http://127.0.0.1:7906/api/check",
              body: { ok: "mock" },
              status: 200,
            },
          ],
        })
      ).id,
    );
    assert.equal(web.status, "passed");
    results.push({ type: "web", status: web.status });
    const accessibility = await wait(
      (await request("/runs", { projectId: project.id, type: "accessibility" }))
        .id,
    );
    assert.equal(accessibility.status, "failed");
    assert.ok(accessibility.findings.some((f) => f.ruleId === "image-alt"));
    await request("/runs/" + accessibility.id + "/manual-checks", {
      checks: [
        {
          id: "keyboard",
          status: "passed",
          note: "Validated fixture tab order",
        },
      ],
    });
    results.push({
      type: "accessibility",
      status: accessibility.status,
      findings: accessibility.findings.length,
    });
    const collection = await request("/collections", {
      name: "Fixture API",
      projectId: project.id,
      requests: [
        {
          name: "Check endpoint",
          url: "http://127.0.0.1:7906/api/check",
          method: "GET",
          assertions: { status: 200, bodyIncludes: "ok" },
        },
      ],
    });
    const apiRun = await wait(
      (
        await request("/runs", {
          projectId: project.id,
          type: "api",
          collectionId: collection.id,
        })
      ).id,
    );
    assert.equal(apiRun.status, "passed");
    results.push({ type: "api", status: apiRun.status });
    const responsive = await wait(
      (
        await request("/runs", {
          projectId: project.id,
          type: "responsive",
          browser: "chromium",
          devices: ["iPhone 13", "Pixel 5"],
        })
      ).id,
    );
    assert.equal(responsive.status, "passed");
    assert.equal(responsive.devices.length, 2);
    assert.equal(responsive.devices[0].hasTouch, true);
    assert.ok(responsive.devices[0].deviceScaleFactor > 1);
    results.push({
      type: "responsive",
      status: responsive.status,
      devices: responsive.devices,
    });
    await request("/har", {
      projectId: project.id,
      har: {
        log: {
          entries: [
            {
              request: {
                method: "GET",
                url: "http://127.0.0.1:7906/api/check?token=fixture-secret",
                headers: [{ name: "Authorization", value: "fixture-secret" }],
              },
              response: { status: 200 },
              time: 4,
            },
          ],
        },
      },
    });
    const hars = await request("/hars");
    assert.ok(!JSON.stringify(hars).includes("fixture-secret"));
    results.push({ type: "har", redacted: true });
    await page.reload();
    await page.locator("#content h1").waitFor();
    await page.screenshot({
      path: path.join(out, "populated-overview.png"),
      fullPage: true,
    });
    await page.locator('[data-page="visual"]').first().click();
    await page.locator('[data-run="' + changedRun.id + '"]').click();
    await page.locator("#viewer img").first().waitFor();
    await page.screenshot({
      path: path.join(out, "visual-review.png"),
      fullPage: true,
    });
    await page.locator('[data-page="responsive"]').first().click();
    await page.locator('[data-run="' + responsive.id + '"]').click();
    await page.locator(".device-frame").first().waitFor();
    await page.screenshot({
      path: path.join(out, "responsive-lab.png"),
      fullPage: true,
    });
    const ai = await request("/ai/summary", { runId: changedRun.id });
    assert.ok(ai.summary.length > 0);
    assert.equal(ai.advisory, true);
    results.push({
      type: "ai",
      model: "qualitylens-qwen",
      summary: ai.summary,
      evidenceIds: ai.evidenceIds,
    });
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(out, "results.json"),
      JSON.stringify({ fixture: true, results, errors }, null, 2),
    );
    console.log(JSON.stringify({ results, errors }, null, 2));
  } finally {
    await browser.close();
    await app.close();
    await new Promise((r) => fixture.close(r));
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
