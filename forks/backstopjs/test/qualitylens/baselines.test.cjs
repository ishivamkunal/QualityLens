const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs-extra");
const os = require("node:os");
const path = require("node:path");
const { update, approve } = require("../../core/qualitylens/baselines");
const { hash } = require("../../core/qualitylens/compare");

test("first baseline approval works and reused run IDs reject old reviewed hashes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-review-"));
  try {
    const capture = path.join(root, "runs", "same-run", "a.png");
    const requestPath = path.join(root, "approval.json");
    const manifestPath = path.join(
      root,
      "runs",
      "same-run",
      "qualitylens-review.json",
    );
    await fs.outputFile(capture, "first capture");
    const entry = {
      fileName: "a.png",
      testHash: hash(capture),
      referenceHash: null,
      error: null,
    };
    await fs.writeJson(requestPath, {
      runId: "same-run",
      files: ["a.png"],
      images: [entry],
    });
    await fs.writeJson(manifestPath, { runId: "same-run", images: [entry] });
    const config = {
      projectPath: root,
      bitmaps_reference: "reference",
      bitmaps_test: "runs",
      args: { review: requestPath },
    };
    await approve(config);
    const reference = path.join(root, "reference", "a.png");
    assert.equal(await fs.readFile(reference, "utf8"), "first capture");
    await fs.writeFile(capture, "replacement capture");
    await fs.writeJson(manifestPath, {
      runId: "same-run",
      images: [
        { ...entry, testHash: hash(capture), referenceHash: hash(reference) },
      ],
    });
    await assert.rejects(approve(config), /Stale approval/);
    assert.equal(await fs.readFile(reference, "utf8"), "first capture");
  } finally {
    await fs.remove(root);
  }
});
test("failed baseline writes preserve old bytes; successful updates archive the old version", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-baseline-")),
    ref = path.join(root, "reference");
  try {
    await fs.outputFile(path.join(ref, "image.png"), "old");
    await assert.rejects(
      update(ref, async (stage) => {
        await fs.writeFile(path.join(stage, "image.png"), "bad");
        throw new Error("failed capture");
      }),
      /failed capture/,
    );
    assert.equal(await fs.readFile(path.join(ref, "image.png"), "utf8"), "old");
    const result = await update(ref, (stage) =>
      fs.writeFile(path.join(stage, "image.png"), "new"),
    );
    assert.equal(
      await fs.readFile(
        path.join(ref + ".versions", result.version, "image.png"),
        "utf8",
      ),
      "old",
    );
    assert.equal(await fs.readFile(path.join(ref, "image.png"), "utf8"), "new");
  } finally {
    await fs.remove(root);
  }
});
test("concurrent baseline writers are rejected", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-lock-")),
    ref = path.join(root, "reference");
  let release, entered;
  const ready = new Promise((r) => (entered = r));
  try {
    const first = update(ref, async () => {
      entered();
      await new Promise((r) => (release = r));
    });
    await ready;
    await assert.rejects(
      update(ref, async () => {}),
      /locked/,
    );
    release();
    await first;
  } finally {
    release?.();
    await fs.remove(root);
  }
});
