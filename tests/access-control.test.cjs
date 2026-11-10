const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createAccessControl } = require("../studio/access-control");
const fakeResponse = () => ({
  headers: {},
  setHeader(k, v) {
    this.headers[k] = v;
  },
  writeHead(status, headers) {
    this.status = status;
    Object.assign(this.headers, headers);
  },
  end(body) {
    this.body = JSON.parse(body);
  },
});
test("local API blocks cross-site requests and rebinding hosts", async () => {
  const a = createAccessControl({});
  try {
    for (const headers of [
      { host: "evil.example" },
      { host: "127.0.0.1:7891", origin: "https://evil.example" },
    ]) {
      const res = fakeResponse();
      assert.equal(
        (
          await a.handle(
            { headers, method: "GET" },
            res,
            new URL("http://localhost/api/v3/projects"),
          )
        ).handled,
        true,
      );
      assert.equal(res.status, 403);
    }
  } finally {
    a.close();
  }
});
test("hosted startup requires HTTPS and configured strong workspace credentials", () => {
  assert.throws(() => createAccessControl({ QUALITYLENS_MODE: "hosted" }));
  assert.throws(() =>
    createAccessControl({
      QUALITYLENS_MODE: "hosted",
      QUALITYLENS_PUBLIC_ORIGIN: "https://qa.example",
      QUALITYLENS_ACCOUNTS_JSON: "[]",
    }),
  );
});
test("hosted bearer credentials resolve isolated workspaces and reject legacy APIs", async () => {
  const token = "a".repeat(32);
  const a = createAccessControl({
    QUALITYLENS_MODE: "hosted",
    QUALITYLENS_PUBLIC_ORIGIN: "https://qa.example",
    QUALITYLENS_ACCOUNTS_JSON: JSON.stringify([
      { workspaceId: "team-a", token },
    ]),
  });
  try {
    const req = {
      method: "GET",
      headers: { host: "qa.example", authorization: `Bearer ${token}` },
    };
    let res = fakeResponse();
    let result = await a.handle(
      req,
      res,
      new URL("https://qa.example/api/v3/projects"),
    );
    assert.equal(result.account.workspaceId, "team-a");
    res = fakeResponse();
    await a.handle(req, res, new URL("https://qa.example/api/configs"));
    assert.equal(res.status, 403);
    res = fakeResponse();
    await a.handle(
      { ...req, headers: { host: "qa.example" } },
      res,
      new URL("https://qa.example/api/v3/projects"),
    );
    assert.equal(res.status, 401);
  } finally {
    a.close();
  }
});
