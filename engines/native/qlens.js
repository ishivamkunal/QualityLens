'use strict';

/**
 * engines/native/qlens.js — bridge to the Rust engine (native/).
 *
 * The native engine is optional. QL_NATIVE controls it:
 *   auto (default)  use it when the binary is present, else the JavaScript engine
 *   off             always use the JavaScript engine
 *   on              require it; fail clearly if it is missing
 *
 * Everything is spawned with an argument list (no shell) and results are read
 * from the JSON file qlens writes, never parsed from mixed console output.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
const EXE = process.platform === 'win32' ? 'qlens.exe' : 'qlens';

function nativeBinary() {
  const mode = (process.env.QL_NATIVE || 'auto').toLowerCase();
  if (mode === 'off') return null;
  const candidates = [
    process.env.QL_NATIVE_BIN,
    path.join(ROOT, 'native', 'target', 'release', EXE),
    path.join(ROOT, 'bin', EXE),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p)) || null;
  if (!found && mode === 'on') throw new Error('QL_NATIVE=on but the qlens binary was not found. Build it with `cargo build --release` in native/.');
  return found;
}

/**
 * Run qlens and resolve with its JSON result.
 * @param {string[]} args  subcommand and arguments (without --out / --events)
 * @param {{onEvent?:Function, signal?:AbortSignal, env?:object, timeoutMs?:number}} options
 */
function runNative(args, options = {}) {
  const bin = nativeBinary();
  if (!bin) return Promise.reject(new Error('The native engine is not available.'));
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qlens-')), 'result.json');
  return new Promise((resolve, reject) => {
    // Closing stdin asks qlens to stop and write its partial result; a hard
    // kill follows only if it does not exit within the grace period.
    // The same browser identity as the capture engines (QL_SITE_HEADERS, when
    // the run has site headers, is inherited from this process's env).
    const { USER_AGENT, CLIENT_HINTS } = require('../../utils/browser-profile');
    const identity = { QL_USER_AGENT: USER_AGENT, QL_SEC_CH_UA: CLIENT_HINTS['sec-ch-ua'], QL_SEC_CH_UA_PLATFORM: CLIENT_HINTS['sec-ch-ua-platform'] };
    const child = spawn(bin, ['--events', '--stdin-cancel', ...args, '--out', out], {
      env: { ...process.env, ...identity, ...(options.env || {}) },
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    const stop = () => {
      try { child.stdin.end(); } catch (_) { /* already closed */ }
      setTimeout(() => { if (child.exitCode === null) child.kill(); }, options.graceMs || 5000).unref();
    };
    let buffer = '';
    let lastError = '';
    child.stderr.on('data', (chunk) => {
      buffer += chunk.toString();
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.event === 'error') lastError = ev.message;
          if (options.onEvent) options.onEvent(ev);
        } catch (_) {
          lastError = line;
        }
      }
    });
    const timer = options.timeoutMs ? setTimeout(stop, options.timeoutMs) : null;
    if (options.signal) options.signal.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      // Exit 1 means "problems found" — the result file is still valid.
      try {
        const result = JSON.parse(fs.readFileSync(out, 'utf8'));
        fs.rmSync(path.dirname(out), { recursive: true, force: true });
        resolve({ code, result });
      } catch (_) {
        fs.rmSync(path.dirname(out), { recursive: true, force: true });
        reject(new Error(lastError || `qlens exited with code ${code} and wrote no result`));
      }
    });
  });
}

module.exports = { nativeBinary, runNative };
