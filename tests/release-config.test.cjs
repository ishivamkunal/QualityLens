// Release invariants that a tag push depends on and that are easy to break
// by hand: one version everywhere, signing secrets kept away from install
// scripts, inner binaries signed before they are packed, checksums after.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const cargoVersion = (p) => read(p).match(/^version\s*=\s*"([^"]+)"/m)[1];

test('package.json, both crates and tauri.conf.json carry one version', () => {
  const v = JSON.parse(read('package.json')).version;
  assert.equal(JSON.parse(read('desktop/tauri.conf.json')).version, v);
  assert.equal(cargoVersion('desktop/Cargo.toml'), v);
  assert.equal(cargoVersion('native/Cargo.toml'), v);
  assert.match(read('native/Cargo.lock'), new RegExp(`name = "qlens"\\r?\\nversion = "${v.replace(/\./g, '\\.')}"`));
});

test('the release workflow signs inner binaries before packing and never exposes secrets to the build', () => {
  const yml = read('.github/workflows/release.yml');
  const desktop = yml.slice(yml.indexOf('  desktop:'), yml.indexOf('  publish:'));
  const jobEnv = desktop.slice(desktop.indexOf('    env:'), desktop.indexOf('    steps:'));
  assert.doesNotMatch(jobEnv, /secrets\./, 'job-level env must not carry secrets (npm ci runs install scripts)');

  const order = ['tauri build --no-bundle', 'Sign the app and native engine', 'Record the native engine checksum',
    'tauri bundle', 'Sign the installer', 'Verify every signature'];
  const at = order.map((s) => desktop.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `missing step: ${order[at.indexOf(-1)]}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'steps out of order');
  assert.match(desktop, /qualitylens-desktop\.exe/);
  assert.match(desktop, /stage\\app\\bin\\qlens\.exe/);
  assert.match(desktop, /azure\/login@/);
  assert.match(desktop, /timestamp-rfc3161: http:\/\/timestamp\.acs\.microsoft\.com/);

  // Checksums are computed in the publish job, from the uploaded signed files.
  const publish = yml.slice(yml.indexOf('  publish:'));
  assert.match(publish, /needs: \[native, desktop\]/);
  assert.match(publish, /sha256sum/);
});

test('the PFX helper always timestamps and removes the certificate file', () => {
  const ps = read('scripts/sign-pfx.ps1');
  assert.match(ps, /'\/tr', 'http/);
  assert.match(ps, /'\/td', 'SHA256'/);
  assert.match(ps, /finally \{[\s\S]*Remove-Item \$pfx/);
});

test('the installer packs every folder the desktop app looks for, including the bundled browser', () => {
  const resources = JSON.parse(read('desktop/tauri.conf.json')).bundle.resources;
  const packed = Object.values(resources).map((v) => v.replace(/\/$/, ''));
  for (const dir of ['app', 'runtime', 'browsers']) assert.ok(packed.includes(dir), `bundle.resources lacks ${dir}/`);
  const main = read('desktop/src/main.rs');
  assert.match(main, /resource_dir\(\)[\s\S]{0,80}join\("browsers"\)/);
  assert.match(read('scripts/desktop-stage.cjs'), /'browsers'/);
});

test('no user-visible text names the old app identifier', () => {
  const visible = ['README.md', 'INSTALL-AND-TEST.md', 'PRIVACY.md', 'SECURITY.md', 'RELEASE.md', 'TERMS.md',
    'studio/app/js/views/settings.js', 'studio/server.js'];
  for (const f of visible) assert.doesNotMatch(read(f), /dev\.qualitylens\.desktop/, f);
});
