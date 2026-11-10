"use strict";
// Bounded live diagnostic; never writes to saved setups or existing baselines.
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { generateRuntimeConfigs, CHROME_CANDIDATES, firstExistingPath } = require("../studio/config-generator");
const root = path.resolve(__dirname, "..");
const out = path.join(root, "test-results/journavx-access", String(Date.now()));
fs.mkdirSync(out, { recursive: true });
const evidence = { checkedAt: new Date().toISOString(), browser: [], http: [], native: null };
const urls = ["https://www.journavx.com/", "https://www.journavx.com/support", "https://www.journavx.com/how-journavx-works"];
const nativeOnly = process.argv.includes('--native-only');
evidence.nativeOnly = nativeOnly;
const write = () => fs.writeFileSync(path.join(out, "evidence.json"), JSON.stringify(evidence, null, 2));
async function main() {
  const browser = await chromium.launch({ executablePath: firstExistingPath(CHROME_CANDIDATES) || undefined });
  evidence.browserVersion = browser.version();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    for (const [i, url] of (nativeOnly ? [] : urls).entries()) {
      const page = await context.newPage();
      const blocked = [];
      page.on("response", r => { if ([401, 403, 429].includes(r.status())) blocked.push({ url: r.url(), status: r.status(), type: r.request().resourceType() }); });
      const result = { url, blocked };
      try {
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
        await page.waitForTimeout(2500);
        result.status = response?.status();
        result.title = await page.title();
        result.finalURL = page.url();
        const text = await page.locator("body").innerText();
        result.accessDenied = /access denied|errors\.edgesuite\.net|you don.t have permission to access/i.test(text);
        result.hasJournavxContent = /JOURNAVX/i.test(text) && text.length > 1000;
        await page.screenshot({ path: path.join(out, "browser-" + i + ".png") });
      } catch (error) { result.error = error.message; }
      evidence.browser.push(result);
      write();
      await page.close();
    }
  } finally { await browser.close(); }
  // Inspect normal HTTP separately; no impersonation/retry tricks added here.
  for (const url of (nativeOnly ? [] : [urls[0], "https://www.goodrx.com/journavx"])) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
      const text = await response.text();
      evidence.http.push({ url, status: response.status, finalURL: response.url, server: response.headers.get("server"), accessDenied: /access denied|errors\.edgesuite\.net/i.test(text), hasJournavxContent: /JOURNAVX/i.test(text), title: text.match(/<title[^>]*>([^<]*)/i)?.[1] });
    } catch (error) { evidence.http.push({ url, error: error.message }); }
    write();
  }
  const sandbox = path.join(out, "capture");
  fs.mkdirSync(sandbox);
  fs.copyFileSync(path.join(root, "package.json"), path.join(sandbox, "package.json"));
  for (const dir of ["engines", "src", "utils"]) fs.cpSync(path.join(root, dir), path.join(sandbox, dir), { recursive: true });
  fs.symlinkSync(path.join(root, "node_modules"), path.join(sandbox, "node_modules"), "junction");
  const generated = generateRuntimeConfigs({ siteName: "Journavx access probe", urlsRaw: urls.slice(0, 2).join("\n"), checkVisual: true, checkLinks: false, checkImages: false, checkConsole: true, checkLayout: false, runAudit: false, delay: 2000, viewports: [{ label: "desktop", width: 1440, height: 1000 }] }, sandbox);
  const cfg = JSON.parse(fs.readFileSync(generated.backstopConfigPath));
  cfg.viewports = [{ label: "desktop", width: 1440, height: 1000 }, { label: "phone", width: 390, height: 844 }];
  cfg.asyncCaptureLimit = 1;
  cfg.openReport = false;
  fs.writeFileSync(generated.backstopConfigPath, JSON.stringify(cfg, null, 2));
  const command = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, "forks/backstopjs/cli/index.js"), "reference", "--config=" + generated.backstopConfigPath], { cwd: sandbox, windowsHide: true, env: { ...process.env, NODE_OPTIONS: "", VQA_SKIP_OPEN: "1" } });
    let log = "";
    child.stdout.on("data", x => { log += x; });
    child.stderr.on("data", x => { log += x; });
    child.on("error", reject);
    child.on("exit", code => { fs.writeFileSync(path.join(out, "capture.log"), log); resolve({ exitCode: code, accessDeniedLogged: /access denied|HTTP 403|edgesuite/i.test(log) }); });
  });
  const referenceDir = path.resolve(sandbox, cfg.paths.bitmaps_reference);
  evidence.native = { ...command, screenshots: fs.existsSync(referenceDir) ? fs.readdirSync(referenceDir).filter(f => f.endsWith(".png")) : [] };
  write();
  console.log(JSON.stringify({ out, ...evidence }, null, 2));
}
main().catch(error => { evidence.error = error.stack; write(); console.error(error); process.exitCode = 1; });
