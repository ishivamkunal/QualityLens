#!/usr/bin/env node
'use strict';

/**
 * desktop-stage.cjs — assemble what the Windows installer ships.
 *
 *   desktop/stage/app/      the QualityLens project, runtime files only
 *   desktop/stage/runtime/  node.exe (the Node.js running this script)
 *
 * Saved setups, run results, tests, benchmarks, docs and development
 * dependencies are left out. The vendored BackstopJS fork is copied into
 * node_modules/backstopjs (the development checkout links it instead).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const STAGE = path.join(ROOT, 'desktop', 'stage');
const APP = path.join(STAGE, 'app');
const RUNTIME = path.join(STAGE, 'runtime');
const EXE = process.platform === 'win32' ? 'qlens.exe' : 'qlens';

const FILES = [
  'package.json', 'package-lock.json', 'cli.js',
  'LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.env.example',
  'SECURITY.md', 'PRIVACY.md',
  // TERMS.md is deliberately not shipped: it is still marked "draft for legal
  // review", and the MIT licence in LICENSE is the operative grant until the
  // commercial terms are reviewed and signed off.
];
const DIRS = ['studio', 'engines', 'src', 'utils', 'platform'];
// Parts of the fork that are not needed to run it.
const SKIP_FORK = new Set(['test', 'test-results', 'docker', 'examples', 'old_splash_page_v2.0', '.git', '.github']);

let files = 0;
let bytes = 0;
function copy(from, to, filter = () => true) {
  fs.cpSync(from, to, {
    recursive: true,
    dereference: true,
    filter: (src) => {
      if (!filter(src)) return false;
      const st = fs.statSync(src);
      if (st.isFile()) { files += 1; bytes += st.size; }
      return true;
    },
  });
}

/** The exact headless-shell revision Playwright expects at runtime. */
function headlessShellRevision() {
  const pkg = resolvePackage('playwright-core', ROOT);
  if (!pkg) return null;
  try {
    const browsers = JSON.parse(fs.readFileSync(path.join(pkg, 'browsers.json'), 'utf8'));
    const entry = browsers.browsers.find((b) => b.name === 'chromium-headless-shell');
    return entry ? entry.revision : null;
  } catch (_) { return null; }
}

/** Directory of package `name` as required from `fromDir` (Node resolution). */
function resolvePackage(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return fs.realpathSync(candidate);
    if (path.dirname(dir) === dir) return null;
  }
}

/** Every package reachable through dependencies (never devDependencies). */
function productionClosure() {
  const seen = new Set();
  const queue = [ROOT];
  while (queue.length) {
    const dir = queue.shift();
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const peers = Object.keys(pkg.peerDependencies || {}).filter((n) => !(pkg.peerDependenciesMeta && pkg.peerDependenciesMeta[n] && pkg.peerDependenciesMeta[n].optional));
    const names = [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.optionalDependencies || {}), ...peers];
    for (const name of names) {
      const found = resolvePackage(name, dir);
      if (!found) {
        if (!(pkg.optionalDependencies && name in pkg.optionalDependencies)) console.warn(`missing ${name} (needed by ${pkg.name})`);
        continue;
      }
      if (seen.has(found)) continue;
      seen.add(found);
      queue.push(found);
    }
  }
  // The fork itself is copied separately, without its node_modules.
  seen.delete(fs.realpathSync(path.join(ROOT, 'forks', 'backstopjs')));
  return seen;
}

function main() {
  if (process.platform !== 'win32') console.warn('Staging on a non-Windows host: the installer target is Windows.');
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(APP, { recursive: true });
  fs.mkdirSync(RUNTIME, { recursive: true });

  for (const f of FILES) if (fs.existsSync(path.join(ROOT, f))) copy(path.join(ROOT, f), path.join(APP, f));
  for (const d of DIRS) {
    copy(path.join(ROOT, d), path.join(APP, d), (src) => {
      const rel = path.relative(path.join(ROOT, d), src).split(path.sep);
      if (/\.test\.(c?js)$/.test(src)) return false;
      // Ship the saved-setups folder empty: setups belong to the user.
      if (d === 'studio' && rel[0] === 'saved-configs' && rel.length > 1) return false;
      return true;
    });
  }
  fs.mkdirSync(path.join(APP, 'studio', 'saved-configs'), { recursive: true });

  // Native engine, installed with its checksum.
  if (!fs.existsSync(path.join(ROOT, 'bin', EXE))) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'native-install.cjs')], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('native-install failed');
  }
  if (fs.existsSync(path.join(ROOT, 'bin', EXE))) copy(path.join(ROOT, 'bin'), path.join(APP, 'bin'));
  else console.warn('No native engine: the installed app will use the JavaScript engines.');

  // Runtime dependencies only: the production closure, placed where Node's
  // resolution finds them (a package nested in the fork stays nested).
  const fork = path.join(ROOT, 'forks', 'backstopjs');
  const forkTarget = path.join(APP, 'node_modules', 'backstopjs');
  const packages = productionClosure();
  for (const dir of packages) {
    const target = dir.startsWith(fork + path.sep)
      ? path.join(forkTarget, path.relative(fork, dir))
      : path.join(APP, path.relative(ROOT, dir));
    copy(dir, target, (src) => src === dir || !path.relative(dir, src).split(path.sep).includes('node_modules'));
  }
  copy(fork, forkTarget, (src) => {
    const top = path.relative(fork, src).split(path.sep)[0];
    return !SKIP_FORK.has(top) && top !== 'node_modules';
  });
  console.log(`${packages.size} production packages`);

  // Bundle the one browser binary every engine uses. Only the pinned
  // headless shell is copied (about 270 MB, not the full 700 MB browser).
  const revision = headlessShellRevision();
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH
    || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  const shell = revision && path.join(cache, `chromium_headless_shell-${revision}`);
  if (shell && fs.existsSync(shell)) {
    copy(shell, path.join(STAGE, 'browsers', path.basename(shell)));
    console.log(`bundled ${path.basename(shell)} (offline first run)`);
  } else {
    // An installer that downloads a browser on first start is not the offline
    // build INSTALL-AND-TEST promises, and it fails on a machine with no
    // network. Refuse to stage it: install the pinned shell first.
    throw new Error(
      `No bundled Chromium shell found (expected ${shell || `chromium_headless_shell-<revision>`}).\n` +
      'Run: npx playwright install chromium --only-shell',
    );
  }

  // Node.js itself.
  copy(process.execPath, path.join(RUNTIME, path.basename(process.execPath)));

  console.log(`staged ${files.toLocaleString()} files, ${(bytes / 1048576).toFixed(0)} MB → ${path.relative(ROOT, STAGE)}`);
  console.log(`node ${process.version} bundled as runtime/${path.basename(process.execPath)}`);
}

main();
