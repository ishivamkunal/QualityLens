'use strict';

// Monitors (schedule, alert only on new or regressed), quality budgets, the
// pull-request comment and the evidence pack.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMonitors } = require('../studio/monitors');
const { evaluateBudgets, writeBudgets, readBudgets } = require('../engines/report/budgets');
const { prComment } = require('../engines/report/pr-comment');
const { evidencePack } = require('../engines/report/evidence-pack');
const { seal, verify } = require('../engines/report/evidence');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ql-on-'));

test('monitors: schedule, start when free, alert only when something is new', () => {
  const dir = tmp();
  const alerts = [];
  const started = [];
  let busy = false;
  let issues = { runId: 'r1', counts: { new: 0, regressed: 0, fixed: 0, active: 3 }, issues: [] };
  const mon = createMonitors({
    dataDir: dir,
    loadSetup: (slug) => (slug === 'shop' ? { urlsRaw: 'https://s.test/', action: 'reference' } : null),
    startRun: (formData) => { started.push(formData); return null; },
    isBusy: () => busy,
    issuesFor: () => issues,
    onAlert: (a) => alerts.push(a),
    log: { info() {}, warn() {} },
  });
  try {
    assert.throws(() => mon.upsert({ setup: 'gone' }), /no longer exists/);
    const m = mon.upsert({ setup: 'shop', every: 'daily', at: '02:30' });
    const next = new Date(m.nextRun);
    assert.equal(next.getHours(), 2);
    assert.equal(next.getMinutes(), 30);
    assert.ok(next > new Date());
    const weekly = mon.nextRun({ every: 'weekly', at: '09:00', weekday: 3 }, new Date('2026-11-27T10:00:00'));
    assert.equal(new Date(weekly).getDay(), 3);

    // Due while busy: waits. Free: starts once, with a test action.
    const all = JSON.parse(fs.readFileSync(path.join(dir, 'monitors.json'), 'utf8'));
    all[0].nextRun = new Date(Date.now() - 1000).toISOString();
    fs.writeFileSync(path.join(dir, 'monitors.json'), JSON.stringify(all));
    busy = true; mon.tick(); assert.equal(started.length, 0);
    busy = false; mon.tick(); assert.equal(started.length, 1);
    assert.equal(started[0].action, 'test');
    assert.equal(started[0]._monitorId, m.id);

    // Nothing new: no alert. Something regressed: one alert.
    mon.completed(started[0], path.join(dir, 'projects', 'shop', 'runs', 'r1'), 'completed');
    assert.equal(alerts.length, 0);
    issues = { runId: 'r2', counts: { new: 0, regressed: 2, fixed: 0, active: 5 }, issues: [{ title: 'Broken link', severity: 'critical', status: 'regressed', pages: ['a', 'b'] }] };
    mon.completed({ _monitorId: m.id }, path.join(dir, 'projects', 'shop', 'runs', 'r2'), 'completed');
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].title, /2 regressed/);
    assert.equal(alerts[0].href, '#/findings/shop/r2');
    assert.equal(mon.alerts().length, 1);
    mon.markRead();
    assert.equal(mon.alerts()[0].read, true);
  } finally {
    mon.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('budgets: only the limits that are set are judged', () => {
  const dir = tmp();
  try {
    assert.throws(() => writeBudgets(dir, { minScore: 'abc' }), /number/);
    writeBudgets(dir, { minScore: '90', maxCritical: '0', maxLcpMs: '' });
    assert.deepEqual(readBudgets(dir), { minScore: 90, maxCritical: 0 });
    const issues = { previousRunId: null, findings: [], issues: [{ severity: 'critical', engine: 'links', status: 'new' }, { severity: 'critical', engine: 'links', status: 'new', triage: { state: 'ignored' } }] };
    const v = evaluateBudgets(dir, readBudgets(dir), { score: 92, issues });
    assert.equal(v.checks.length, 2);
    assert.equal(v.checks.find((c) => c.key === 'minScore').passed, true);
    assert.equal(v.checks.find((c) => c.key === 'maxCritical').actual, 1, 'ignored issues do not count');
    assert.equal(v.passed, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PR comment and evidence pack describe a sealed run', async () => {
  const site = tmp();
  try {
    const runDir = path.join(site, 'runs', '20260101-000000');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(path.join(runDir, 'run-summary.json'), JSON.stringify({ siteName: 'Shop', finishedAt: 'x', checks: { links: true }, score: 80 }));
    fs.writeFileSync(path.join(runDir, 'link-results.json'), JSON.stringify({ pages: [{ pageUrl: 'https://s.test/', pageLabel: 'home', links: [{ href: 'https://x.test/dead', category: 'broken', status: 404, text: 'x <b>' }] }] }));
    fs.writeFileSync(path.join(runDir, 'budget-results.json'), JSON.stringify({ passed: false, checks: [{ label: 'Quality score', limit: 90, actual: 80, passed: false }] }));
    seal(runDir);
    const md = prComment(runDir);
    assert.match(md, /budgets broken/);
    assert.match(md, /Broken link/);
    assert.match(md, /evidence chain `[0-9a-f]{16}`/);
    const html = await evidencePack(runDir, { verify: async (d) => verify(d), detail: { siteName: 'Shop <script>', runId: '20260101-000000', finishedAt: 'x', score: 80, plan: { pages: [], viewports: [] }, thumbs: [] } });
    assert.match(html, /Intact/);
    assert.ok(!html.includes('<script>'), 'escaped');
    assert.match(html, /qlens verify/);
  } finally {
    fs.rmSync(site, { recursive: true, force: true });
  }
});
