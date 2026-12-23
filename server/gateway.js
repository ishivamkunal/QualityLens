"use strict";

/**
 * gateway.js — QualityLens in a browser, for a team, on your own server.
 *
 * The dashboard people see is the same one the desktop app shows. This sits
 * in front of it: signs people in, decides what each may do, keeps
 * workspaces apart, writes the activity log, and passes everything else to
 * that workspace's own scanner (engines.js).
 *
 * It speaks plain HTTP and expects a TLS proxy in front (Caddy in the
 * supplied Docker setup). See deploy/README.md.
 *
 *   QL_PUBLIC_URL      https://qa.example.com, exactly as people type it
 *   QL_SERVER_DATA     data folder (accounts, activity, every workspace)
 *   QL_SERVER_PORT/HOST  8080 / 127.0.0.1
 *   QL_ADMIN_EMAIL, QL_ADMIN_PASSWORD   first administrator, used once
 *   QL_EGRESS_PROXY    http://egress:3128 (required unless QL_INSECURE_NO_EGRESS=1)
 *   QL_MAX_SCANS       scans running at the same time across workspaces (2)
 */

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { createAccounts } = require("./accounts");
const { createEngines } = require("./engines");

const APP = path.join(__dirname, "..", "studio", "app");
const VERSION = require("../package.json").version;
const TYPES = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".html": "text/html; charset=utf-8" };
const APP_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
// Reports quote text from websites nobody here controls. They open in a
// sandbox with an origin of their own, so nothing in one can act as the reader.
const REPORT_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads; default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// These act on, or describe, the server's own disk and desktop.
const NOT_HERE = [/^\/api\/reveal$/, /^\/open-/, /^\/api\/v3\/auth\//];

/** What an accepted request means in the activity log. */
function eventFor(method, p, body) {
  const parse = () => { try { return JSON.parse(body || "{}"); } catch (_) { return {}; } };
  let m;
  if (method === "POST" && p === "/api/run") { const b = parse(); const urls = String(b.urlsRaw || "").split("\n").map((s) => s.trim()).filter(Boolean); return ["scan-started", `${b.siteName ? `${b.siteName}: ` : ""}${urls[0] || ""}${urls.length > 1 ? ` and ${urls.length - 1} more` : ""}`]; }
  if (method === "POST" && p === "/api/stop") return ["scan-stopped", ""];
  if (method === "DELETE" && (m = /^\/api\/runs\/(.+)$/.exec(p))) return ["run-deleted", m[1]];
  if (method === "DELETE" && (m = /^\/api\/sites\/([^/]+)$/.exec(p))) return ["site-deleted", m[1]];
  if (method === "POST" && (m = /^\/api\/runs\/(.+)\/approve$/.exec(p))) return ["baseline-approved", `${m[1]}: ${(parse().files || []).length} screenshot(s)`];
  if (method === "POST" && (m = /^\/api\/sites\/([^/]+)\/triage$/.exec(p))) { const b = parse(); return ["triage", `${m[1]}: ${b.state || "cleared"}${b.title ? ` “${b.title}”` : ""}`]; }
  if (method === "POST" && (m = /^\/api\/sites\/([^/]+)\/budgets$/.exec(p))) return ["budgets-changed", m[1]];
  if (method === "POST" && p === "/api/configs") return ["setup-saved", String(parse().name || "")];
  if (method === "DELETE" && (m = /^\/api\/configs\/(.+)$/.exec(p))) return ["setup-deleted", m[1]];
  if (method !== "GET" && p.startsWith("/api/monitors")) return ["monitor-changed", `${method} ${String(parse().name || p.split("/").pop())}`];
  return null;
}

function createGateway(options = {}) {
  const env = options.env || process.env;
  const log = options.log || ((line) => console.log(`[server] ${line}`));
  const publicUrl = new URL(env.QL_PUBLIC_URL || "http://invalid.invalid");
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(publicUrl.hostname);
  if (publicUrl.hostname === "invalid.invalid" || publicUrl.pathname !== "/" || publicUrl.search || publicUrl.username || !/^https?:$/.test(publicUrl.protocol))
    throw new Error("Set QL_PUBLIC_URL to the address people use, like https://qa.example.com");
  if (publicUrl.protocol !== "https:" && !loopback) throw new Error("QL_PUBLIC_URL must be https: passwords and results would cross the network unprotected.");
  if (!env.QL_EGRESS_PROXY && env.QL_INSECURE_NO_EGRESS !== "1")
    throw new Error("QL_EGRESS_PROXY is not set. Without it anyone who can start a scan can reach the machines beside this server. Use the supplied Docker setup, or set QL_INSECURE_NO_EGRESS=1 if this server is alone on its network.");
  const secure = publicUrl.protocol === "https:";
  const cookieName = secure ? "__Host-ql" : "ql";
  const dataDir = path.resolve(env.QL_SERVER_DATA || path.join(__dirname, "..", "server-data"));
  const accounts = options.accounts || createAccounts(dataDir);
  const engines = options.engines || createEngines({ dataDir, egressProxy: env.QL_EGRESS_PROXY || "", log });
  const maxScans = Math.max(1, Number(env.QL_MAX_SCANS) || 2);

  // ── Activity: one line of JSON per event, per workspace ─────────────────
  const activityFile = (workspace) => path.join(engines.folders(workspace).base, "activity.jsonl");
  function record(workspace, email, event, detail = "") {
    const line = JSON.stringify({ at: new Date().toISOString(), email, event, detail: String(detail).replace(/[\u0000-\u001f]+/g, " ").slice(0, 300) });
    try { fs.mkdirSync(path.dirname(activityFile(workspace)), { recursive: true, mode: 0o700 }); fs.appendFileSync(activityFile(workspace), `${line}\n`, { mode: 0o600 }); } catch (e) { log(`activity log: ${e.message}`); }
  }
  function readActivity(workspace) {
    let text = "";
    try { text = fs.readFileSync(activityFile(workspace), "utf8"); } catch (_) { return []; }
    return text.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean).reverse();
  }

  // ── Slow down guessing: per address and per account ─────────────────────
  const attempts = new Map();
  function tooMany(key, limit, windowMs = 15 * 60 * 1000) {
    const t = Date.now();
    const a = attempts.get(key);
    if (!a || t - a.since > windowMs) { attempts.set(key, { since: t, count: 1 }); return false; }
    a.count += 1;
    return a.count > limit;
  }
  const tidy = setInterval(() => { const t = Date.now(); for (const [k, a] of attempts) if (t - a.since > 15 * 60 * 1000) attempts.delete(k); }, 60000);
  tidy.unref();
  // The TLS proxy is the only client; it says who called. Its own appended
  // entry is the last one, earlier ones can be made up by the caller.
  const clientOf = (req) => (env.QL_TRUST_PROXY === "0" ? "" : String(req.headers["x-forwarded-for"] || "").split(",").pop().trim()) || req.socket.remoteAddress || "?";

  const json = (res, status, body, headers = {}) => { res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers }); res.end(body === null ? "" : JSON.stringify(body)); };
  const fail = (res, status, error) => json(res, status, { error });
  const cookie = (value, maxAge) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}; Max-Age=${maxAge}`;
  const tokenOf = (req) => { for (const part of String(req.headers.cookie || "").split(";")) { const i = part.indexOf("="); if (part.slice(0, i).trim() === cookieName) return part.slice(i + 1).trim(); } return ""; };

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error("That request is too large."), { status: 413 })); req.pause(); } else chunks.push(c); });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
      req.on("aborted", () => reject(new Error("aborted")));
    });
  }
  async function readJson(req) {
    const text = (await readBody(req, 64 * 1024)).toString("utf8");
    try { const v = JSON.parse(text || "{}"); if (v && typeof v === "object" && !Array.isArray(v)) return v; } catch (_) { /* below */ }
    throw Object.assign(new Error("Invalid request."), { status: 400 });
  }

  function file(res, target, headers = {}) {
    const type = TYPES[path.extname(target).toLowerCase()];
    if (!type) return fail(res, 404, "Not found");
    fs.readFile(target, (e, buf) => {
      if (e) return fail(res, 404, "Not found");
      res.writeHead(200, { "Content-Type": type, "Cache-Control": path.extname(target) === ".woff2" ? "public, max-age=604800" : "no-cache", ...headers });
      res.end(buf);
    });
  }

  // ── Accounts API ────────────────────────────────────────────────────────
  async function accountApi(req, res, p, me, token) {
    if (p === "/api/server/session") {
      if (req.method === "GET") return me ? json(res, 200, me) : fail(res, 401, "Sign in first.");
      if (req.method === "DELETE") {
        if (me) record(me.workspace, me.email, "sign-out");
        accounts.signOut(token);
        return json(res, 200, { signedOut: true }, { "Set-Cookie": cookie("", 0) });
      }
      if (req.method === "POST") {
        const { email, password } = await readJson(req);
        const who = String(email || "").trim().toLowerCase().slice(0, 254);
        if (tooMany(`ip ${clientOf(req)}`, 30) || tooMany(`user ${who}`, 10)) return fail(res, 429, "Too many attempts. Wait 15 minutes, then try again.");
        const known = accounts.get(who);
        const session = await accounts.signIn(who, String(password || "").slice(0, 500));
        if (!session) {
          if (known) record(known.workspace, who, "sign-in-failed", clientOf(req));
          return fail(res, 401, "That email and password do not match.");
        }
        attempts.delete(`user ${who}`);
        record(session.user.workspace, who, "sign-in", clientOf(req));
        return json(res, 200, session.user, { "Set-Cookie": cookie(session.token, 7 * 24 * 3600) });
      }
      return fail(res, 405, "Method not allowed");
    }
    if (!me) return fail(res, 401, "Sign in first.");
    if (p === "/api/server/password" && req.method === "POST") {
      if (tooMany(`password ${me.email}`, 10)) return fail(res, 429, "Too many attempts. Wait 15 minutes, then try again.");
      const { current, next } = await readJson(req);
      await accounts.changePassword(me.email, String(current || ""), String(next || ""), token);
      record(me.workspace, me.email, "password-changed");
      return json(res, 200, { changed: true });
    }
    if (me.mustChange) return fail(res, 403, "Choose your own password first.");
    if (me.role !== "admin") return fail(res, 403, "Only an administrator can do that.");
    if (p === "/api/server/users" && req.method === "GET") return json(res, 200, { users: accounts.list(me.workspace) });
    if (p === "/api/server/users" && req.method === "POST") {
      const { email, role } = await readJson(req);
      const made = await accounts.add({ email, role, workspace: me.workspace });
      record(me.workspace, me.email, "user-added", `${made.email} (${role})`);
      return json(res, 200, made);
    }
    const m = /^\/api\/server\/users\/([^/]+)$/.exec(p);
    if (m) {
      const email = decodeURIComponent(m[1]).toLowerCase();
      const target = accounts.get(email);
      // Someone in another workspace is the same as nobody.
      if (!target || target.workspace !== me.workspace) return fail(res, 404, "No such person.");
      if (email === me.email) return fail(res, 400, "Ask another administrator to change your own account.");
      if (req.method === "DELETE") { accounts.remove(email); record(me.workspace, me.email, "user-removed", email); return json(res, 200, { removed: true }); }
      if (req.method === "PATCH") {
        const body = await readJson(req);
        if (body.resetPassword) { const r = await accounts.resetPassword(email); record(me.workspace, me.email, "user-changed", `${email}: new password`); return json(res, 200, r); }
        accounts.setRole(email, body.role);
        record(me.workspace, me.email, "user-changed", `${email}: ${body.role}`);
        return json(res, 200, accounts.get(email));
      }
    }
    if (p === "/api/server/activity" && req.method === "GET") return json(res, 200, { events: readActivity(me.workspace).slice(0, 500) });
    if (p === "/api/server/activity.csv" && req.method === "GET") {
      // A cell starting with = + - @ runs as a formula in a spreadsheet.
      const cell = (v) => { const s = String(v ?? ""); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
      const rows = [["when", "who", "what", "detail"], ...readActivity(me.workspace).map((e) => [e.at, e.email, e.event, e.detail])];
      res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="qualitylens-activity.csv"', "Cache-Control": "no-store" });
      return res.end(rows.map((r) => r.map(cell).join(",")).join("\r\n"));
    }
    return fail(res, 404, "Not found");
  }

  // ── Everything else goes to the workspace's scanner ─────────────────────
  async function forward(req, res, url, me) {
    const p = url.pathname;
    let body = null;
    if (!["GET", "HEAD"].includes(req.method)) body = await readBody(req, 10 * 1024 * 1024);
    if (req.method === "POST" && p === "/api/run") {
      const busy = await engines.scanning();
      if (!busy.includes(me.workspace) && busy.length >= maxScans) return fail(res, 503, "The server is busy with other scans. Try again in a few minutes.");
    }
    let engine;
    try { engine = await engines.get(me.workspace); } catch (e) { log(`workspace ${me.workspace}: ${e.message}`); return fail(res, 503, "The scanner could not start. Try again, and tell your administrator if it keeps happening."); }
    const headers = { host: `127.0.0.1:${engine.port}`, "x-ql-gateway-key": engine.key };
    for (const h of ["accept", "content-type", "range", "if-none-match", "last-event-id"]) if (req.headers[h]) headers[h] = req.headers[h];
    if (body) headers["content-length"] = body.length;
    await new Promise((done) => {
      const up = http.request({ host: "127.0.0.1", port: engine.port, method: req.method, path: url.pathname + url.search, headers }, (r) => {
        const out = { ...r.headers };
        for (const h of ["connection", "keep-alive", "transfer-encoding", "set-cookie", "content-security-policy", "x-frame-options"]) delete out[h];
        if (p.startsWith("/backstop_data/")) res.setHeader("Content-Security-Policy", REPORT_CSP);
        if (/event-stream/.test(out["content-type"] || "")) { out["x-accel-buffering"] = "no"; req.socket.setTimeout(0); }
        res.writeHead(r.statusCode, out);
        const event = r.statusCode < 300 && me.role ? eventFor(req.method, p, body && body.toString("utf8")) : null;
        if (event) record(me.workspace, me.email, event[0], event[1]);
        r.pipe(res);
        r.on("end", done);
        r.on("error", () => { res.destroy(); done(); });
      });
      up.on("error", () => { if (!res.headersSent) fail(res, 502, "The scanner did not answer. Try again."); else res.destroy(); done(); });
      res.on("close", () => { up.destroy(); done(); });
      up.end(body || undefined);
    });
  }

  async function handle(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    res.setHeader("Content-Security-Policy", APP_CSP);
    if (secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    let url;
    try { url = new URL(req.url, publicUrl); } catch (_) { return fail(res, 400, "Bad request"); }
    let p;
    try { p = decodeURIComponent(url.pathname); } catch (_) { return fail(res, 400, "Bad request"); }
    // The scanner decodes the path again: a hidden ".." must not reach it.
    if (/(^|[\\/])\.\.([\\/]|$)|[\0\\]|%(2e|2f|5c|00)/i.test(p)) return fail(res, 400, "Bad request");
    if (p === "/health" && req.method === "GET") return json(res, 200, { status: "ok", version: VERSION, mode: "server" });

    if (req.headers.host !== publicUrl.host) return fail(res, 421, "This server answers only at its own address.");
    const changes = !["GET", "HEAD"].includes(req.method);
    // A page elsewhere must not act as someone signed in here. Browsers send
    // Origin with every request that changes something.
    if (changes && (req.headers.origin ? req.headers.origin !== publicUrl.origin : !["same-origin", undefined].includes(req.headers["sec-fetch-site"]))) return fail(res, 403, "That request came from another website.");

    // Public: the sign-in page and the app's own files (no data in them).
    if (req.method === "GET" && p.startsWith("/app/")) {
      const target = path.normalize(path.join(APP, p.slice(5)));
      return target.startsWith(APP + path.sep) ? file(res, target) : fail(res, 404, "Not found");
    }
    if (req.method === "GET" && ["/signin.css", "/signin.js"].includes(p)) return file(res, path.join(__dirname, "public", p.slice(1)));

    const token = tokenOf(req);
    const me = accounts.session(token);
    if (req.method === "GET" && p === "/signin") {
      if (me && !me.mustChange) { res.writeHead(302, { Location: "/" }); return res.end(); }
      return file(res, path.join(__dirname, "public", "signin.html"), { "Cache-Control": "no-store" });
    }
    if (req.method === "GET" && p === "/") {
      if (!me || me.mustChange) { res.writeHead(302, { Location: "/signin", "Cache-Control": "no-store" }); return res.end(); }
      return file(res, path.join(APP, "index.html"), { "Cache-Control": "no-store" });
    }
    if (p.startsWith("/api/server/")) return accountApi(req, res, p, me, token);
    if (!me) return fail(res, 401, "Sign in first.");
    if (me.mustChange) return fail(res, 403, "Choose your own password first.");
    if (NOT_HERE.some((re) => re.test(p))) return fail(res, 404, "Not available on a server.");
    if (p === "/api/storage") return json(res, 200, { results: null, sites: null, setups: null, folder: null, exists: false });
    if (changes && me.role === "viewer") return fail(res, 403, "Your account can look at results but not change anything.");
    // Results only: not the scanner's logs, session files or settings.
    if (p.startsWith("/backstop_data/") && !p.startsWith("/backstop_data/projects/")) return fail(res, 404, "Not found");
    if (!p.startsWith("/api/") && !p.startsWith("/backstop_data/")) return fail(res, 404, "Not found");
    return forward(req, res, url, me);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) { res.destroy(); return; }
      // Messages thrown on purpose are for the person; anything else is not.
      const known = e.status || (e.constructor === Error && !e.code);
      if (!known) log(`${req.method} ${req.url}: ${e.stack || e.message}`);
      fail(res, e.status || (known ? 400 : 500), known ? e.message : "Something went wrong on the server.");
    });
  });
  server.requestTimeout = 120000;
  server.headersTimeout = 15000;

  async function start() {
    if (accounts.isEmpty()) {
      if (env.QL_ADMIN_EMAIL) {
        const made = await accounts.add({ email: env.QL_ADMIN_EMAIL, role: "admin", workspace: "main", workspaceName: env.QL_WORKSPACE_NAME || "Main", password: env.QL_ADMIN_PASSWORD || "" });
        log(env.QL_ADMIN_PASSWORD ? `administrator ${made.email} created` : `administrator ${made.email} created. One-time password: ${made.password}`);
      } else log("no accounts yet. Create one: node cli.js serve add-user you@example.com --role admin");
    }
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(Number(env.QL_SERVER_PORT ?? 8080), env.QL_SERVER_HOST || "127.0.0.1", resolve); });
    engines.startScheduled(accounts.workspaces());
    log(`QualityLens ${VERSION} for ${publicUrl.origin}, listening on ${server.address().port}`);
    return server.address().port;
  }
  async function close() {
    clearInterval(tidy);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await engines.close();
  }
  return { server, start, close, accounts, engines };
}

module.exports = { createGateway, eventFor };
