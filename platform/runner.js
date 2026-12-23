"use strict";
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { validateUrl, redact } = require("./security");
const a11y = require("./accessibility");
const browserProfile = require('../utils/browser-profile');
const assertPageAccess = require('backstopjs/core/qualitylens/page-access');
const stabilizePage = require('backstopjs/core/qualitylens/stabilize');
const launchSettings = name => name === 'chromium'
  // No channel: 'chromium' would need the full build, and installed copies
  // carry only the headless shell every other engine uses.
  ? browserProfile.launchOptions({})
  : browserProfile.underServerPolicy({headless:true});
/** Start a browser, or say in plain words that this copy does not have it. */
async function launch(playwright, name) {
  try { return await playwright[name].launch(launchSettings(name)); } catch (error) {
    if (!/Executable doesn't exist/i.test(error.message)) throw error;
    throw new Error(`${BROWSER_NAMES[name]} is not part of this copy of QualityLens. Choose ${name === 'chromium' ? 'another browser' : 'Chromium'}${process.env.PLAYWRIGHT_BROWSERS_PATH ? '' : `, or run: npx playwright install ${name}`}.`);
  }
}
const BROWSER_NAMES = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' };
/** The browsers journeys can use here. Chromium counts with the headless shell. */
function installedBrowsers() {
  const playwright = require('playwright');
  const { existsSync } = require('fs');
  return Object.keys(BROWSER_NAMES).filter((name) => {
    if (name === 'chromium') return true;
    try { return existsSync(playwright[name].executablePath()); } catch (_) { return false; }
  });
}
const hash = (value) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex")
    .slice(0, 24);
function gate(findings, budgets = {}) {
  const open = findings.filter((f) => f.status !== "resolved");
  const reasons = [];
  for (const [key, severities, defaultMax] of [
    ["maxErrors", ["error"], 0],
    ["maxSerious", ["critical", "serious"], 0],
    ["maxModerate", ["moderate"], Infinity],
  ]) {
    const count = open.filter((f) => severities.includes(f.severity)).length;
    const max = budgets[key] ?? defaultMax;
    if (count > max)
      reasons.push(
        `${count} ${severities.join("/")} findings exceed budget ${max}`,
      );
  }
  return { passed: reasons.length === 0, reasons };
}
async function execute(run, project, options) {
  const { store, dataRoot, hosted } = options;
  if (hosted)
    throw new Error(
      "Hosted execution requires an isolated outbound-controlled worker",
    );
  const dir = path.join(dataRoot, "artifacts", run.id);
  await fs.mkdir(dir, { recursive: true });
  const artifact = (name, kind) =>
    run.artifacts.push({
      name,
      kind,
      url: `/api/v3/runs/${run.id}/artifacts/${encodeURIComponent(name)}`,
    });
  const finding = (title, severity, extra = {}) =>
    run.findings.push({
      id: crypto.randomUUID(),
      runId: run.id,
      projectId: project.id,
      type: run.type,
      title,
      severity,
      status: "open",
      createdAt: new Date().toISOString(),
      fingerprint: hash([run.type, title, extra.selector]),
      ...extra,
    });
  if (run.type === "api") {
    const requests = run.spec.collection?.requests;
    if (!Array.isArray(requests) || !requests.length || requests.length > 50)
      throw new Error("Provide 1–50 API requests");
    const results = [];
    for (const request of requests) {
      try {
        const target = await validateUrl(request.url, hosted);
        const method = (request.method || "GET").toUpperCase();
        if (["GET", "HEAD"].includes(method) && request.body)
          throw new Error("GET/HEAD requests cannot contain a body");
        const response = await fetch(target, {
          method,
          headers: request.headers || {},
          body: ["GET", "HEAD"].includes(method) ? undefined : request.body,
          redirect: "manual",
          signal: AbortSignal.timeout(15000),
        });
        const content = (await response.text()).slice(0, 100000);
        const checks = [];
        if (request.assertions?.status != null)
          checks.push({
            name: "status",
            passed: response.status === Number(request.assertions.status),
          });
        if (request.assertions?.bodyIncludes != null)
          checks.push({
            name: "bodyIncludes",
            passed: content.includes(String(request.assertions.bodyIncludes)),
          });
        if (response.status >= 400 && request.assertions?.status == null)
          checks.push({ name: "HTTP success", passed: false });
        for (const check of checks.filter((c) => !c.passed))
          finding(
            `${request.name || target}: ${check.name} assertion failed`,
            "error",
          );
        results.push({
          name: request.name,
          url: target,
          status: response.status,
          checks,
          body: content,
        });
      } catch (e) {
        finding(`${request.name || "API request"}: ${e.message}`, "error");
        results.push({ name: request.name, error: e.message });
      }
    }
    await fs.writeFile(
      path.join(dir, "api-report.json"),
      JSON.stringify(redact(results), null, 2),
    );
    artifact("api-report.json", "report");
  } else if (run.type === "responsive") {
    const playwright = require("playwright");
    const names = run.spec.devices || [
      "iPhone 13",
      "Pixel 5",
      "Desktop Chrome",
    ];
    if (!Array.isArray(names) || !names.length || names.length > 12)
      throw new Error("Choose 1–12 device descriptors");
    run.devices = [];
    for (const name of names) {
      const descriptor = playwright.devices[name];
      if (!descriptor) throw new Error(`Unknown device: ${name}`);
      const browserName =
        run.spec.browser || descriptor.defaultBrowserType || "chromium";
      if (browserName === "firefox" && descriptor.isMobile)
        throw new Error(
          "Firefox does not support mobile emulation; choose Chromium or WebKit",
        );
      let browser, context;
      try {
        browser = await launch(playwright, browserName);
        const device = {
          ...descriptor,
          colorScheme: run.spec.colorScheme || "light",
        };
        delete device.defaultBrowserType;
        if (run.spec.orientation === "landscape") {
          device.viewport = {
            width: descriptor.viewport.height,
            height: descriptor.viewport.width,
          };
          if (device.screen)
            device.screen = {
              width: descriptor.screen.height,
              height: descriptor.screen.width,
            };
        }
        context = await browser.newContext({...(browserName === 'chromium' ? browserProfile.contextOptions() : {}), ...device});
        await browserProfile.prepareContext(context, { userAgent: device.userAgent });
        await context.route("**/*", async (route) => {
          try {
            await validateUrl(route.request().url(), hosted);
            await route.continue();
          } catch {
            await route.abort();
          }
        });
        const page = await context.newPage();
        const response = await page.goto(await validateUrl(project.url, hosted), {
          waitUntil: "domcontentloaded",
          timeout: 30000,
        });
        await assertPageAccess(page,response?.status());
        const capture = await stabilizePage(page);
        const filename = `device-${run.devices.length + 1}.png`;
        await page.screenshot({
          path: path.join(dir, filename),
          fullPage: true,
        });
        artifact(filename, "current");
        run.devices.push({
          name,
          browser: browserName,
          viewport: device.viewport,
          deviceScaleFactor: device.deviceScaleFactor,
          isMobile: device.isMobile,
          hasTouch: device.hasTouch,
          orientation: run.spec.orientation || "portrait",
          colorScheme: device.colorScheme,
          artifact: filename,
          emulation: true,
          capture,
        });
      } finally {
        if (context) await context.close();
        if (browser) await browser.close();
      }
    }
  } else {
    const playwright = require("playwright");
    let browser, context;
    try {
      browser = await launch(playwright, run.browser);
      run.browserVersion = browser.version();
      context = await browser.newContext({
        ...(run.browser === 'chromium' ? browserProfile.contextOptions() : {}),
        viewport: run.viewport,
        bypassCSP: run.type === "accessibility",
        recordVideo: { dir: path.join(dir, "video") },
      });
      if (run.browser === 'chromium') await browserProfile.prepareContext(context);
      if (run.type === "accessibility")
        run.instrumentation = {
          cspBypassed: true,
          reason: "Trusted accessibility inspector in the owned test context",
        };
      await context.tracing.start({
        screenshots: true,
        snapshots: true,
        sources: false,
      });
      await context.route("**/*", async (route) => {
        try {
          await validateUrl(route.request().url(), hosted);
        } catch {
          return route.abort("blockedbyclient");
        }
        const mock = (run.spec.mocks || []).find(
          (m) => m.url === route.request().url(),
        );
        if (mock)
          return route.fulfill({
            status: mock.status || 200,
            contentType: mock.contentType || "application/json",
            body:
              typeof mock.body === "string"
                ? mock.body
                : JSON.stringify(mock.body || {}),
          });
        return route.continue();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const response = await page.goto(await validateUrl(project.url, hosted), {
        waitUntil: "domcontentloaded",
        timeout: 30000,
      });
      await assertPageAccess(page,response?.status());
      for (const [index, step] of (run.spec.steps || []).entries()) {
        const loc = page.locator(step.selector);
        if (step.action === "click") await loc.click();
        else if (step.action === "fill")
          await loc.fill(String(step.value || ""));
        else if (step.action === "assertVisible") {
          try {
            await loc.waitFor({ state: "visible" });
          } catch {
            finding(`Step ${index + 1}: element is not visible`, "error", {
              selector: step.selector,
            });
          }
        } else if (step.action === "assertText") {
          try {
            await loc
              .filter({ hasText: String(step.value) })
              .waitFor({ state: "visible" });
          } catch {
            finding(`Step ${index + 1}: expected text missing`, "error", {
              selector: step.selector,
            });
          }
        } else throw new Error(`Unsupported step action: ${step.action}`);
      }
      run.capture = await stabilizePage(page);
      await page.screenshot({
        path: path.join(dir, "current.png"),
        fullPage: true,
      });
      artifact("current.png", "current");
      if (run.type === "accessibility") {
        await page.addScriptTag({
          path: require.resolve("axe-core/axe.min.js"),
        });
        const report = await page.evaluate(async () =>
          window.axe.run(document),
        );
        const engineVersion = await page
          .evaluate(() => window.axe?.version || null)
          .catch(() => null);
        const highlights = [];
        for (const violation of report.violations)
          for (const node of violation.nodes) {
            const selector = node.target.join(" ");
            let boundingBox = null;
            try {
              boundingBox = await page
                .locator(selector)
                .first()
                .boundingBox({ timeout: 1000 });
            } catch {}
            const issueNumber = run.findings.length + 1;
            finding(violation.help, violation.impact || "moderate", {
              ruleId: violation.id,
              selector,
              description: node.failureSummary,
              helpUrl: violation.helpUrl,
              wcag: a11y.describe(violation.tags),
              tags: violation.tags,
              boundingBox,
              issueNumber,
              // Keying on the rule and selector keeps one fingerprint stable
              // across runs so repeated findings group in the workspace.
              fingerprint: hash(["accessibility", violation.id, selector]),
            });
            if (boundingBox && highlights.length < 50)
              highlights.push({ ...boundingBox, issueNumber });
          }
        await page.evaluate((boxes) => {
          const host = document.createElement("div");
          host.id = "qualitylens-accessibility-overlay";
          host.setAttribute("aria-hidden", "true");
          host.style.cssText =
            "position:absolute;left:0;top:0;pointer-events:none;z-index:2147483647";
          for (const box of boxes) {
            const outline = document.createElement("div");
            outline.style.cssText = `position:absolute;left:${box.x + window.scrollX}px;top:${box.y + window.scrollY}px;width:${Math.max(2, box.width)}px;height:${Math.max(2, box.height)}px;border:3px solid #d62748;box-sizing:border-box;background:rgba(214,39,72,.08)`;
            const label = document.createElement("span");
            label.textContent = String(box.issueNumber);
            label.style.cssText =
              "position:absolute;left:-3px;top:-18px;background:#8a102b;color:white;font:bold 12px Arial;padding:1px 4px";
            outline.appendChild(label);
            host.appendChild(outline);
          }
          document.body.appendChild(host);
        }, highlights);
        await page.screenshot({
          path: path.join(dir, "accessibility-highlighted.png"),
          fullPage: true,
        });
        artifact("accessibility-highlighted.png", "annotated");
        const scoped = run.findings.filter((f) => f.ruleId);
        run.accessibility = {
          engine: { name: "axe-core", version: engineVersion },
          url: project.url,
          browser: run.browser,
          browserVersion: run.browserVersion,
          viewport: run.viewport,
          summary: a11y.summarize(scoped),
          limitation:
            "Automated rules cover a subset of WCAG. Record the manual checks separately; a clean scan is not proof of conformance.",
        };
        run.accessibilityHighlights = {
          highlighted: highlights.length,
          omitted: run.findings.length - highlights.length,
          limit: 50,
          limitation:
            "Nodes unavailable in the current document, including unsupported frame/shadow selectors, may lack boxes.",
        };
        await page.evaluate(() =>
          document
            .getElementById("qualitylens-accessibility-overlay")
            ?.remove(),
        );
        run.manualChecks = [
          {
            id: "keyboard",
            label: "Check keyboard navigation and focus order",
            status: "pending",
          },
          {
            id: "screen-reader",
            label: "Check screen reader announcements",
            status: "pending",
          },
          {
            id: "zoom",
            label: "Check content at 200% zoom",
            status: "pending",
          },
        ];
        await fs.writeFile(
          path.join(dir, "accessibility.json"),
          JSON.stringify(report, null, 2),
        );
        artifact("accessibility.json", "report");
      }
      if (run.type === "visual") {
        run.baselineKey = hash([
          project.id,
          project.url,
          run.browser,
          run.viewport,
        ]);
        const baselines = (await store.list("baselines"))
          .filter((b) => b.key === run.baselineKey)
          .sort((a, b) => b.version - a.version);
        if (!baselines.length) {
          run.visual = { needsBaseline: true };
          finding("Baseline approval required", "moderate");
        } else {
          const baseline = baselines[0];
          const { PNG } = require("pngjs");
          const pixelmatch = require("pixelmatch");
          const before = PNG.sync.read(
            await fs.readFile(
              path.join(dataRoot, "artifacts", baseline.runId, "current.png"),
            ),
          );
          const current = PNG.sync.read(
            await fs.readFile(path.join(dir, "current.png")),
          );
          await fs.copyFile(
            path.join(dataRoot, "artifacts", baseline.runId, "current.png"),
            path.join(dir, "baseline.png"),
          );
          artifact("baseline.png", "baseline");
          if (
            before.width !== current.width ||
            before.height !== current.height
          ) {
            finding("Screenshot dimensions changed", "error");
            run.visual = { baselineId: baseline.id, dimensionMismatch: true };
          } else {
            for (const region of project.ignoreRegions || [])
              for (
                let y = Math.max(0, Math.floor(region.y));
                y < Math.min(current.height, region.y + region.height);
                y++
              )
                for (
                  let x = Math.max(0, Math.floor(region.x));
                  x < Math.min(current.width, region.x + region.width);
                  x++
                ) {
                  const i = (y * current.width + x) * 4;
                  current.data.copy(before.data, i, i, i + 4);
                }
            const diff = new PNG({
              width: current.width,
              height: current.height,
            });
            const count = pixelmatch(
              before.data,
              current.data,
              diff.data,
              current.width,
              current.height,
              { threshold: 0.1 },
            );
            const ratio = count / (current.width * current.height);
            run.visual = {
              baselineId: baseline.id,
              version: baseline.version,
              diffPixels: count,
              diffRatio: ratio,
              ignoreRegions: project.ignoreRegions || [],
            };
            await fs.writeFile(
              path.join(dir, "diff.png"),
              PNG.sync.write(diff),
            );
            artifact("diff.png", "diff");
            if (ratio > (run.spec.threshold ?? 0.001))
              finding(
                `Visual difference ${(ratio * 100).toFixed(2)}% exceeds threshold`,
                "error",
              );
          }
        }
      }
    } catch (error) {
      const page = context?.pages()[0];
      if (page)
        await page
          .screenshot({ path: path.join(dir, "failure.png"), fullPage: true })
          .then(() => artifact("failure.png", "failure"))
          .catch(() => {});
      throw error;
    } finally {
      if (context) {
        await context.tracing
          .stop({ path: path.join(dir, "trace.zip") })
          .then(() => artifact("trace.zip", "trace"))
          .catch(() => {});
        await context.close();
      }
      if (browser) await browser.close();
      try {
        for (const name of await fs.readdir(path.join(dir, "video"))) {
          await fs.rename(path.join(dir, "video", name), path.join(dir, name));
          artifact(name, "video");
        }
      } catch {}
    }
  }
  run.gate = gate(run.findings, run.spec.gates);
  run.status = run.gate.passed ? "passed" : "failed";
  if (run.visual?.needsBaseline) {
    run.status = "needs-review";
    run.gate = { passed: false, reasons: ["Baseline approval required"] };
  }
  run.summary = `${run.findings.length} findings; quality gate ${run.status}.`;
  return run;
}
module.exports = { execute, gate, hash, installedBrowsers };
