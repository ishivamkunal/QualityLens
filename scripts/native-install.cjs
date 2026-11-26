#!/usr/bin/env node
'use strict';

/**
 * native-install.cjs — put the qlens native engine where QualityLens finds it.
 *
 *   npm run native:install            build if needed, copy to bin/, record checksum
 *   npm run native:install -- --check verify bin/ against its recorded checksum
 *   npm run native:install -- --from <path>   install a downloaded release binary
 *
 * The native engine is optional: without it every engine falls back to its
 * JavaScript implementation, slower but identical in results.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const EXE = process.platform === 'win32' ? 'qlens.exe' : 'qlens';
const BUILT = path.join(ROOT, 'native', 'target', 'release', EXE);
const BIN_DIR = path.join(ROOT, 'bin');
const INSTALLED = path.join(BIN_DIR, EXE);
const SUM = path.join(BIN_DIR, `${EXE}.sha256`);

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const fail = (msg) => { console.error(`native-install: ${msg}`); process.exit(1); };

function version(bin) {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function check() {
  if (!fs.existsSync(INSTALLED)) fail(`${path.relative(ROOT, INSTALLED)} is not installed`);
  if (!fs.existsSync(SUM)) fail('no recorded checksum; reinstall with npm run native:install');
  const expected = fs.readFileSync(SUM, 'utf8').split(/\s+/)[0];
  const actual = sha256(INSTALLED);
  if (expected !== actual) fail(`checksum mismatch: expected ${expected}, found ${actual}`);
  console.log(`ok  ${version(INSTALLED) || EXE}  sha256 ${actual}`);
}

function install(source) {
  const v = version(source);
  if (!v || !/^qlens /.test(v)) fail(`${source} is not a working qlens binary`);
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const tmp = `${INSTALLED}.tmp`;
  fs.copyFileSync(source, tmp);
  if (process.platform !== 'win32') fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, INSTALLED);
  const hash = sha256(INSTALLED);
  fs.writeFileSync(SUM, `${hash}  ${EXE}\n`);
  console.log(`installed ${v} → ${path.relative(ROOT, INSTALLED)}\nsha256 ${hash}`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--check')) return check();
  const fromIdx = args.indexOf('--from');
  if (fromIdx >= 0) {
    const from = args[fromIdx + 1];
    if (!from || !fs.existsSync(from)) fail('--from needs the path of a qlens binary');
    const sumIdx = args.indexOf('--sha256');
    if (sumIdx >= 0 && sha256(from) !== String(args[sumIdx + 1]).toLowerCase()) fail('the binary does not match the given --sha256');
    return install(path.resolve(from));
  }

  const sources = ['native/src', 'native/Cargo.toml', 'native/Cargo.lock'].map((p) => path.join(ROOT, p));
  const newest = (p) => {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.mtimeMs;
    return Math.max(0, ...fs.readdirSync(p).map((n) => newest(path.join(p, n))));
  };
  const stale = !fs.existsSync(BUILT) || Math.max(...sources.map(newest)) > fs.statSync(BUILT).mtimeMs;
  if (stale || args.includes('--build')) {
    const cargo = spawnSync('cargo', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
    if (cargo.status !== 0) {
      console.log('Rust is not installed, so the native engine was not built. QualityLens works without it (the JavaScript engines are used).\nInstall Rust from https://rustup.rs and run npm run native:install again for the faster engine.');
      return;
    }
    console.log('building the native engine (cargo build --release)…');
    const r = spawnSync('cargo', ['build', '--release', '--manifest-path', path.join(ROOT, 'native', 'Cargo.toml')], { stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) fail('cargo build failed');
  }
  install(BUILT);
}

main();
