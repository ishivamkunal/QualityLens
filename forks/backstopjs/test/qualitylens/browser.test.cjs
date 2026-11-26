const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { hash } = require("../../core/qualitylens/compare");
test(
  "native three-browser capture, masks, reports, approvals and failed-reference rollback",
  { timeout: 180000 },
  async () => {
    const root = path.resolve(
      __dirname,
      "../../test-results",
      `native-${Date.now()}`,
    );
    await fs.ensureDir(root);
    let changed = false;
    const server = http.createServer((req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end(
        `<!doctype html><html lang="en"><title>Native engine fixture</title><style>body{font:20px Arial;background:${changed ? "#b7d4ed" : "white"};color:#17233a;margin:32px}main{height:900px}.clock{width:200px;height:32px}</style><main><h1>Visual engine fixture</h1><div class="clock"></div><p>Deterministic comparison outside the masked clock.</p></main><script>setInterval(()=>document.querySelector('.clock').textContent=Date.now(),50)</script></html>`,
      );
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${server.address().port}`;
    const cfg = {
      id: "native-fixture",
      engine: "playwright",
      engineOptions: { browser: "chromium", headless: "new" },
      browsers: ["chromium", "firefox", "webkit"],
      viewports: [{ label: "desktop", width: 800, height: 600 }],
      scenarios: [
        {
          label: "Masked clock",
          url,
          selectors: ["document"],
          maskSelectors: [".clock"],
          misMatchThreshold: 0.1,
        },
      ],
      paths: {
        bitmaps_reference: "reference",
        bitmaps_test: "runs",
        html_report: "report",
      },
      comparison: { mode: "hybrid", maxMismatch: 0.1, minSSIM: 0.995 },
      asyncCaptureLimit: 2,
      openReport: false,
      report: ["browser"],
      dynamicTestId: "first",
    };
    const configPath = path.join(root, "backstop.json");
    async function command(action, args = []) {
      await fs.writeJson(configPath, cfg);
      return new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            path.resolve(__dirname, "../../cli/index.js"),
            action,
            "--config=" + configPath,
            ...args,
          ],
          {
            cwd: root,
            windowsHide: true,
            env: { ...process.env, NODE_OPTIONS: "" },
          },
        );
        let output = "";
        child.stdout.on("data", (x) => (output += x));
        child.stderr.on("data", (x) => (output += x));
        child.on("error", reject);
        child.on("exit", (code) => {
          fs.appendFileSync(path.join(root, "engine.log"), output);
          resolve({ code, output });
        });
      });
    }
    let browser;
    try {
      const ref = await command("reference");
      assert.equal(ref.code, 0, ref.output);
      const names = (await fs.readdir(path.join(root, "reference"))).filter(
        (n) => n.endsWith(".png"),
      );
      assert.equal(names.length, 3);
      assert.ok(names.some((n) => n.includes("firefox")));
      const stable = await command("test");
      assert.equal(stable.code, 0, stable.output);
      let report = await fs.readJson(
        path.join(root, "runs", "first", "report.json"),
      );
      assert.equal(report.tests.length, 3);
      assert.ok(
        report.tests.every(
          (t) => t.status === "pass" && t.pair.diff.ssim > 0.9999,
        ),
      );
      changed = true;
      cfg.dynamicTestId = "changed";
      const difference = await command("test");
      assert.equal(difference.code, 1, difference.output);
      report = await fs.readJson(
        path.join(root, "runs", "changed", "report.json"),
      );
      assert.ok(
        report.tests.every((t) => t.status === "fail" && t.pair.diff.ssim < 1),
      );
      browser = await chromium.launch();
      const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(
        require("node:url").pathToFileURL(
          path.join(root, "report", "index.html"),
        ).href,
      );
      await page.locator(".snapshot").first().waitFor();
      assert.equal(await page.locator(".snapshot").count(), 3);
      await page.addScriptTag({ path: require.resolve("axe-core") });
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        const violations = await page.evaluate(async () =>
          (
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
        );
        assert.deepEqual(violations, []);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          width,
        );
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      for (const mode of ["overlay", "slider", "heatmap", "split"]) {
        await page.locator("#mode").selectOption(mode);
        await page.locator(".stage img").first().waitFor();
        assert.ok(
          await page
            .locator(".stage img")
            .first()
            .evaluate((img) => img.complete && img.naturalWidth > 0),
        );
      }
      await page.locator("#zoom").selectOption("2");
      assert.ok(
        await page
          .locator(".stage")
          .first()
          .evaluate((e) => e.offsetWidth >= 1600),
      );
      await page
        .locator(".scroll")
        .first()
        .evaluate((e) => {
          e.scrollTop = 180;
        });
      await page.waitForTimeout(100);
      assert.equal(
        await page
          .locator(".scroll")
          .nth(1)
          .evaluate((e) => e.scrollTop),
        180,
      );
      await page.locator("#zoom").selectOption("fit");
      await page.locator("#browser").selectOption("firefox");
      assert.equal(await page.locator(".snapshot").count(), 1);
      await page.locator("#approve").check();
      const download = page.waitForEvent("download");
      await page.locator("#export").click();
      const downloaded = await download;
      const requestFile = path.join(root, "approval.json");
      await downloaded.saveAs(requestFile);
      const request = await fs.readJson(requestFile);
      assert.equal(request.files.length, 1);
      assert.ok(request.files[0].includes("firefox"));
      await page.locator("#approval-dialog button").click();
      await page.locator(".stage img").first().click();
      assert.equal(
        await page.locator("#image-dialog").evaluate((e) => e.open),
        true,
      );
      await page.keyboard.press("Escape");
      await page.locator("#fullscreen").click();
      assert.equal(
        await page.locator("#fullscreen-dialog").evaluate((e) => e.open),
        true,
      );
      await page.locator("#mode").selectOption("slider");
      const handle = await page.locator(".slider-handle").boundingBox();
      await page.mouse.move(handle.x + 5, handle.y + 10);
      await page.mouse.down();
      await page.mouse.move(handle.x + 80, handle.y + 10);
      await page.mouse.up();
      assert.ok(Number(await page.locator("#blend").inputValue()) > 50);
      await page.locator("#blend").fill("30");
      assert.match(await page.locator(".layer").getAttribute("style"), /70%/);
      await page.keyboard.press("Escape");
      await page.locator("#browser").selectOption("chromium");
      await page
        .locator("#review-notes")
        .fill(
          "Unexpected background color. Expected the approved white background.",
        );
      await page.locator("#mark-issue").click();
      await page.reload();
      await page.locator("#browser").selectOption("chromium");
      assert.match(await page.locator("#review-state").textContent(), /bug/);
      assert.match(
        await page.locator("#review-notes").inputValue(),
        /Unexpected/,
      );
      // Bug report PDF: exactly one snapshot is marked as a bug, so the bug
      // scope must download a real PDF whose screenshots are embedded.
      await page.locator("#export-report").click();
      await page.locator("#report-scope").selectOption("bugs");
      const bugDownload = page.waitForEvent("download");
      await page.locator("#print-report").click();
      const bugPdfPath = path.join(root, "bug-report.pdf");
      await (await bugDownload).saveAs(bugPdfPath);
      assert.ok((await fs.stat(bugPdfPath)).size > 1000);
      assert.match(
        await page.locator("#review-summary").textContent(),
        /PDF downloaded/,
      );
      await page.locator("#close-report").click();
      // Execution report PDF: every snapshot, with long images split into
      // readable full-width pages.
      await page.locator("#export-report").click();
      await page.locator("#report-scope").selectOption("all");
      await page.locator("#pdf-detail").check();
      const allDownload = page.waitForEvent("download");
      await page.locator("#print-report").click();
      const allPdfPath = path.join(root, "execution-report.pdf");
      await (await allDownload).saveAs(allPdfPath);
      assert.ok((await fs.stat(allPdfPath)).size > 1000);
      assert.match(
        await page.locator("#review-summary").textContent(),
        /PDF downloaded/,
      );
      await page.locator("#close-report").click();
      await page.screenshot({
        path: path.join(root, "dashboard-desktop.png"),
        fullPage: true,
      });
      await page.setViewportSize({ width: 390, height: 900 });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth),
        390,
      );
      await page.screenshot({
        path: path.join(root, "dashboard-mobile.png"),
        fullPage: true,
      });
      assert.deepEqual(errors, []);
      const oldHashes = Object.fromEntries(
        names.map((n) => [n, hash(path.join(root, "reference", n))]),
      );
      const approve = await command("approve", ["--review=" + requestFile]);
      assert.equal(approve.code, 0, approve.output);
      for (const n of names)
        assert.equal(
          hash(path.join(root, "reference", n)) === oldHashes[n],
          !request.files.includes(n),
        );
      assert.equal(
        (await command("approve", ["--review=" + requestFile])).code,
        1,
        "A stale approval must fail",
      );
      const after = names.map((n) => hash(path.join(root, "reference", n)));
      cfg.scenarios[0].selectors = ["#does-not-exist"];
      cfg.dynamicTestId = "failed-capture";
      assert.equal((await command("reference")).code, 1);
      assert.deepEqual(
        names.map((n) => hash(path.join(root, "reference", n))),
        after,
      );
      const versions = (
        await fs.readdir(path.join(root, "reference.versions"))
      ).sort();
      assert.ok(versions.length);
      const restore = await command("approve", [
        "--restore=" + versions.at(-1),
      ]);
      assert.equal(restore.code, 0, restore.output);
      assert.deepEqual(
        names.map((n) => hash(path.join(root, "reference", n))),
        names.map((n) => oldHashes[n]),
      );
      await fs.writeJson(
        path.join(root, "verification.json"),
        {
          browsers: report.tests.map((t) => ({
            name: t.pair.browser,
            version: t.pair.browserVersion,
          })),
          passed: true,
          checks: [
            "masked dynamic content",
            "three browsers",
            "pixel/SSIM/perceptual evidence",
            "heatmaps",
            "report modes",
            "synchronized scroll/zoom",
            "responsive dashboard",
            "selected approval",
            "stale rejection",
            "failed capture rollback",
            "version restore",
          ],
        },
        { spaces: 2 },
      );
      console.log("Evidence: " + root);
    } finally {
      await browser?.close();
      await new Promise((r) => server.close(r));
    }
  },
);
