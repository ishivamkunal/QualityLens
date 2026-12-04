'use strict';

// Installed copies keep results outside the program folder. The physical path
// changes, but the HTTP route and every stored report URL stay /backstop_data/.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

test('QL_BACKSTOP_DATA_DIR relocates results without changing report URLs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-data-location-'));
  try {
    const code = `
      const path = require('path');
      const pp = require('./src/utils/project-paths');
      const server = require('./studio/server');
      console.log('RESULT:' + JSON.stringify({
        data: pp.BACKSTOP_DATA,
        projects: pp.PROJECTS_DIR,
        logs: pp.LOGS_DIR,
        serve: server.toServeUrl(path.join(pp.PROJECTS_DIR, 'shop', 'runs', '20261202-120000', 'current.png')),
        appServe: server.toServeUrl(path.join(pp.PROJECT_ROOT, 'studio', 'app', 'index.html')),
      }));
    `;
    const result = spawnSync(process.execPath, ['-e', code], {
      cwd: ROOT,
      env: { ...process.env, QL_BACKSTOP_DATA_DIR: dir },
      encoding: 'utf8',
      timeout: 30000,
    });
    const line = (result.stdout || '').split('\n').find((l) => l.startsWith('RESULT:'));
    assert.ok(line, `child did not report: ${result.stderr}`);
    const out = JSON.parse(line.slice('RESULT:'.length));
    assert.equal(out.data, path.resolve(dir));
    assert.ok(out.projects.startsWith(path.resolve(dir) + path.sep));
    assert.ok(out.logs.startsWith(path.resolve(dir) + path.sep));
    assert.equal(out.serve, '/backstop_data/projects/shop/runs/20261202-120000/current.png');
    assert.equal(out.appServe, '/studio/app/index.html');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
