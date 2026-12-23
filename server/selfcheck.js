"use strict";

/**
 * selfcheck.js — prove a QualityLens server is set up safely.
 *
 *   docker compose -f deploy/compose.yaml exec app node server/selfcheck.js
 *
 * Checks what the documentation promises, from inside the app container: no
 * way out except the egress filter, the filter refuses private addresses, the
 * browser runs in its sandbox, and results can be saved. Exits 1 if any
 * promise is broken. It contacts example.com, 1.1.1.1 and localtest.me (a
 * public name that points at 127.0.0.1), and sends them nothing about you.
 */

const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const egress = process.env.QL_EGRESS_PROXY ? new URL(process.env.QL_EGRESS_PROXY) : null;

/** 'open' or why not. */
function connect(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const end = (r) => { s.destroy(); resolve(r); };
    s.setTimeout(3000, () => end("timeout"));
    s.once("connect", () => end("open"));
    s.once("error", (e) => end(e.code));
  });
}
/** The egress filter's status code for a target, or why there is none. */
function through(target) {
  return new Promise((resolve) => {
    const s = net.connect(Number(egress.port), egress.hostname, () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    const end = (r) => { s.destroy(); resolve(r); };
    s.setTimeout(8000, () => end("timeout"));
    s.once("data", (d) => end(Number(/^HTTP\/1\.\d (\d+)/.exec(String(d))?.[1]) || "no answer"));
    s.once("error", (e) => end(e.code));
  });
}

const checks = [
  ["The app cannot reach the internet by itself", async () => {
    const r = await connect("1.1.1.1", 443);
    return [r !== "open", r];
  }],
  ["The app cannot reach the cloud metadata address", async () => {
    const r = await connect("169.254.169.254", 80);
    return [r !== "open", r];
  }],
  ["Public websites are reachable through the filter", async () => {
    const r = await through("example.com:443");
    return [r === 200, r];
  }],
  ...["169.254.169.254:80", "127.0.0.1:8080", "[::1]:80", "localtest.me:80", "host.docker.internal:80", "app:8080"].map((t) => [`The filter refuses ${t}`, async () => {
    const r = await through(t);
    // Only an answer from the filter counts: a timeout proves nothing.
    return [typeof r === "number" && r >= 400, r];
  }]),
  ["The filter refuses ports that are not for websites", async () => {
    const r = await through("example.com:22");
    return [r === 403, r];
  }],
  ["Chromium starts inside its sandbox", async () => {
    if (process.env.QL_BROWSER_SANDBOX !== "1") return [false, "QL_BROWSER_SANDBOX is not 1"];
    const { chromium } = require("playwright");
    const browser = await chromium.launch(require("../utils/browser-profile").launchOptions({}));
    try {
      const page = await browser.newPage();
      await page.setContent("<title>ok</title>");
      return [(await page.title()) === "ok", browser.version()];
    } finally { await browser.close(); }
  }],
  ["The native engine works", async () => {
    const r = spawnSync(path.join(__dirname, "..", "bin", process.platform === "win32" ? "qlens.exe" : "qlens"), ["--version"], { encoding: "utf8" });
    return [r.status === 0, (r.stdout || r.stderr || String(r.error || "")).trim()];
  }],
  ["Results can be saved", async () => {
    const file = path.join(process.env.QL_SERVER_DATA || path.join(__dirname, "..", "server-data"), `.selfcheck-${process.pid}`);
    fs.writeFileSync(file, "ok");
    fs.unlinkSync(file);
    return [true, ""];
  }],
  ["The server does not run as root", async () => [!process.getuid || process.getuid() !== 0, process.getuid ? `uid ${process.getuid()}` : ""]],
];

async function main() {
  if (!egress) {
    console.log("QL_EGRESS_PROXY is not set: scans can reach this machine's own network. Use deploy/compose.yaml.");
    return 1;
  }
  const results = await Promise.all(checks.map(async ([name, run]) => {
    let ok = false; let detail;
    try { [ok, detail] = await run(); } catch (e) { detail = String(e.message).split("\n")[0]; }
    return [ok, name, detail];
  }));
  for (const [ok, name, detail] of results) console.log(`${ok ? "ok    " : "FAILED"}  ${name}${detail ? `  (${detail})` : ""}`);
  const failed = results.filter(([ok]) => !ok).length;
  console.log(failed ? `\n${failed} of ${results.length} checks failed.` : `\nAll ${results.length} checks passed.`);
  return failed ? 1 : 0;
}

if (require.main === module) main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
module.exports = { connect };
