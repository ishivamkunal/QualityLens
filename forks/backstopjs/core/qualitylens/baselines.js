"use strict";
const fs = require("fs-extra");
const path = require("node:path");
const crypto = require("node:crypto");
const { hash } = require("./compare");
const safeId = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,120}$/.test(value);
const versionId = () =>
  new Date().toISOString().replace(/[^0-9]/g, "") +
  "-" +
  crypto.randomBytes(4).toString("hex");
// Restorable versions are useful; an unbounded copy of every baseline is not.
const VERSIONS_TO_KEEP = Math.max(1, Number(process.env.QL_BASELINE_VERSIONS_TO_KEEP) || 5);
async function pruneVersions(versions) {
  const entries = await fs.readdir(versions, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && /^\d{14}-[a-f0-9]{8}$/.test(e.name))
    .map((e) => e.name)
    .sort();
  for (const name of dirs.slice(0, Math.max(0, dirs.length - VERSIONS_TO_KEEP))) {
    await fs.remove(path.join(versions, name));
  }
}
async function update(reference, operation, metadata = {}) {
  reference = path.resolve(reference);
  await fs.ensureDir(path.dirname(reference));
  const lock = reference + ".lock";
  let fd;
  try {
    fd = await fs.open(lock, "wx");
  } catch (e) {
    throw new Error(
      "Baseline is locked by another writer. If a process crashed, inspect and remove " +
        lock,
    );
  }
  const id = versionId(),
    stage = reference + ".stage-" + id,
    backup = reference + ".previous-" + id;
  let moved = false,
    committed = false;
  try {
    if (await fs.pathExists(reference)) await fs.copy(reference, stage);
    else await fs.ensureDir(stage);
    await operation(stage);
    const versions = reference + ".versions";
    await fs.ensureDir(versions);
    if (await fs.pathExists(reference)) {
      const destination = path.join(versions, id);
      await fs.copy(reference, destination);
      await fs.writeJson(
        path.join(destination, "qualitylens-version.json"),
        { id, createdAt: new Date().toISOString(), ...metadata },
        { spaces: 2 },
      );
      await fs.rename(reference, backup);
      moved = true;
    }
    await fs.rename(stage, reference);
    committed = true;
    if (moved) await fs.remove(backup);
    try { await pruneVersions(versions); } catch (e) { /* retention must not fail the commit */ }
    return { version: id, reference };
  } catch (e) {
    if (moved && !committed) await fs.rename(backup, reference);
    throw e;
  } finally {
    await fs.remove(stage);
    await fs.close(fd);
    await fs.remove(lock);
  }
}
async function approve(config) {
  const reference = path.resolve(config.projectPath, config.bitmaps_reference);
  if (config.args.restore) {
    const id = String(config.args.restore);
    if (!safeId(id)) throw new Error("Invalid version identifier");
    const source = path.join(reference + ".versions", id);
    if (!(await fs.pathExists(path.join(source, "qualitylens-version.json"))))
      throw new Error("Baseline version not found");
    return update(
      reference,
      async (stage) => {
        await fs.emptyDir(stage);
        await fs.copy(source, stage);
        await fs.remove(path.join(stage, "qualitylens-version.json"));
      },
      { action: "restore", sourceVersion: id },
    );
  }
  if (!config.args.review)
    throw new Error(
      "Review images in the HTML report, export an approval request, then run approve --review=approval.json",
    );
  const request = await fs.readJson(path.resolve(config.args.review));
  if (
    !safeId(request.runId) ||
    !Array.isArray(request.files) ||
    !request.files.length
  )
    throw new Error("Invalid approval request");
  const run = path.resolve(
    config.projectPath,
    config.bitmaps_test,
    request.runId,
  );
  const manifest = await fs.readJson(path.join(run, "qualitylens-review.json"));
  if (request.runId !== manifest.runId)
    throw new Error("Run identity mismatch");
  return update(
    reference,
    async (stage) => {
      const files = [...new Set(request.files)];
      const entries = files.map((name) => {
        if (typeof name !== "string" || path.basename(name) !== name)
          throw new Error("Invalid image identifier");
        const entry = manifest.images.find((i) => i.fileName === name);
        if (!entry || entry.error)
          throw new Error("Image has no approvable capture");
        const reviewed = request.images?.find((i) => i.fileName === name);
        if (
          !reviewed ||
          reviewed.testHash !== entry.testHash ||
          reviewed.referenceHash !== entry.referenceHash
        )
          throw new Error(
            "Stale approval: request does not match the images in this run.",
          );
        if (
          hash(path.join(run, name)) !== entry.testHash ||
          hash(path.join(reference, name)) !== entry.referenceHash
        )
          throw new Error(
            "Stale approval: capture or baseline changed. Generate a fresh test report.",
          );
        return entry;
      });
      for (const entry of entries)
        await fs.copy(
          path.join(run, entry.fileName),
          path.join(stage, entry.fileName),
        );
      await fs.writeJson(
        path.join(stage, "qualitylens-approval.json"),
        {
          runId: request.runId,
          files,
          approvedAt: new Date().toISOString(),
          note: String(request.note || "").slice(0, 2000),
        },
        { spaces: 2 },
      );
    },
    { action: "approve", runId: request.runId },
  );
}
module.exports = { update, approve, safeId };
