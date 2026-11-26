"use strict";
require("dotenv").config();
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createAccessControl } = require("./access-control");
const { createPlatform } = require("../platform");

// One process, one port, one origin. The v3 workspace keeps a strict policy; the
// engine studio is a legacy surface whose dashboard still relies on inline
// scripts and inline handlers, so it is served under a scoped, weaker policy.
const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";
const ENGINE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";

const SHELL_ASSETS = {
  "/assets/website-workflow.css": ["assets/website-workflow.css", "text/css; charset=utf-8"],
  "/assets/platform.css": ["assets/platform.css", "text/css; charset=utf-8"],
  "/assets/tokens.css": ["assets/tokens.css", "text/css; charset=utf-8"],
  "/assets/components.css": [
    "assets/components.css",
    "text/css; charset=utf-8",
  ],
  "/assets/platform.js": [
    "assets/platform.js",
    "text/javascript; charset=utf-8",
  ],
};

function start(options = {}) {
  const env = options.env || process.env;
  const access = createAccessControl(env);
  const port = Number(options.port ?? env.STUDIO_PORT ?? 7891);
  const dataRoot = path.resolve(
    options.dataRoot ||
      env.QUALITYLENS_DATA_DIR ||
      path.join(__dirname, "../qualitylens-data"),
  );
  // The engine studio reads its port at load time for its same-origin checks.
  // It is required lazily, once the socket is bound, so an ephemeral port (0)
  // still yields the real port rather than a stale placeholder.
  let engineApp = null;
  const engine = () => (engineApp ||= require("./server"));
  const instances = new Map();
  function workspace(id) {
    if (!instances.has(id))
      instances.set(
        id,
        createPlatform({
          root: path.join(dataRoot, "workspaces", id),
          hosted: access.hosted,
        }),
      );
    return instances.get(id);
  }
  function json(res, status, body) {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(body));
  }
  function stream(res, relative, type) {
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
    fs.createReadStream(path.join(__dirname, relative))
      .on("error", () => {
        if (!res.headersSent) json(res, 404, { error: "Not found" });
      })
      .pipe(res);
  }
  async function handle(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", STRICT_CSP);
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (req.method === "GET" && url.pathname === "/health") {
      json(res, 200, { status: "ok", version: "3.0.0", mode: access.mode });
      return;
    }
    const result = await access.handle(req, res, url);
    if (result.handled) return;

    // Unified engine studio. Its dashboard references absolute /assets and /api
    // paths, so only the entry path is rewritten; the rest is already reachable.
    const engineEntry =
      url.pathname === "/engines" || url.pathname === "/engines/";
    // The engine studio's job (set up and run checks) now lives in New scan.
    if (
      req.method === "GET" &&
      engineEntry &&
      url.searchParams.get("legacy") !== "1" &&
      url.searchParams.get("workspace") !== "1"
    ) {
      res.writeHead(302, { Location: "/#/launch" });
      res.end();
      return;
    }
    const engineOwned =
      engineEntry ||
      (url.pathname.startsWith("/api/") &&
        !url.pathname.startsWith("/api/v3/")) ||
      url.pathname.startsWith("/backstop_data/") ||
      url.pathname.startsWith("/open-") ||
      url.pathname.startsWith("/assets/simple-studio.");
    if (engineOwned) {
      res.setHeader("Content-Security-Policy", ENGINE_CSP);
      if (engineEntry && url.searchParams.get('workspace') === '1') res.setHeader('X-Frame-Options','SAMEORIGIN');
      if (engineEntry) req.url = "/";
      await engine().handleRequest(req, res);
      return;
    }

    if (url.pathname.startsWith("/api/v3/")) {
      if (
        access.hosted &&
        req.method === "POST" &&
        (url.pathname === "/api/v3/runs" ||
          url.pathname.startsWith("/api/v3/ai/"))
      ) {
        json(res, 503, {
          error:
            "Hosted execution requires an isolated worker and egress controls. This preview does not execute targets or models from public requests.",
        });
        return;
      }
      const platform = workspace(result.account.workspaceId);
      if (await platform.handle(req, res, url)) return;
      json(res, 404, { error: "API route not found" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/legacy") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>QualityLens engine studio</title><main><h1>Engine studio</h1><p>The engine studio is part of this workspace now. <a href="/engines">Open the engine studio</a>.</p><p><a href="/">Return to QualityLens</a></p></main></html>',
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/components.html") {
      stream(res, "components.html", "text/html; charset=utf-8");
      return;
    }
    // Mission control is the front door; the earlier workspace stays reachable.
    if (req.method === "GET" && url.pathname === "/") {
      stream(res, "app/index.html", "text/html; charset=utf-8");
      return;
    }
    // One product, one dashboard: the earlier workspace and engine studio
    // forward into it. ?legacy=1 keeps them reachable for their own audits.
    const legacy = url.searchParams.get("legacy") === "1";
    if (req.method === "GET" && (url.pathname === "/workspace" || url.pathname === "/workspace/")) {
      if (!legacy) {
        res.writeHead(302, { Location: "/" });
        res.end();
        return;
      }
      stream(res, "platform.html", "text/html; charset=utf-8");
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/app/")) {
      const appRoot = path.join(__dirname, "app");
      const target = path.join(appRoot, decodeURIComponent(url.pathname.slice(5)));
      const types = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };
      const type = types[path.extname(target).toLowerCase()];
      if (!type || !target.startsWith(appRoot + path.sep) || !fs.existsSync(target)) {
        json(res, 404, { error: "Not found" });
        return;
      }
      stream(res, path.relative(__dirname, target), type);
      return;
    }
    const asset = SHELL_ASSETS[url.pathname];
    if (req.method === "GET" && asset) {
      stream(res, asset[0], asset[1]);
      return;
    }
    json(res, 404, { error: "Not found" });
  }
  const server = http.createServer((req, res) =>
    handle(req, res).catch((e) => {
      if (!res.headersSent)
        json(res, 500, { error: "Request could not be completed" });
      else res.destroy();
      console.error("[QualityLens]", e.message);
    }),
  );
  server.requestTimeout = 120000;
  server.headersTimeout = 15000;
  const host = access.hosted
    ? env.QUALITYLENS_HOST || "127.0.0.1"
    : "127.0.0.1";
  server.listen(port, host, () => {
    process.env.STUDIO_PORT = String(server.address().port);
    console.log(
      `QualityLens · http://${host}:${server.address().port} · ${access.mode} mode · engine studio at /engines`,
    );
  });
  const close = async () => {
    access.close();
    await Promise.all([...instances.values()].map((p) => p.close()));
    await new Promise((r) => server.close(r));
  };
  return { server, close, access };
}
if (require.main === module) {
  const app = start();
  for (const s of ["SIGINT", "SIGTERM"])
    process.on(s, () => app.close().then(() => process.exit(0)));
}
module.exports = { start };
