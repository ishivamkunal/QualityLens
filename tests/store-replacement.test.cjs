const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { Store } = require("../platform/store");
test("atomic updates retry transient Windows file locks without deleting the prior version", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-lock-"));
  try {
    let attempts = 0;
    const store = new Store(root, {
      rename: async (from, to) => {
        attempts++;
        if (attempts === 2 || attempts === 3) {
          assert.equal((await store.get("runs", "one")).status, "queued");
          const error = new Error("Simulated Windows reader lock");
          error.code = "EPERM";
          throw error;
        }
        await fs.rename(from, to);
      },
    });
    await store.put("runs", { id: "one", status: "queued" });
    await store.put("runs", { id: "one", status: "running" });
    assert.equal((await store.get("runs", "one")).status, "running");
    assert.equal(attempts, 4);
    assert.equal((await fs.readdir(path.join(root, "runs"))).length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
