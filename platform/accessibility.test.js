"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const {
  describe: describeTags,
  summarize,
  groupIssues,
  criterion,
} = require("./accessibility");
const { createPlatform } = require("./index");
const { Store } = require("./store");

test("axe tags map to WCAG criteria, level and versions", () => {
  const result = describeTags(["wcag2a", "wcag111", "cat.text-alternatives"]);
  assert.deepEqual(result.criteria, ["1.1.1"]);
  assert.equal(result.level, "A");
  assert.deepEqual(result.versions, ["2.0"]);
  assert.equal(criterion("wcag1412"), "1.4.12");
  assert.equal(criterion("cat.forms"), null);
});

test("criteria sort numerically and the strictest stated level wins", () => {
  const result = describeTags(["wcag21aa", "wcag412", "wcag142", "wcag1412"]);
  assert.deepEqual(result.criteria, ["1.4.2", "1.4.12", "4.1.2"]);
  assert.equal(result.level, "AA");
  assert.deepEqual(result.versions, ["2.1"]);
  const strictest = describeTags(["wcag22aaa", "wcag2a"]);
  assert.equal(strictest.level, "AAA");
  assert.deepEqual(strictest.versions, ["2.0", "2.2"]);
});

test("summarize counts severities, levels and referenced criteria", () => {
  const summary = summarize([
    {
      ruleId: "image-alt",
      title: "Images must have alternate text",
      severity: "critical",
      wcag: { criteria: ["1.1.1"], level: "A" },
    },
    {
      ruleId: "image-alt",
      title: "Images must have alternate text",
      severity: "critical",
      wcag: { criteria: ["1.1.1"], level: "A" },
    },
    {
      ruleId: "color-contrast",
      title: "Elements must meet minimum color contrast ratio",
      severity: "serious",
      wcag: { criteria: ["1.4.3"], level: "AA" },
    },
    { ruleId: "landmark", title: "Unclassified rule", severity: "mystery" },
  ]);
  assert.equal(summary.total, 4);
  assert.equal(summary.bySeverity.critical, 2);
  assert.equal(summary.bySeverity.serious, 1);
  assert.equal(summary.bySeverity.unknown, 1);
  assert.equal(summary.byLevel.A, 2);
  assert.equal(summary.byLevel.AA, 1);
  assert.equal(summary.byLevel.unknown, 1);
  assert.deepEqual(summary.criteria, ["1.1.1", "1.4.3"]);
  assert.equal(summary.rules[0].ruleId, "image-alt");
  assert.equal(summary.rules[0].count, 2);
});

test("groupIssues aggregates occurrences and open/resolved history by fingerprint", () => {
  const groups = groupIssues([
    {
      id: "a",
      fingerprint: "fp1",
      title: "Alt text",
      severity: "critical",
      status: "resolved",
      selector: "img.hero",
      ruleId: "image-alt",
      runId: "r1",
      createdAt: "2026-10-01T10:00:00Z",
    },
    {
      id: "b",
      fingerprint: "fp1",
      title: "Alt text",
      severity: "critical",
      status: "open",
      selector: "img.hero",
      ruleId: "image-alt",
      runId: "r2",
      createdAt: "2026-10-02T10:00:00Z",
    },
    {
      id: "c",
      fingerprint: "fp2",
      title: "Contrast",
      severity: "serious",
      status: "open",
      selector: ".muted",
      ruleId: "color-contrast",
      runId: "r2",
      createdAt: "2026-10-02T10:00:00Z",
    },
  ]);
  assert.equal(groups.length, 2);
  const [first, second] = groups;
  assert.equal(first.fingerprint, "fp1");
  assert.equal(first.occurrenceCount, 2);
  assert.equal(first.openCount, 1);
  assert.equal(first.resolvedCount, 1);
  assert.deepEqual(first.selectors, ["img.hero"]);
  assert.deepEqual(first.issueIds, ["a", "b"]);
  assert.deepEqual(first.runIds, ["r1", "r2"]);
  assert.equal(first.firstSeen, "2026-10-01T10:00:00Z");
  assert.equal(first.lastSeen, "2026-10-02T10:00:00Z");
  assert.equal(second.fingerprint, "fp2");
});

function request(method, body) {
  const text = body ? JSON.stringify(body) : "";
  return {
    method,
    async *[Symbol.asyncIterator]() {
      if (text) yield Buffer.from(text);
    },
  };
}
function capture() {
  const state = {};
  return {
    state,
    writeHead(status) {
      state.status = status;
    },
    end(body) {
      state.body = body ? JSON.parse(body) : null;
    },
  };
}

test("accessibility endpoint groups findings and resolves a fingerprint", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-a11y-api-"));
  const platform = createPlatform({ root, modelsRoot: root });
  try {
    const store = new Store(path.join(root, "platform", "data"));
    await store.init();
    const base = {
      type: "accessibility",
      projectId: "p1",
      fingerprint: "fp-alt",
      title: "Images must have alternate text",
      severity: "critical",
      status: "open",
      ruleId: "image-alt",
      selector: "img.hero",
      runId: "r1",
      createdAt: "2026-10-01T00:00:00Z",
      wcag: { criteria: ["1.1.1"], level: "A", versions: ["2.0"] },
    };
    await store.put("issues", { ...base, id: "i1" });
    await store.put("issues", { ...base, id: "i2", selector: "img.logo" });
    await store.put("issues", {
      id: "v1",
      type: "visual",
      projectId: "p1",
      fingerprint: "other",
      title: "Visual change",
      severity: "error",
      status: "open",
    });

    const list = capture();
    assert.equal(
      await platform.handle(
        request("GET"),
        list,
        new URL("http://local/api/v3/accessibility"),
      ),
      true,
    );
    assert.equal(list.state.status, 200);
    assert.equal(list.state.body.groups.length, 1);
    assert.equal(list.state.body.groups[0].ruleId, "image-alt");
    assert.equal(list.state.body.groups[0].occurrenceCount, 2);
    assert.deepEqual(list.state.body.summary.criteria, ["1.1.1"]);

    const resolve = capture();
    assert.equal(
      await platform.handle(
        request("POST", {
          fingerprint: "fp-alt",
          status: "resolved",
          note: "Fixed in header",
        }),
        resolve,
        new URL("http://local/api/v3/accessibility/resolve"),
      ),
      true,
    );
    assert.equal(resolve.state.status, 200);
    assert.equal(resolve.state.body.updated, 2);
    assert.equal((await store.get("issues", "i1")).status, "resolved");
    assert.equal((await store.get("issues", "i2")).note, "Fixed in header");

    const after = capture();
    await platform.handle(
      request("GET"),
      after,
      new URL("http://local/api/v3/accessibility"),
    );
    assert.equal(after.state.body.groups[0].openCount, 0);
    assert.equal(after.state.body.groups[0].resolvedCount, 2);
  } finally {
    await platform.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
