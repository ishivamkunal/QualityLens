"use strict";

/**
 * engines.js — one scanner process per workspace.
 *
 * Each workspace gets its own QualityLens engine with its own data folders,
 * listening on a loopback port only the gateway knows how to talk to: every
 * request must carry a random key made for that process. Without the key even
 * a page being scanned, or another workspace, gets nothing from the port.
 *
 * Engines start when someone opens the workspace, stay while a scan runs or
 * monitors are scheduled, and stop after a quiet spell.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
// Only these reach an engine. The gateway's own settings (first administrator,
// data location, anything secret an operator adds) stay out of the scanner.
const PASS = ["PATH", "Path", "HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP", "SystemRoot", "SYSTEMROOT", "windir", "LANG", "LC_ALL", "TZ", "LOCALAPPDATA", "APPDATA",
  "PLAYWRIGHT_BROWSERS_PATH", "QL_NATIVE", "QL_NATIVE_BIN", "QL_BROWSER_SANDBOX", "QA_KEEP_RUNS", "QL_MAX_PAGES", "FONTCONFIG_PATH"];

function createEngines({ dataDir, egressProxy = "", idleMs = 15 * 60 * 1000, startMs = 45000, log = () => {} }) {
  const running = new Map(); // workspace -> engine

  function folders(workspace) {
    const base = path.join(dataDir, "workspaces", workspace);
    return { base, results: path.join(base, "results"), setups: path.join(base, "setups"), tools: path.join(base, "tools") };
  }

  function launch(workspace) {
    const dirs = folders(workspace);
    for (const d of [dirs.results, dirs.setups, dirs.tools]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const key = crypto.randomBytes(32).toString("base64url");
    const env = {};
    for (const name of PASS) if (process.env[name] !== undefined) env[name] = process.env[name];
    Object.assign(env, {
      STUDIO_PORT: "0", VQA_SKIP_OPEN: "1", FORCE_COLOR: "0",
      QL_SERVER: "1", QL_GATEWAY_KEY: key,
      QL_BACKSTOP_DATA_DIR: dirs.results, QL_SAVED_CONFIGS_DIR: dirs.setups, QUALITYLENS_DATA_DIR: dirs.tools,
    });
    if (egressProxy) {
      // Browsers get the proxy as a launch option (utils/browser-profile.js);
      // Node's fetch and the native engine read these. There is no exception
      // for loopback: only Lighthouse gets one (studio/server.js), to talk to
      // its own browser.
      Object.assign(env, {
        QL_EGRESS_PROXY: egressProxy, NODE_USE_ENV_PROXY: "1",
        HTTP_PROXY: egressProxy, HTTPS_PROXY: egressProxy, http_proxy: egressProxy, https_proxy: egressProxy,
      });
    }
    const child = spawn(process.execPath, [path.join(ROOT, "cli.js"), "studio"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const engine = { workspace, key, child, port: null, used: Date.now(), ready: null };
    let tail = "";
    const keep = (chunk) => { tail = (tail + chunk).slice(-4000); };
    child.stderr.on("data", keep);
    engine.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error("The scanner did not start in time.")); }, startMs);
      child.stdout.on("data", (chunk) => {
        keep(chunk);
        if (engine.port) return;
        const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(tail);
        if (m) { engine.port = Number(m[1]); clearTimeout(timer); log(`workspace ${workspace}: scanner started`); resolve(engine); }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        if (running.get(workspace) === engine) running.delete(workspace);
        if (!engine.stopping) log(`workspace ${workspace}: scanner stopped (${code}) ${tail.trim().split("\n").slice(-3).join(" | ")}`);
        reject(new Error("The scanner stopped while starting."));
      });
      child.once("error", (e) => { clearTimeout(timer); reject(e); });
    });
    engine.ready.catch(() => {});
    running.set(workspace, engine);
    return engine;
  }

  /** The workspace's engine, started if needed. */
  async function get(workspace) {
    const engine = running.get(workspace) || launch(workspace);
    engine.used = Date.now();
    await engine.ready;
    return engine;
  }

  async function ask(engine, route) {
    const res = await fetch(`http://127.0.0.1:${engine.port}${route}`, { headers: { "x-ql-gateway-key": engine.key }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  /** Workspaces with a scan in progress right now. */
  async function scanning() {
    const busy = await Promise.all([...running.values()].filter((e) => e.port).map((e) => ask(e, "/api/status").then((s) => (s.state === "running" ? e.workspace : null), () => null)));
    return busy.filter(Boolean);
  }

  function hasMonitors(workspace) {
    try { return JSON.parse(fs.readFileSync(path.join(folders(workspace).results, "monitors.json"), "utf8")).some((m) => m.enabled !== false); } catch (_) { return false; }
  }

  function stop(engine) {
    engine.stopping = true;
    if (running.get(engine.workspace) === engine) running.delete(engine.workspace);
    engine.child.kill();
  }

  async function sweep(now = Date.now()) {
    const busy = new Set(await scanning());
    for (const e of [...running.values()]) {
      if (now - e.used > idleMs && !busy.has(e.workspace) && !hasMonitors(e.workspace)) { log(`workspace ${e.workspace}: scanner idle, stopping`); stop(e); }
    }
  }
  const timer = setInterval(() => sweep().catch(() => {}), 60000);
  timer.unref();

  return {
    get, scanning, hasMonitors, sweep, folders,
    /** Scheduled scans must run whether or not anybody signs in. */
    startScheduled: (workspaces) => workspaces.filter(hasMonitors).forEach((w) => get(w).catch((e) => log(`workspace ${w}: ${e.message}`))),
    count: () => running.size,
    async close() {
      clearInterval(timer);
      const all = [...running.values()];
      await Promise.all(all.map((e) => new Promise((r) => { if (e.child.exitCode !== null) r(); else { e.child.once("exit", r); stop(e); } })));
    },
  };
}

module.exports = { createEngines };
