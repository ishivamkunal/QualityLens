const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { start } = require("../studio/platform-server");
test("hosted preview isolates workspace records and refuses network execution", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ql-tenants-"));
  const tokens = ["a".repeat(32), "b".repeat(32)];
  const app = start({
    port: 0,
    dataRoot: root,
    env: {
      QUALITYLENS_MODE: "hosted",
      QUALITYLENS_PUBLIC_ORIGIN: "https://qa.example",
      QUALITYLENS_ACCOUNTS_JSON: JSON.stringify(
        tokens.map((token, i) => ({ workspaceId: `team-${i}`, token })),
      ),
    },
  });
  await new Promise((r) =>
    app.server.listening ? r() : app.server.once("listening", r),
  );
  const request = (endpoint, token, body) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: app.server.address().port,
          path: endpoint,
          method: body ? "POST" : "GET",
          headers: {
            host: "qa.example",
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
        (res) => {
          let data = "";
          res.on("data", (c) => (data += c));
          res.on("end", () =>
            resolve({ status: res.statusCode, data: JSON.parse(data) }),
          );
        },
      );
      req.on("error", reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
  try {
    assert.equal((await request("/api/v3/projects")).status, 401);
    const project = await request("/api/v3/projects", tokens[0], {
      name: "Workspace A",
      url: "https://93.184.216.34/",
    });
    assert.equal(project.status, 201);
    assert.equal((await request("/api/v3/projects", tokens[0])).data.length, 1);
    assert.equal((await request("/api/v3/projects", tokens[1])).data.length, 0);
    assert.equal(
      (await request("/api/v3/projects/" + project.data.id, tokens[1])).status,
      404,
    );
    assert.equal(
      (
        await request("/api/v3/runs", tokens[0], {
          projectId: project.data.id,
          type: "web",
        })
      ).status,
      503,
    );
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
