"use strict";
// End-to-end accessibility workspace check: a real axe scan through the platform
// API, then the grouped workspace view rendered in Chromium. Writes evidence to
// docs/platform-release/evidence so the review screen can be inspected.
require("dotenv").config();
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { start } = require("../studio/platform-server");

const fixture = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Accessibility fixture</title></head><body><main><h1>Checkout</h1><img src="data:image/png;base64,iVBORw0KGgo="><p>Confirm the order to continue.</p><button id="pay">Pay now</button></main></body></html>`;

async function api(base, method, pathname, body) {
  const response = await fetch(base + pathname, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  if (!response.ok)
    throw new Error(`${method} ${pathname} → ${response.status} ${text}`);
  return payload;
}

async function waitForRun(base, id) {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    const detail = await api(base, "GET", `/api/v3/runs/${id}`);
    if (["passed", "failed", "error"].includes(detail.status)) return detail;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("Run did not finish in time");
}

(async () => {
  const out = path.resolve("docs/platform-release/evidence");
  fs.mkdirSync(out, { recursive: true });
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ql-a11y-ui-"));
  const fixtureServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(fixture);
  });
  await new Promise((resolve) => fixtureServer.listen(0, "127.0.0.1", resolve));
  const target = `http://127.0.0.1:${fixtureServer.address().port}/`;
  const app = start({ port: 0, dataRoot });
  await new Promise((resolve) => {
    if (app.server.listening) resolve();
    else app.server.once("listening", resolve);
  });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const project = await api(base, "POST", "/api/v3/projects", {
      name: "Accessibility workspace fixture",
      url: target,
    });
    const run = await api(base, "POST", "/api/v3/runs", {
      projectId: project.id,
      type: "accessibility",
      browser: "chromium",
      viewport: { width: 1280, height: 900 },
    });
    const finished = await waitForRun(base, run.id);
    const groups = await api(base, "GET", "/api/v3/accessibility");
    if (!groups.groups.length)
      throw new Error("Accessibility scan produced no grouped findings");

    const browser = await chromium.launch();
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base + "/workspace?legacy=1#accessibility");
    await page.locator('[data-page="accessibility"]').first().waitFor();
    await page.locator("#content h1").waitFor();
    await page
      .locator("#content")

      .getByText("Issue history", { exact: false })
      .first()
      .waitFor();
    const rendered = await page.locator("details.finding").count();
    if (!rendered)
      throw new Error("Accessibility workspace rendered no finding groups");
    await page.locator("details.finding > summary").first().click();
    await page.locator("[data-a11y-resolve]").first().waitFor();
    await page.screenshot({
      path: path.join(out, "accessibility-workspace.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 900 });
    await page.screenshot({
      path: path.join(out, "accessibility-workspace-mobile.png"),
      fullPage: true,
    });
    await browser.close();
    if (errors.length) throw new Error("Page errors: " + errors.join(" | "));
    console.log(
      `Accessibility workspace OK · run ${finished.status} · ${groups.groups.length} grouped findings · ${rendered} rendered rows`,
    );
    console.log(`Evidence: ${path.join(out, "accessibility-workspace.png")}`);
  } finally {
    await app.close();
    await new Promise((resolve) => fixtureServer.close(resolve));
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
})();
