"use strict";
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

class Store {
  constructor(root, { rename = fs.rename } = {}) {
    this.root = root;
    this.chain = Promise.resolve();
    this.rename = rename;
  }
  async init() {
    await fs.mkdir(this.root, { recursive: true });
  }
  file(kind, id) {
    if (!/^[a-z]+$/.test(kind) || !/^[a-zA-Z0-9-]+$/.test(id))
      throw new Error("Invalid record key");
    return path.join(this.root, kind, `${id}.json`);
  }
  async get(kind, id) {
    try {
      return JSON.parse(await fs.readFile(this.file(kind, id), "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }
  async list(kind) {
    const dir = path.dirname(this.file(kind, "list"));
    let names;
    try {
      names = await fs.readdir(dir);
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    // One truncated or hand-edited record must not hide the whole history.
    // Skip it, warn, and keep listing the rest.
    const records = await Promise.all(
      names
        .filter((n) => n.endsWith(".json"))
        .map((n) =>
          this.get(kind, n.slice(0, -5)).catch((e) => {
            console.warn(`Skipping unreadable ${kind} record ${n}: ${e.message}`);
            return null;
          }),
        ),
    );
    return records.filter(Boolean);
  }
  put(kind, record) {
    const task = this.chain.then(async () => {
      const target = this.file(kind, record.id);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.${crypto.randomUUID()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            await this.rename(tmp, target);
            break;
          } catch (e) {
            if (!["EPERM", "EACCES", "EBUSY"].includes(e.code) || attempt >= 7)
              throw e;
            await new Promise((resolve) =>
              setTimeout(resolve, Math.min(25 * 2 ** attempt, 400)),
            );
          }
        }
      } catch (e) {
        await fs.unlink(tmp).catch(() => {});
        throw e;
      }
      return record;
    });
    this.chain = task.catch(() => {});
    return task;
  }
}
module.exports = { Store };
