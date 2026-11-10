const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const path = require("node:path");
test("stdio MCP handshake, tool discovery and invalid inputs use JSON-RPC only", async () => {
  const child = spawn(
    process.execPath,
    [path.resolve("scripts/qualitylens-mcp.cjs")],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (c) => (stdout += c));
  child.stderr.on("data", (c) => (stderr += c));
  child.stdin.end(
    [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "qualitylens_run_detail",
          arguments: { runId: "x", unexpected: "value" },
        },
      },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n") + "\n",
  );
  await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(stderr)),
    );
  });
  const results = stdout
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
  assert.equal(results.length, 3);
  assert.equal(results[0].result.protocolVersion, "2025-06-18");
  assert.ok(
    results[1].result.tools.some((t) => t.name === "qualitylens_findings"),
  );
  assert.equal(results[2].error.code, -32602);
  assert.equal(stderr, "");
});
