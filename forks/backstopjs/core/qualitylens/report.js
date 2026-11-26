"use strict";
const fs = require("fs-extra");
const path = require("node:path");
const { hash } = require("./compare");
const { safeId } = require("./baselines");
module.exports = async function writeReport(config, reporter) {
  const resolve = (p) => path.resolve(config.projectPath, p);
  const destination = resolve(config.html_report),
    runId = config.screenshotDateTime;
  if (!safeId(runId))
    throw new Error(
      "Run identifier must contain letters, digits, underscores or hyphens",
    );
  const run = path.join(resolve(config.bitmaps_test), runId);
  await fs.ensureDir(path.join(destination, "assets"));
  await fs.ensureDir(run);
  let tests = JSON.parse(JSON.stringify(reporter.tests));
  const user =
    typeof config.args.config === "object"
      ? config.args.config
      : require(config.backstopConfigFileName);
  const manifest = { runId, images: [] };
  for (const test of tests) {
    const p = test.pair;
    p.review = {
      referenceHash: hash(resolve(p.reference)),
      testHash: hash(resolve(p.test)),
    };
    manifest.images.push({
      fileName: p.fileName,
      referenceHash: hash(resolve(p.reference)),
      testHash: hash(resolve(p.test)),
      error: p.engineErrorMsg || (p.baselineMissing ? null : p.error) || null,
    });
    for (const field of ["reference", "test", "diffImage"]) {
      if (!p[field]) continue;
      const source = resolve(p[field]);
      if (!(await fs.pathExists(source))) {
        p[field] = null;
        continue;
      }
      const name = hash(source) + path.extname(source);
      await fs.copy(source, path.join(destination, "assets", name));
      await fs.writeFile(
        path.join(destination, "assets", name + ".js"),
        "window.qualityLensAssetData=" +
          JSON.stringify(
            "data:image/" +
              (/\.png$/i.test(name) ? "png" : "jpeg") +
              ";base64," +
              (await fs.readFile(source)).toString("base64"),
          ) +
          ";",
      );
      p[field] = "assets/" + name;
    }
    delete p.referenceLog;
    delete p.testLog;
  }
  if (
    user.dynamicTestId &&
    (await fs.pathExists(path.join(run, "report.json")))
  ) {
    const previous = await fs.readJson(path.join(run, "report.json"));
    tests = previous.tests
      .filter((t) => !tests.some((n) => n.pair.fileName === t.pair.fileName))
      .concat(tests);
    if (await fs.pathExists(path.join(run, "qualitylens-review.json"))) {
      const old = await fs.readJson(path.join(run, "qualitylens-review.json"));
      manifest.images = old.images
        .filter((p) => !manifest.images.some((n) => n.fileName === p.fileName))
        .concat(manifest.images);
    }
  }
  const historyRoot = resolve(config.bitmaps_reference) + ".history";
  await fs.ensureDir(historyRoot);
  const history = [];
  for (const id of (await fs.readdir(historyRoot))
    .filter(safeId)
    .sort()
    .reverse()
    .slice(0, 20)) {
    const file = path.join(historyRoot, id, "summary.json");
    if (id !== runId && (await fs.pathExists(file)))
      history.push({
        ...(await fs.readJson(file)),
        directory: path.join(historyRoot, id),
      });
  }
  const data = {
    id: config.id,
    runId,
    createdAt: new Date().toISOString(),
    testSuite: reporter.testSuite,
    tests,
    history: [],
  };
  const summary = {
    runId,
    createdAt: data.createdAt,
    passed: tests.filter((t) => t.status === "pass").length,
    failed: tests.filter((t) => t.status !== "pass").length,
  };
  const source = path.resolve(__dirname, "../../compare/qualitylens");
  async function emit(dir) {
    await fs.ensureDir(dir);
    for (const name of [
      "index.html",
      "report.css",
      "report.js",
      "pdf-export.js",
    ])
      await fs.copy(path.join(source, name), path.join(dir, name));
    await fs.copy(
      require.resolve("jspdf/dist/jspdf.umd.min.js"),
      path.join(dir, "jspdf.umd.min.js"),
    );
    await fs.copy(
      path.join(path.dirname(require.resolve("jspdf/package.json")), "LICENSE"),
      path.join(dir, "jspdf-LICENSE.txt"),
    );
    const payload = {
      ...data,
      history: history.map(({ directory, ...item }) => ({
        ...item,
        url: path
          .relative(dir, path.join(directory, "index.html"))
          .split(path.sep)
          .join("/"),
      })),
    };
    await fs.writeFile(
      path.join(dir, "config.js"),
      "report(" + JSON.stringify(payload).replace(/</g, "\\u003c") + ");",
    );
    await fs.writeJson(path.join(dir, "summary.json"), summary, { spaces: 2 });
  }
  await emit(destination);
  const archive = path.join(historyRoot, runId);
  await fs.ensureDir(archive);
  // A reused report directory also contains assets from older runs. Archive
  // only this run's images so history storage grows with its actual captures.
  const assets = new Set(
    tests.flatMap(({ pair }) =>
      [pair.reference, pair.test, pair.diffImage].filter(Boolean),
    ),
  );
  for (const asset of assets) {
    if (!/^assets\/[a-f0-9]{64}\.(png|jpe?g)$/i.test(asset))
      throw new Error("Invalid report asset path");
    await fs.copy(path.join(destination, asset), path.join(archive, asset));
    if (await fs.pathExists(path.join(destination, asset + ".js")))
      await fs.copy(
        path.join(destination, asset + ".js"),
        path.join(archive, asset + ".js"),
      );
  }
  await emit(archive);
  await fs.writeJson(path.join(run, "report.json"), data, { spaces: 2 });
  await fs.writeJson(path.join(run, "qualitylens-review.json"), manifest, {
    spaces: 2,
  });
  if (config.openReport && config.report?.includes("browser"))
    await require("../command/index")("_openReport", config);
};
