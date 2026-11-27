'use strict';

/**
 * monitors.js — run saved setups on a schedule and raise an alert only when
 * something is new or regressed (or, if asked, on every run with issues).
 *
 * Monitors and alerts are JSON files in the data folder. The scheduler checks
 * once every 30 seconds; a due monitor waits while another run is going and
 * starts when the server is free. Alerts reach the dashboard as a live event
 * and the desktop app as a native notification.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EVERY = { hourly: 60, 'every-6h': 360, daily: 1440, weekly: 10080 };
const MAX_ALERTS = 200;

function createMonitors({ dataDir, loadSetup, startRun, isBusy, issuesFor, onAlert, log = console }) {
  const monitorsFile = path.join(dataDir, 'monitors.json');
  const alertsFile = path.join(dataDir, 'monitor-alerts.json');
  const read = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return fallback; } };
  const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 2)); fs.renameSync(`${f}.tmp`, f); };
  let pending = null; // monitor id whose run is in progress

  const list = () => read(monitorsFile, []);
  const save = (all) => write(monitorsFile, all);

  /** Next time a monitor is due, after `from`. */
  function nextRun(m, from = new Date()) {
    const minutes = EVERY[m.every] || Math.max(15, Number(m.minutes) || 1440);
    if (m.every === 'daily' || m.every === 'weekly') {
      const [h, mm] = String(m.at || '02:00').split(':').map(Number);
      const d = new Date(from);
      d.setHours(h || 0, mm || 0, 0, 0);
      if (m.every === 'weekly') d.setDate(d.getDate() + ((Number(m.weekday ?? 1) - d.getDay() + 7) % 7));
      while (d <= from) d.setDate(d.getDate() + (m.every === 'weekly' ? 7 : 1));
      return d.toISOString();
    }
    return new Date(from.getTime() + minutes * 60000).toISOString();
  }

  function upsert(input) {
    const all = list();
    const every = EVERY[input.every] || input.every === 'custom' ? input.every : 'daily';
    if (!input.setup || !/^[a-z0-9_-]{1,120}$/i.test(input.setup)) throw new Error('Choose a saved setup to monitor');
    if (!loadSetup(input.setup)) throw new Error('That saved setup no longer exists');
    if (input.at && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.at)) throw new Error('Time must be HH:MM');
    const existing = input.id ? all.find((m) => m.id === input.id) : null;
    const m = {
      ...(existing || { id: crypto.randomBytes(6).toString('hex'), createdAt: new Date().toISOString(), lastRun: null, lastRunId: null, lastResult: null }),
      name: String(input.name || input.setup).slice(0, 80),
      setup: input.setup,
      every,
      minutes: every === 'custom' ? Math.max(15, Number(input.minutes) || 60) : undefined,
      at: input.at || '02:00',
      weekday: Number.isInteger(Number(input.weekday)) ? Number(input.weekday) : 1,
      notify: input.notify === 'any' ? 'any' : 'new',
      enabled: input.enabled !== false,
    };
    m.nextRun = nextRun(m);
    save(existing ? all.map((x) => (x.id === m.id ? m : x)) : [...all, m]);
    return m;
  }

  function remove(id) { save(list().filter((m) => m.id !== id)); }

  function start(m, reason) {
    const setup = loadSetup(m.setup);
    if (!setup) { log.warn(`Monitor ${m.name}: saved setup ${m.setup} is gone`); return false; }
    const action = !setup.action || setup.action === 'reference' ? 'test' : setup.action;
    const formData = { ...setup, action, configSlug: m.setup, _monitorId: m.id };
    const error = startRun(formData);
    if (error) { log.warn(`Monitor ${m.name} could not start: ${error}`); return false; }
    pending = m.id;
    const all = list();
    const me = all.find((x) => x.id === m.id);
    if (me) { me.lastRun = new Date().toISOString(); me.nextRun = nextRun(me); me.lastTrigger = reason; save(all); }
    log.info(`Monitor ${m.name}: run started (${reason})`);
    return true;
  }

  function runNow(id) {
    const m = list().find((x) => x.id === id);
    if (!m) throw new Error('Monitor not found');
    if (isBusy()) throw new Error('A run is in progress; the monitor will run when it finishes');
    if (!start(m, 'manual')) throw new Error('The monitor could not start; check its saved setup');
    return true;
  }

  function tick() {
    if (isBusy() || pending) return;
    const now = new Date();
    const due = list().filter((m) => m.enabled && m.nextRun && new Date(m.nextRun) <= now).sort((a, b) => new Date(a.nextRun) - new Date(b.nextRun));
    if (due.length) start(due[0], 'schedule');
  }

  /** Called by the pipeline when a run finishes. */
  function completed(formData, runDir, outcome) {
    const id = formData && formData._monitorId;
    if (!id) return;
    if (pending === id) pending = null;
    const all = list();
    const m = all.find((x) => x.id === id);
    if (!m) return;
    let summary = { outcome };
    try {
      const r = issuesFor(runDir);
      summary = { outcome, runId: r.runId, new: r.counts.new, regressed: r.counts.regressed, fixed: r.counts.fixed, active: r.counts.active, top: r.issues.filter((i) => i.status !== 'ongoing' && !i.triage).slice(0, 5).map((i) => ({ title: i.title, severity: i.severity, status: i.status, pages: i.pages.length })) };
    } catch (e) {
      summary.error = e.message;
    }
    m.lastRunId = summary.runId || path.basename(runDir || '');
    summary.slug = path.basename(path.dirname(path.dirname(runDir || '')));
    m.lastResult = summary;
    save(all);
    const changed = (summary.new || 0) + (summary.regressed || 0);
    const failed = outcome === 'failed';
    if (failed || changed > 0 || (m.notify === 'any' && summary.active > 0)) {
      const slug = path.basename(path.dirname(path.dirname(runDir || '')));
      const alert = {
        id: crypto.randomBytes(6).toString('hex'),
        at: new Date().toISOString(),
        monitor: m.name,
        monitorId: m.id,
        slug,
        runId: m.lastRunId,
        title: failed ? `${m.name}: the monitored run failed` : changed ? `${m.name}: ${summary.new || 0} new, ${summary.regressed || 0} regressed` : `${m.name}: ${summary.active} open issues`,
        body: (summary.top || []).map((t) => `${t.severity} · ${t.title}${t.pages > 1 ? ` (${t.pages} pages)` : ''}`).join('\n'),
        href: `#/findings/${slug}/${m.lastRunId}`,
        read: false,
      };
      write(alertsFile, [alert, ...read(alertsFile, [])].slice(0, MAX_ALERTS));
      onAlert(alert);
    }
  }

  const alerts = (since) => read(alertsFile, []).filter((a) => !since || a.at > since);
  const markRead = () => write(alertsFile, read(alertsFile, []).map((a) => ({ ...a, read: true })));

  const timer = setInterval(() => { try { tick(); } catch (e) { log.warn(`Monitor scheduler: ${e.message}`); } }, 30000);
  timer.unref();

  return { list, upsert, remove, runNow, tick, completed, alerts, markRead, nextRun, stop: () => clearInterval(timer) };
}

module.exports = { createMonitors, EVERY };
