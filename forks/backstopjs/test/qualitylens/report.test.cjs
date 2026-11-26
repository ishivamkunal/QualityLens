const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const os = require("node:os");
const path = require("node:path");
const report = require("../../core/qualitylens/report");
const { hash } = require("../../core/qualitylens/compare");

test("history archives only current assets and retains prior historical images", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-report-"));
  try {
    await fs.outputFile(path.join(root, "reference", "a.png"), "baseline");
    await fs.outputFile(path.join(root, "current.png"), "first");
    const config = {
      projectPath: root,
      html_report: "report",
      bitmaps_test: "runs",
      bitmaps_reference: "reference",
      screenshotDateTime: "first",
      args: { config: {} },
    };
    const reporter = {
      tests: [
        {
          status: "fail",
          pair: {
            fileName: "a.png",
            reference: "reference/a.png",
            test: "current.png",
          },
        },
      ],
    };
    await report(config, reporter);
    const firstHash = hash(path.join(root, "current.png"));
    await fs.writeFile(path.join(root, "current.png"), "second");
    config.screenshotDateTime = "second";
    await report(config, reporter);
    const archived = await fs.readdir(
      path.join(root, "reference.history", "second", "assets"),
    );
    assert.equal(archived.filter(name=>name.endsWith('.png')).length, 2);
    assert.ok(!archived.includes(firstHash + ".png"));
    assert.equal(
      await fs.readFile(
        path.join(
          root,
          "reference.history",
          "first",
          "assets",
          firstHash + ".png",
        ),
        "utf8",
      ),
      "first",
    );
    assert.match(
      await fs.readFile(path.join(root, "report", "config.js"), "utf8"),
      /first\/index.html/,
    );
  } finally {
    await fs.remove(root);
  }
});
