"use strict";
require("dotenv").config();
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createAccessControl, sameSecret } = require("./access-control");
const { createPlatform } = require("../platform");

function clearStaleSessionCookies() {
  const { BACKSTOP_DATA } = require("../src/utils/project-paths");
  const file = path.join(BACKSTOP_DATA, "cookies.json");
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8").trim() !== "[]") fs.writeFileSync(file, "[]", "utf8");
  } catch (_) {}
}

// One process, one port, one origin. The dashboard and the /api/v3 tools run
// under a strict policy. Engine-owned paths (run artefacts and the engine API)
// use a scoped policy because the generated HTML reports carry inline scripts.
const STRICT_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const ENGINE_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";

function start(options = {}) {
  const env = options.env || process.env;
  if (env.QL_WATCH_PARENT === "1" && process.platform !== "win32") watchParent();
  const access = createAccessControl(env);
  // Behind a QualityLens server (server/engines.js) this port answers only the
  // gateway. The key leaves the environment at once, so no browser or child
  // process this engine starts ever holds it.
  const gatewayKey = env.QL_GATEWAY_KEY || "";
  delete process.env.QL_GATEWAY_KEY;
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
    // The dashboard needs none of these browser features (OWASP ZAP 10063).
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()");
    res.setHeader("Content-Security-Policy", STRICT_CSP);
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (gatewayKey && !sameSecret(req.headers["x-ql-gateway-key"] || "", gatewayKey)) {
      json(res, 403, { error: "Open QualityLens at its own address." });
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") {
      json(res, 200, { status: "ok", version: require("../package.json").version, mode: access.mode });
      return;
    }
    // The dashboard asks who is signed in. On your own computer there is no
    // sign-in; on a server the gateway (server/gateway.js) answers this.
    if (req.method === "GET" && url.pathname === "/api/server/session" && !access.hosted) {
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    const result = await access.handle(req, res, url);
    if (result.handled) return;

    // Old entry points from earlier versions forward into the one dashboard.
    const forwards = { "/engines": "/#/launch", "/engines/": "/#/launch", "/workspace": "/", "/workspace/": "/", "/legacy": "/" };
    if (req.method === "GET" && forwards[url.pathname]) {
      res.writeHead(302, { Location: forwards[url.pathname] });
      res.end();
      return;
    }
    const engineOwned =
      (url.pathname.startsWith("/api/") &&
        !url.pathname.startsWith("/api/v3/")) ||
      url.pathname.startsWith("/backstop_data/") ||
      url.pathname.startsWith("/open-");
    if (engineOwned) {
      res.setHeader("Content-Security-Policy", ENGINE_CSP);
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
    if (req.method === "GET" && url.pathname === "/") {
      stream(res, "app/index.html", "text/html; charset=utf-8");
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/app/")) {
      const appRoot = path.join(__dirname, "app");
      const target = path.join(appRoot, decodeURIComponent(url.pathname.slice(5)));
      const types = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
      const type = types[path.extname(target).toLowerCase()];
      if (!type || !target.startsWith(appRoot + path.sep) || !fs.existsSync(target)) {
        json(res, 404, { error: "Not found" });
        return;
      }
      stream(res, path.relative(__dirname, target), type);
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
  server.on("error", (e) => {
    if (e && e.code === "EADDRINUSE") {
      console.error(`QualityLens: port ${port} on ${host} is already in use. Close the other program or set STUDIO_PORT to a free port (0 picks one).`);
      process.exit(1);
    }
    throw e;
  });
  server.listen(port, host, () => {
    process.env.STUDIO_PORT = String(server.address().port);
    // A run that ended abnormally (crash, window closed, power loss) never
    // reached the end-of-run cleanup: never leave its session cookies at rest.
    if (!access.hosted) {
      clearStaleSessionCookies();
      if (options.prewarm !== false) setTimeout(() => { try { engine().prewarm(); } catch (_) { /* an optimisation only */ } }, 200).unref();
    }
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
/**
 * Started by the desktop app on macOS or Linux: if that app disappears without
 * saying goodbye (a crash, Force Quit), stop too, with everything started here.
 */
function watchParent(everyMs = 2000) {
  const parent = process.ppid;
  const timer = setInterval(() => {
    if (process.ppid === parent) return;
    clearInterval(timer);
    // This process leads the group its browsers and engines belong to.
    try { process.kill(-process.pid, "SIGTERM"); } catch (_) { /* not a group leader */ }
    setTimeout(() => process.exit(0), 1500);
  }, everyMs);
  timer.unref();
}

if (require.main === module) {
  const app = start();
  for (const s of ["SIGINT", "SIGTERM"])
    process.on(s, () => app.close().then(() => process.exit(0)));
}
module.exports = { start };
