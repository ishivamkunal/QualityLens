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
  const desktop = yml.slice(yml.indexOf('  desktop:'), yml.indexOf('  mac:'));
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
  assert.match(publish, /needs: \[native, desktop, mac\]/);
  // !cancelled() switches off GitHub's own "every job succeeded" rule, so each
  // job has to be named here or a failed one would be released.
  assert.match(publish, /needs\.native\.result == 'success' && needs\.desktop\.outputs\.signed == 'true'/);
  assert.match(publish, /needs\.mac\.result == 'success' \|\| needs\.mac\.result == 'skipped'/);
  assert.match(publish, /sha256sum/);
});

test('the Mac release signs inner programs first, notarizes app and disk image, and proves the app runs', () => {
  const yml = read('.github/workflows/release.yml');
  const mac = yml.slice(yml.indexOf('  mac:'), yml.indexOf('  publish:'));
  assert.doesNotMatch(mac.slice(0, mac.indexOf('    steps:')), /secrets\./);
  assert.match(mac, /npm ci --ignore-scripts/);
  const order = ['desktop:stage', 'mac-sign-stage.sh', 'tauri build', 'notarytool submit', 'stapler staple', 'spctl --assess', 'mac-smoke.sh', 'Remove the keys', 'upload-artifact'];
  const at = order.map((s) => mac.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `missing step: ${order[at.indexOf(-1)]}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'steps out of order');
  // Only what compiles JavaScript may do so; nothing may load foreign code.
  const jit = read('desktop/jit.entitlements').match(/<key>([^<]+)<\/key>/g);
  assert.deepEqual(jit, ['<key>com.apple.security.cs.allow-jit</key>']);
  const conf = JSON.parse(read('desktop/tauri.macos.conf.json')).bundle;
  assert.deepEqual(conf.targets, ['app', 'dmg']);
  assert.equal(conf.macOS.hardenedRuntime, true);
});

test('the server keeps its promises in the files people deploy', () => {
  const compose = read('deploy/compose.yaml').replace(/\r/g, '');
  const app = compose.slice(compose.indexOf('\n  app:'), compose.indexOf('\n  egress:'));
  assert.match(app, /networks: \[front, sealed\]/, 'the app must have no way out except the filter');
  assert.doesNotMatch(app, /ports:/, 'the app is never published to the host');
  for (const net of ['front', 'sealed']) assert.match(compose, new RegExp(`\\n  ${net}: \\{ internal: true \\}`));
  assert.match(app, /read_only: true/);
  assert.match(app, /cap_drop: \[ALL\]/);
  assert.match(app, /cap_add: \[SYS_CHROOT\]/, 'without it Chromium cannot start in its sandbox; nothing else may be added');
  assert.match(app, /no-new-privileges:true/);
  assert.match(app, /seccomp=\.\/seccomp-chromium\.json/);
  const docker = read('deploy/Dockerfile');
  assert.match(docker, /\nUSER ql\r?\n/);
  assert.match(docker, /QL_BROWSER_SANDBOX=1/);
  assert.match(read('.dockerignore'), /^\*$/m, 'nothing enters the image unless it is listed');
  // Loopback is only ever exempt for Lighthouse's own browser.
  assert.doesNotMatch(read('server/engines.js'), /NO_PROXY/);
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

test('every module the shipped code loads is a declared dependency', () => {
  // axe-core once came along only with a test tool. The development checkout
  // worked; the installed app had no accessibility check at all.
  const { builtinModules } = require('node:module');
  const declared = new Set(Object.keys(JSON.parse(read('package.json')).dependencies));
  const missing = new Set();
  const visit = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (!['node_modules', 'saved-configs', 'app', 'public'].includes(e.name)) visit(p); continue; }
      if (!/\.c?js$/.test(e.name) || /\.test\./.test(e.name)) continue;
      for (const m of read(p).matchAll(/\brequire(?:\.resolve)?\(\s*['"]([^'"./][^'"]*)['"]/g)) {
        const name = m[1].replace(/^node:/, '').split('/').slice(0, m[1].startsWith('@') ? 2 : 1).join('/');
        // playwright-core is part of playwright: the same release, always.
        if (!builtinModules.includes(name) && name !== 'playwright-core' && !declared.has(name)) missing.add(`${name} in ${p}`);
      }
    }
  };
  for (const d of ['studio', 'engines', 'utils', 'src', 'platform', 'server']) visit(d);
  assert.deepEqual([...missing], []);
});

test('no user-visible text names the old app identifier', () => {
  const visible = ['README.md', 'INSTALL-AND-TEST.md', 'PRIVACY.md', 'SECURITY.md', 'RELEASE.md', 'TERMS.md',
    'studio/app/js/views/settings.js', 'studio/server.js'];
  for (const f of visible) assert.doesNotMatch(read(f), /dev\.qualitylens\.desktop/, f);
});
