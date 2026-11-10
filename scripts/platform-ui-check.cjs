const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
(async () => {
  const out = path.resolve("docs/platform-release/evidence");
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    bypassCSP: true,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(process.env.QUALITYLENS_URL || "http://127.0.0.1:7894");
  await page.locator('[data-page="runs"]').first().waitFor();
  await page.locator("#content h1").waitFor();
  await page.addScriptTag({ path: require.resolve("axe-core") });
  const scans = [];
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    if (width < 700)
      await page.waitForFunction(
        () =>
          document.querySelector(".sidebar").getBoundingClientRect().right <= 1,
      );
    for (const id of [
      "overview",
      "runs",
      "visual",
      "accessibility",
      "responsive",
      "automation",
      "api",
      "ai",
      "settings",
    ]) {
      // Navigate via application handler to avoid mobile sidebar hit-area ambiguity.
      await page
        .locator(`[data-page="${id}"]`)
        .first()
        .evaluate((e) => e.click());
      await page.screenshot({
        path: path.join(out, `${width}-${id}.png`),
        fullPage: true,
      });
      const scan = await page.evaluate(async () => ({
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
          impact: v.impact,
          nodes: v.nodes.map((n) => ({
            target: n.target,
            summary: n.failureSummary,
          })),
        })),
      }));
      scans.push({ page: id, ...scan });
    }
  }
  const result = { errors, scans };
  fs.writeFileSync(
    path.join(out, "ui-audit.json"),
    JSON.stringify(result, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        errors,
        scans: scans.map((s) => ({
          page: s.page,
          width: s.width,
          scrollWidth: s.scrollWidth,
          violations: s.violations.map((v) => ({
            id: v.id,
            nodes: v.nodes.length,
          })),
        })),
      },
      null,
      2,
    ),
  );
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
