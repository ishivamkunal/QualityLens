'use strict';

/**
 * browser-cleanup.js - Sweep orphaned headless Chrome instances & stale
 * Puppeteer temp profiles before each run. Safe: only kills puppeteer-profile
 * Chrome, never the user's interactive browser.
 */

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function cleanupBrowserArtifacts() {
  // Kill any Chrome process launched from Puppeteer's temporary profile dirs.
  if (process.platform === 'win32') {
    await killPuppeteerChromeWindows();
  } else {
    await killPuppeteerChromeUnix();
  }

  // Delete stale Puppeteer temp profiles (CrashpadMetrics + DevToolsActivePort).
  const tmpRoot = os.tmpdir();
  await cleanStalePuppeteerDirs(tmpRoot);

  // Small cooldown to let handles release.
  await sleep(300);
}

function killPuppeteerChromeWindows() {
  return new Promise((resolve) => {
    // tasklist /fi "IMAGENAME eq chrome.exe" /fo csv
    execFile('tasklist', ['/fi', 'IMAGENAME eq chrome.exe', '/fo', 'csv'], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve();
      const lines = (stdout || '').split('\n').slice(1);
      const pids = [];
      for (const line of lines) {
        const m = line.match(/chrome\.exe","(\d+)/);
        if (!m) continue;
        pids.push(m[1]);
      }
      if (!pids.length) return resolve();

      // For each chrome.exe, check if its command line mentions a puppeteer profile.
      const killPids = [];
      let pending = pids.length;
      if (!pending) return resolve();

      pids.forEach((pid) => {
        execFile('wmic', ['process', 'where', `ProcessId=${pid}`, 'get', 'CommandLine', '/format:csv'], { timeout: 3000 }, (e, out) => {
          if (!e && out && /puppeteer(?:_dev)?[\\/]chrome-profile/i.test(out)) {
            killPids.push(pid);
          }
          pending -= 1;
          if (pending === 0) {
            killPids.forEach((p) => {
              execFile('taskkill', ['/PID', p, '/F'], () => {});
            });
            resolve();
          }
        });
      });
      if (!pending) resolve();
    });
  });
}

function killPuppeteerChromeUnix() {
  return new Promise((resolve) => {
    execFile('pkill', ['-f', 'puppeteer.*chrome'], { timeout: 3000 }, () => resolve());
  });
}

function cleanStalePuppeteerDirs(tmpRoot) {
  if (!fs.existsSync(tmpRoot)) return;
  let entries = [];
  try { entries = fs.readdirSync(tmpRoot); } catch (_) { return; }
  const now = Date.now();
  // Puppeteer profiles: 10 minutes. Playwright and QualityLens temp profiles
  // (left behind when a run is stopped hard): 1 hour, so a long live run is
  // never touched.
  const rules = [
    [/^puppeteer(?:_dev)?_chrome_profile/i, 10 * 60 * 1000],
    [/^(playwright_chromiumdev_profile-|qualitylens-audit-|qlens-)/i, 60 * 60 * 1000],
  ];

  for (const name of entries) {
    const rule = rules.find(([re]) => re.test(name));
    if (!rule) continue;
    const staleThreshold = rule[1];
    const full = path.join(tmpRoot, name);
    try {
      const st = fs.statSync(full);
      if (now - st.mtimeMs < staleThreshold) continue; // fresh, leave alone
      // Recursive remove with cleared readonly flags.
      const clearReadOnly = (target) => {
        let s;
        try { s = fs.lstatSync(target); } catch (_) { return; }
        try { fs.chmodSync(target, 0o666); } catch (_) { /* ignore */ }
        if (s.isDirectory()) {
          let kids = [];
          try { kids = fs.readdirSync(target); } catch (_) { kids = []; }
          kids.forEach(k => clearReadOnly(path.join(target, k)));
        }
      };
      clearReadOnly(full);
      fs.rmSync(full, { recursive: true, force: true, maxRetries: 3 });
    } catch (_) { /* skip */ }
  }
}

module.exports = { cleanupBrowserArtifacts };
