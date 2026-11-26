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
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const STAGE = path.join(ROOT, 'desktop', 'stage');
const APP = path.join(STAGE, 'app');
const RUNTIME = path.join(STAGE, 'runtime');
const EXE = process.platform === 'win32' ? 'qlens.exe' : 'qlens';

const FILES = ['package.json', 'package-lock.json', 'cli.js', 'stealth-patch.js', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md', '.env.example'];
const DIRS = ['studio', 'engines', 'src', 'utils', 'platform'];
// Development-only packages and caches.
const SKIP_MODULES = new Set(['@tauri-apps', '.cache', 'backstopjs']);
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

  // Runtime dependencies.
  const modules = path.join(ROOT, 'node_modules');
  for (const name of fs.readdirSync(modules)) {
    if (SKIP_MODULES.has(name)) continue;
    copy(path.join(modules, name), path.join(APP, 'node_modules', name));
  }
  const fork = path.join(ROOT, 'forks', 'backstopjs');
  copy(fork, path.join(APP, 'node_modules', 'backstopjs'), (src) => !SKIP_FORK.has(path.relative(fork, src).split(path.sep)[0]));

  // Node.js itself.
  copy(process.execPath, path.join(RUNTIME, path.basename(process.execPath)));

  console.log(`staged ${files.toLocaleString()} files, ${(bytes / 1048576).toFixed(0)} MB → ${path.relative(ROOT, STAGE)}`);
  console.log(`node ${process.version} bundled as runtime/${path.basename(process.execPath)}`);
}

main();
