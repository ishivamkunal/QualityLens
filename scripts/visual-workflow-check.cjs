"use strict";
// Real unified-server workflow. Test data stays in an isolated checkout.
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const crypto = require("node:crypto");
const root = path.resolve(__dirname, "..");
const phase = process.argv.includes("--before") ? "before" : "after";
const reuseArg = process.argv.find((a) => a.startsWith("--reuse="));
const out = path.join(
  root,
  "test-results/visual-workflow",
  phase + "-" + Date.now(),
);
fs.mkdirSync(out, { recursive: true });
const evidence = {
  phase,
  checks: [],
  humanValidation:
    "Pending: no unfamiliar participants available in this session.",
};
const hash = (file) =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const check = async (name, fn) => {
  try {
    const detail = await fn();
    evidence.checks.push({ name, passed: true, detail });
  } catch (error) {
    evidence.checks.push({ name, passed: false, error: error.message });
  }
};
const listen = (server) =>
  new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve("http://127.0.0.1:" + server.address().port),
    ),
  );
let browser, child;
const fixtures = [];
async function main() {
  const previous = reuseArg
    ? JSON.parse(fs.readFileSync(reuseArg.slice(8), "utf8"))
    : null;
  const sandbox =
    previous?.sandbox ||
    fs.mkdtempSync(path.join(root, ".tmp/visual-workflow-"));
  evidence.sandbox = sandbox;
  for (const dir of ["studio", "platform", "engines", "src", "utils"])
    fs.cpSync(path.join(root, dir), path.join(sandbox, dir), {
      recursive: true,
      filter: (p) =>
        !p.includes("saved-configs") &&
        !p.includes(path.sep + "data" + path.sep),
    });
  for (const file of ["cli.js", "stealth-patch.js", "package.json"])
    fs.copyFileSync(path.join(root, file), path.join(sandbox, file));
  for (const dir of ["node_modules", "forks"])
    if (!fs.existsSync(path.join(sandbox, dir)))
      fs.symlinkSync(path.join(root, dir), path.join(sandbox, dir), "junction");
  let base;
  const log = fs.createWriteStream(path.join(out, "server.log"));
  child = spawn(process.execPath, ["cli.js", "studio"], {
    cwd: sandbox,
    windowsHide: true,
    env: {
      ...process.env,
      QUALITYLENS_MODE: "local",
      QUALITYLENS_DATA_DIR: path.join(sandbox, "qualitylens-data"),
      STUDIO_PORT: "0",
      VQA_SKIP_OPEN: "1",
      VQA_MAX_RETRIES: "0",
      VQA_CAPTURE_CONCURRENCY: "8",
    },
  });
  child.stdout.on("data", (bytes) => {
    log.write(bytes);
    const match = bytes.toString().match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if (match) base = match[0];
  });
  child.stderr.pipe(log, { end: false });
  for (let n = 0; n < 100 && !base; n++)
    await new Promise((r) => setTimeout(r, 100));
  assert.ok(base, "Unified server must start");
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await check(
    "workspace links to engine setup on the same origin",
    async () => {
      await page.locator('a[href="/engines"]').click();
      await page.locator("#siteNameInput").waitFor();
      assert.equal(new URL(page.url()).origin, base);
      return { url: page.url() };
    },
  );
  let reportURL = previous?.reportURL;
  if (!previous) {
    const traffic = { source: [], target: [], thirdParty: [] };
    const expectedAuth = {
      source:
        "Basic " +
        Buffer.from("production:production-fixture").toString("base64"),
      target:
        "Basic " + Buffer.from("staging:staging-fixture").toString("base64"),
    };
    const third = http.createServer((req, res) => {
      traffic.thirdParty.push({
        path: req.url,
        hasAuth: !!req.headers.authorization,
      });
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="third-party"' });
      res.end();
    });
    fixtures.push(third);
    const thirdURL = await listen(third);
    const makeSite = (kind) =>
      http.createServer((req, res) => {
        const authorized = req.headers.authorization === expectedAuth[kind];
        traffic[kind].push({
          path: req.url,
          authorized,
          unexpectedAuth: !!req.headers.authorization && !authorized,
        });
        if (!authorized) {
          res.writeHead(401, {
            "WWW-Authenticate": 'Basic realm="' + kind + '"',
          });
          res.end("Credentials required");
          return;
        }
        const number = Number(req.url.match(/page-(\d+)/)?.[1] || 1);
        if (kind === "target" && number === 4) {
          res.writeHead(403);
          res.end("Intentional denied capture");
          return;
        }
        const color = kind === "target" && number === 3 ? "#b7d4ed" : "#fff";
        const padding = kind === "target" && number === 2 ? 21 : 20;
        res.setHeader("Content-Type", "text/html");
        res.end(
          `<!doctype html><html lang="en"><meta charset="utf-8"><title>Fixture ${number}</title><style>body{margin:0;font:18px Arial;background:${color};color:#17243a}main{padding:${padding}px;min-height:${number === 5 ? 2800 : 760}px}header{background:#17243a;color:white;padding:20px}.marker{width:80px;height:30px;background:hsl(${number * 21} 60% 35%)}</style><header>QualityLens fixture · page ${String(number).padStart(2, "0")}</header><main><h1>PAGE-${String(number).padStart(2, "0")} evidence</h1><div class="marker"></div><p>Stable screenshot content for ${number}.</p><p>Source and staging use separate HTTP Basic credentials.</p><script>fetch('${thirdURL}/probe',{mode:'no-cors'}).catch(()=>{})</script><div style="margin-top:${number === 5 ? 2300 : 460}px">END OF PAGE ${number}</div></main></html>`,
        );
      });
    const source = makeSite("source"),
      target = makeSite("target");
    fixtures.push(source, target);
    const sourceURL = await listen(source),
      targetURL = await listen(target);
    await page.locator("#siteNameInput").fill("Workflow evidence");
    for (const id of [
      "checkLinks",
      "checkImages",
      "checkConsole",
      "checkLayout",
      "runAudit",
    ])
      await page.locator("#" + id).uncheck();
    await page.locator("#checkVisual").check();
    await page.locator("input[name=compareMode][value=cross-env]").check();
    await page
      .locator("#refUrlInput")
      .fill(
        Array.from(
          { length: 15 },
          (_, i) =>
            sourceURL +
            "/page-" +
            String(i + 1).padStart(2, "0") +
            "?campaign=fixture",
        ).join("\n"),
      );
    await page.locator("#testUrlInput").fill(targetURL);
    for (const [id, user, password] of [
      ["source", "production", "production-fixture"],
      ["target", "staging", "staging-fixture"],
    ]) {
      await page.locator("#" + id + "AuthEnabled").check();
      await page.locator("#" + id + "AuthUser").fill(user);
      await page.locator("#" + id + "AuthPass").fill(password);
    }
    for (const size of ["desktop", "phone", "iPad"]) {
      const chip = page.locator('[data-vp="' + size + '"]');
      if (!(await chip.getAttribute("class")).includes("active"))
        await chip.click();
    }
    await page.locator("#advanced-toggle").click();
    await page
      .locator(".setup-setting")
      .filter({ hasText: "Browser & capture settings" })
      .locator("summary")
      .first()
      .click();
    await page.locator("#delayInput").fill("100");
    await page.screenshot({
      path: path.join(out, "setup-desktop.png"),
      fullPage: true,
    });
    const started = Date.now();
    await page.locator("#runBtn").click();
    let status;
    for (let n = 0; n < 1800; n++) {
      await new Promise((r) => setTimeout(r, 500));
      status = await (await fetch(base + "/api/status")).json();
      if (status.state !== "running") break;
    }
    evidence.capture = {
      durationMs: Date.now() - started,
      state: status.state,
      traffic,
    };
    assert.ok(
      status.reports?.qa,
      "Visual report must be produced: " + JSON.stringify(status),
    );
    reportURL = status.reports.qa;
    await check(
      "45 real captures with matching paths and isolated Shield credentials",
      async () => {
        const config = JSON.parse(
          fs.readFileSync(path.join(sandbox, "runtime-backstop.json"), "utf8"),
        );
        assert.equal(config.scenarios.length, 15);
        assert.equal(config.viewports.length, 3);
        for (const scenario of config.scenarios) {
          const a = new URL(scenario.referenceUrl),
            b = new URL(scenario.url);
          assert.equal(a.pathname, b.pathname);
          assert.equal(a.search, b.search);
        }
        assert.ok(traffic.source.some((t) => t.authorized));
        assert.ok(traffic.target.some((t) => t.authorized));
        assert.ok(!traffic.source.some((t) => t.unexpectedAuth));
        assert.ok(!traffic.target.some((t) => t.unexpectedAuth));
        assert.ok(!traffic.thirdParty.some((t) => t.hasAuth));
        for (const file of ["runtime-config.json", "runtime-backstop.json"])
          assert.ok(
            !fs
              .readFileSync(path.join(sandbox, file), "utf8")
              .includes("staging-fixture"),
          );
        return {
          scenarios: 15,
          viewports: 3,
          thirdPartyRequests: traffic.thirdParty.length,
        };
      },
    );
  }
  evidence.reportURL = reportURL;
  const reportDir = path.dirname(
    path.join(sandbox, decodeURIComponent(reportURL)),
  );
  evidence.reportDir = reportDir;
  if (previous) {
    const source = path.join(root, "forks/backstopjs/compare/qualitylens");
    for (const name of [
      "index.html",
      "report.js",
      "report.css",
      "pdf-export.js",
    ])
      fs.copyFileSync(path.join(source, name), path.join(reportDir, name));
  }
  const configScript = fs.readFileSync(
    path.join(reportDir, "config.js"),
    "utf8",
  );
  const data = JSON.parse(configScript.trim().slice(7, -2));
  evidence.runId = data.runId;
  evidence.expectedSnapshots = data.tests.map((t) => ({
    fileName: t.pair.fileName,
    status: t.status,
    error: t.pair.engineErrorMsg || t.pair.error || null,
    review: t.pair.review,
    reference: t.pair.reference,
    test: t.pair.test,
    diffImage: t.pair.diffImage,
  }));
  await page.goto(base + reportURL);
  await page.locator(".snapshot").first().waitFor();
  await check(
    "real run includes 45 snapshots with passes, spacing/color changes and capture errors",
    async () => {
      assert.equal(data.tests.length, 45);
      assert.ok(data.tests.some((t) => t.status === "pass"));
      assert.ok(data.tests.some((t) => t.pair.error));
      assert.ok(
        data.tests.some(
          (t) => t.pair.label.includes("page-02") && t.status === "fail",
        ),
      );
      return {
        passed: data.tests.filter((t) => t.status === "pass").length,
        failed: data.tests.filter((t) => t.status !== "pass").length,
      };
    },
  );
  await check(
    "snapshot list scroll is independent and selecting a deep item keeps comparison visible",
    async () => {
      const before = await page.evaluate(() => ({
        body: scrollY,
        main: document.getElementById("workspace").scrollTop,
      }));
      await page
        .locator("#snapshots")
        .evaluate((e) => (e.scrollTop = e.scrollHeight));
      await page.locator(".snapshot").last().click();
      const state = await page.evaluate(() => ({
        body: scrollY,
        main: document.getElementById("workspace").scrollTop,
        list: document.getElementById("snapshots").scrollTop,
      }));
      assert.equal(state.body, before.body);
      assert.equal(state.main, 0);
      assert.ok(state.list > 0);
      return state;
    },
  );
  await check(
    "review/navigation survives refresh and browser back",
    async () => {
      await page.locator("#browser").selectOption("chromium");
      await page.locator("#search").fill("page-05");
      await page.locator(".snapshot").last().click();
      await page.locator("#mode").selectOption("slider");
      await page.locator("#zoom").selectOption("2");
      const label = await page.locator("#identity").textContent();
      await page.reload();
      await page.locator(".snapshot").first().waitFor();
      assert.equal(await page.locator("#search").inputValue(), "page-05");
      assert.equal(await page.locator("#identity").textContent(), label);
      assert.equal(await page.locator("#mode").inputValue(), "slider");
      await page.locator("#previous-snapshot").click();
      assert.notEqual(await page.locator("#identity").textContent(), label);
      await page.goBack();
      assert.equal(await page.locator("#identity").textContent(), label);
    },
  );
  await page.locator("#search").fill("");
  await page.locator("#browser").selectOption("all");
  await page.locator("#review-filter").selectOption("all");
  await page.locator("#mode").selectOption("split");
  const reviewExpected = [];
  const referenceConfig = JSON.parse(
    fs.readFileSync(path.join(sandbox, "runtime-backstop.json"), "utf8"),
  );
  const referenceDir = path.resolve(
    sandbox,
    referenceConfig.paths.bitmaps_reference,
  );
  const baselineHashes = Object.fromEntries(
    fs
      .readdirSync(referenceDir)
      .filter((name) => name.endsWith(".png"))
      .map((name) => [name, hash(path.join(referenceDir, name))]),
  );
  for (const [index, state] of [
    [0, "approved"],
    [4, "approved"],
    [8, "approved"],
    [3, "bug"],
    [6, "bug"],
    [9, "bug"],
  ]) {
    await page.locator(".snapshot").nth(index).click();
    const fileName = data.tests[index].pair.fileName;
    await page
      .locator("#review-notes")
      .fill(`${state.toUpperCase()} evidence for ${fileName}`);
    if (state === "approved") await page.locator("#approve").check();
    else await page.locator("#mark-issue").click();
    reviewExpected.push({
      fileName,
      state,
      notes: `${state.toUpperCase()} evidence for ${fileName}`,
    });
  }
  evidence.reviewExpected = reviewExpected;
  await check(
    "review decisions do not update baseline files; notes and decisions survive reload",
    async () => {
      await page.reload();
      await page.locator(".snapshot").first().waitFor();
      assert.equal(await page.locator("#selected-count").textContent(), "3");
      await page.locator("#review-filter").selectOption("bug");
      assert.equal(await page.locator(".snapshot").count(), 3);
      assert.match(
        await page.locator("#review-notes").inputValue(),
        /BUG evidence/,
      );
      await page.locator("#review-filter").selectOption("all");
      for (const [name, before] of Object.entries(baselineHashes))
        assert.equal(hash(path.join(referenceDir, name)), before);
    },
  );
  await check("comparison controls and full-size inspection work", async () => {
    await page.locator(".snapshot").first().click();
    for (const mode of ["slider", "overlay", "heatmap", "split"]) {
      await page.locator("#mode").selectOption(mode);
      await page.locator(".stage img").first().waitFor();
    }
    await page.locator(".stage img").first().click();
    assert.ok(await page.locator("#image-dialog").evaluate((e) => e.open));
    await page.keyboard.press("Escape");
    await page.locator("#fullscreen").click();
    assert.ok(await page.locator("#fullscreen-dialog").evaluate((e) => e.open));
    await page.keyboard.press("Escape");
  });
  await page.screenshot({ path: path.join(out, "review-desktop.png") });
  await page.addScriptTag({ path: require.resolve("axe-core") });
  await check(
    "review layout and accessibility at desktop/tablet/mobile widths",
    async () => {
      const states = [];
      for (const width of [1440, 798, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        const state = await page.evaluate(async () => ({
          width: innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          violations: (
            await axe.run(document, {
              runOnly: {
                type: "tag",
                values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
              },
            })
          ).violations.map((v) => ({
            id: v.id,
            nodes: v.nodes.map((n) => n.target),
          })),
        }));
        states.push(state);
        await page.screenshot({ path: path.join(out, `review-${width}.png`) });
        assert.equal(state.scrollWidth, width);
        assert.deepEqual(state.violations, []);
      }
      return states;
    },
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator("#export-report").click();
  for (const [scope, file] of [
    ["bugs", "bugs.pdf"],
    ["all", "execution.pdf"],
  ])
    await check(
      "download " + scope + " PDF with embedded screenshots",
      async () => {
        await page.locator("#report-scope").selectOption(scope);
        const download = page.waitForEvent("download", { timeout: 15000 });
        await page.locator("#print-report").click();
        try {
          await (await download).saveAs(path.join(out, file));
          return { bytes: fs.statSync(path.join(out, file)).size };
        } catch (error) {
          throw new Error(await page.locator("#review-summary").textContent());
        }
      },
    );
  if (phase === "after") {
    await check(
      "missing/corrupt screenshots fail export explicitly and retry recovers",
      async () => {
        const asset = data.tests[3].pair.reference;
        let downloads = 0;
        const onDownload = () => downloads++;
        page.on("download", onDownload);
        await page.locator("#report-scope").selectOption("bugs");
        for (const corrupt of [false, true]) {
          await page.route("**/" + asset, (route) =>
            route.fulfill(
              corrupt
                ? {
                    status: 200,
                    contentType: "image/png",
                    body: fs.readFileSync(
                      path.join(reportDir, data.tests[6].pair.test),
                    ),
                  }
                : { status: 404, body: "Intentional missing image" },
            ),
          );
          await page.locator("#print-report").click();
          await page.waitForFunction(() =>
            document
              .getElementById("review-summary")
              .textContent.startsWith("Export failed:"),
          );
          assert.match(
            await page.locator("#review-summary").textContent(),
            corrupt ? /integrity/ : /unavailable/,
          );
          assert.equal(downloads, 0);
          await page.unroute("**/" + asset);
        }
        const retry = page.waitForEvent("download");
        await page.locator("#print-report").click();
        await (await retry).saveAs(path.join(out, "retry.pdf"));
        page.off("download", onDownload);
      },
    );
    await page.locator("#close-report").click();
    await check("long screenshot PDF includes readable slices", async () => {
      await page.locator("#search").fill("page-05");
      await page.locator(".snapshot").first().click();
      await page.locator("#mark-issue").click();
      evidence.longSnapshot = data.tests.find((t) =>
        t.pair.label.includes("page-05"),
      ).pair;
      await page.locator("#export-report").click();
      await page.locator("#report-scope").selectOption("bugs");
      await page.locator("#pdf-detail").check();
      const download = page.waitForEvent("download");
      await page.locator("#print-report").click();
      await (await download).saveAs(path.join(out, "long-screenshots.pdf"));
      await page.locator("#close-report").click();
    });
    await check(
      "return to engine results and workspace without losing review context",
      async () => {
        await page.locator("#back-results").click();
        await page
          .locator('[data-tab="tab-reports"][aria-selected=true]')
          .waitFor();
        await page.locator("#back-workspace").click();
        assert.equal(new URL(page.url()).pathname, "/");
      },
    );
  }
  evidence.pageErrors = errors;
  if (phase === "after") assert.deepEqual(errors, []);
}
main()
  .catch((error) => {
    evidence.fatal = error.stack;
    process.exitCode = 1;
  })
  .finally(async () => {
    fs.writeFileSync(
      path.join(out, "evidence.json"),
      JSON.stringify(evidence, null, 2),
    );
    console.log(
      JSON.stringify(
        { out, checks: evidence.checks, fatal: evidence.fatal },
        null,
        2,
      ),
    );
    await browser?.close();
    child?.kill();
    for (const fixture of fixtures) fixture.close();
    if (
      phase === "after" &&
      (evidence.fatal || evidence.checks.some((c) => !c.passed))
    )
      process.exitCode = 1;
  });
