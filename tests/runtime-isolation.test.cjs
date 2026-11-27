'use strict';

// Each run writes its configuration into its own run folder and children read
// it through QL_RUNTIME_DIR, so concurrent runs cannot read each other's
// settings. Browser security defaults are checked here too.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { generateRuntimeConfigs, ENGINE_ARGS } = require('../studio/config-generator');
const { PROJECT_ROOT, PROJECTS_DIR } = require('../src/utils/project-paths');

const form = (runId, extra = {}) => ({
  siteName: 'isolation probe', _runId: runId, configSlug: 'isolation-probe',
  urlsRaw: 'https://example.com/', checkLinks: true, viewportLabels: ['desktop'], ...extra,
});

test('two runs get separate configuration folders and children follow QL_RUNTIME_DIR', () => {
  const rootConfig = path.join(PROJECT_ROOT, 'runtime-config.json');
  const rootBefore = fs.existsSync(rootConfig) ? fs.statSync(rootConfig).mtimeMs : null;
  const a = generateRuntimeConfigs(form('20990101-000001', { linkLeakHostsRaw: 'a.test' }), PROJECT_ROOT);
  const b = generateRuntimeConfigs(form('20990101-000002', { linkLeakHostsRaw: 'b.test' }), PROJECT_ROOT);
  try {
    assert.notEqual(a.runtimeDir, b.runtimeDir);
    assert.ok(a.runtimeConfigPath.startsWith(PROJECTS_DIR), 'config lives under the run folder');
    assert.deepEqual(JSON.parse(fs.readFileSync(a.runtimeConfigPath, 'utf8')).linkLeakHosts, ['a.test']);
    assert.deepEqual(JSON.parse(fs.readFileSync(b.runtimeConfigPath, 'utf8')).linkLeakHosts, ['b.test']);
    assert.equal(fs.existsSync(rootConfig) ? fs.statSync(rootConfig).mtimeMs : null, rootBefore, 'the shared root file is untouched');

    // Readers resolve the path per call, so a child sees its own run.
    const saved = process.env.QL_RUNTIME_DIR;
    try {
      const { loadRuntimeConfig } = require('../engines/visual/runtime/prepare-page');
      process.env.QL_RUNTIME_DIR = a.runtimeDir;
      assert.deepEqual(loadRuntimeConfig().linkLeakHosts, ['a.test']);
      process.env.QL_RUNTIME_DIR = b.runtimeDir;
      assert.deepEqual(loadRuntimeConfig().linkLeakHosts, ['b.test']);
    } finally {
      if (saved === undefined) delete process.env.QL_RUNTIME_DIR; else process.env.QL_RUNTIME_DIR = saved;
    }
  } finally {
    fs.rmSync(path.join(PROJECTS_DIR, 'isolation_probe'), { recursive: true, force: true });
    fs.rmSync(path.join(PROJECTS_DIR, 'isolation-probe'), { recursive: true, force: true });
  }
});

test('capture browsers keep web security unless a run opts out, and TLS strictness is per run', () => {
  assert.ok(!ENGINE_ARGS.includes('--disable-web-security'));
  const plain = generateRuntimeConfigs(form('20990101-000003'), PROJECT_ROOT);
  const strict = generateRuntimeConfigs(form('20990101-000004', { advancedSettings: { strictTls: true, disableWebSecurity: true } }), PROJECT_ROOT);
  try {
    const bp = JSON.parse(fs.readFileSync(plain.backstopConfigPath, 'utf8'));
    assert.ok(!bp.engineOptions.args.includes('--disable-web-security'));
    assert.equal(bp.engineOptions.ignoreHTTPSErrors, true);
    assert.equal(plain.runtimeConfig.strictTls, false);
    const bs = JSON.parse(fs.readFileSync(strict.backstopConfigPath, 'utf8'));
    assert.ok(bs.engineOptions.args.includes('--disable-web-security'));
    assert.equal(bs.engineOptions.ignoreHTTPSErrors, false);
    assert.equal(strict.runtimeConfig.strictTls, true);
    // Screenshot comparison defaults to the calibrated strict profile.
    assert.deepEqual(bp.comparison, { mode: 'pixel', maxMismatch: 0.01, minTileSSIM: 0.5, ignoreAntialiasing: false, maxChangedPixels: 4 });
  } finally {
    fs.rmSync(path.join(PROJECTS_DIR, 'isolation_probe'), { recursive: true, force: true });
    fs.rmSync(path.join(PROJECTS_DIR, 'isolation-probe'), { recursive: true, force: true });
  }
});

test('screenshot comparison profiles: tolerant discounts anti-aliasing, explicit settings win', () => {
  const { visualComparison } = require('../studio/config-generator');
  assert.equal(visualComparison({}).maxMismatch, 0.01);
  const tolerant = visualComparison({ advancedSettings: { visualSensitivity: 'tolerant' } });
  assert.equal(tolerant.ignoreAntialiasing, true);
  assert.equal(tolerant.minTileSSIM, 0.5);
  assert.equal(visualComparison({ advancedSettings: { visualSensitivity: 'nonsense' } }).maxMismatch, 0.01);
  assert.deepEqual(visualComparison({ visualComparison: { mode: 'ssim', minSSIM: 0.9 } }), { mode: 'ssim', minSSIM: 0.9 });
});
