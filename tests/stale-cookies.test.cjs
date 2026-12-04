// Session cookies from a run that never finished (crash, window closed) must
// not stay on disk: the server clears them when it starts.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

test('starting the server clears session cookies left by an interrupted run', {timeout: 60000}, async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ql-cookies-'));
  const file = path.join(data, 'cookies.json');
  fs.writeFileSync(file, JSON.stringify([{name: 'session', value: 'fixture-session-value', domain: '127.0.0.1', path: '/'}]));

  const code = `require(${JSON.stringify(path.join(__dirname, '..', 'studio', 'platform-server.js'))}).start({port: 0})`;
  const child = spawn(process.execPath, ['-e', code], {
    cwd: path.join(__dirname, '..'),
    env: {...process.env, QL_BACKSTOP_DATA_DIR: data, QUALITYLENS_MODE: 'local', VQA_SKIP_OPEN: '1'},
  });
  try {
    await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('server did not start: ' + out)), 45000);
      const on = (d) => { out += d; if (/QualityLens · http/.test(out)) { clearTimeout(timer); resolve(); } };
      child.stdout.on('data', on);
      child.stderr.on('data', on);
      child.on('exit', (c) => reject(new Error(`exited ${c}: ${out}`)));
    });
    assert.equal(fs.readFileSync(file, 'utf8'), '[]');
  } finally {
    child.kill();
    fs.rmSync(data, {recursive: true, force: true});
  }
});
