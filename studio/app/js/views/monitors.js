// Monitors: run saved setups on a schedule; alert only on new or regressed
// problems (or on every run with issues). Alerts also reach the desktop app
// as native notifications.

import { api, esc, icon, when, toast, askConfirm, edition } from '../lib.js';

const EVERY = [['hourly', 'Every hour'], ['every-6h', 'Every 6 hours'], ['daily', 'Every day at'], ['weekly', 'Every week on'], ['custom', 'Every N minutes']];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export async function render(root, _params, { setCrumbs }) {
  setCrumbs(['Monitors']);
  root.innerHTML = '<div class="panel skeleton" style="height:420px"></div>';
  const [monitors, setups, alerts] = await Promise.all([api('/api/monitors'), api('/api/configs').catch(() => []), api('/api/monitors/alerts').catch(() => [])]);
  const setupList = Array.isArray(setups) ? setups : [];
  const describe = (m) => {
    const base = { hourly: 'every hour', 'every-6h': 'every 6 hours', daily: `daily at ${m.at}`, weekly: `${DAYS[m.weekday ?? 1]}s at ${m.at}`, custom: `every ${m.minutes} minutes` }[m.every] || m.every;
    return `${base} · alerts on ${m.notify === 'any' ? 'any open issue' : 'new or regressed issues'}`;
  };

  root.innerHTML = `
    <div class="row wrap" style="justify-content:space-between;margin-bottom:18px">
      <div><h1 class="title">Monitors</h1>
        <p class="lede">Run a saved setup on a schedule. You hear about it only when something is new or got worse.</p></div>
    </div>
    <div class="grid cols-2" style="gap:18px;align-items:start">
      <section class="stack" style="gap:12px" id="list">
        ${monitors.length ? monitors.map((m) => `
          <article class="panel pad monitor ${m.enabled ? '' : 'off'}" data-id="${esc(m.id)}">
            <div class="row" style="justify-content:space-between;gap:10px">
              <div style="min-width:0"><h2 style="margin:0;font-size:17px">${esc(m.name)}</h2><p class="muted" style="margin:2px 0 0;font-size:13px">${esc(describe(m))}</p></div>
              <label class="row" style="gap:8px;font-size:13px"><span class="switch"><input type="checkbox" data-toggle ${m.enabled ? 'checked' : ''}><i></i></span>${m.enabled ? 'On' : 'Paused'}</label>
            </div>
            <div class="monitor-meta">
              <span>${icon('clock')} Next ${m.enabled && m.nextRun ? esc(when(m.nextRun)) : '—'}</span>
              <span>${m.lastRun ? `Last ${esc(when(m.lastRun))}` : 'Never run'}</span>
              ${m.lastResult ? `<span class="${(m.lastResult.new || 0) + (m.lastResult.regressed || 0) ? 'bad-text' : 'good-text'}">${m.lastResult.outcome === 'failed' ? 'Run failed' : `${m.lastResult.new || 0} new · ${m.lastResult.regressed || 0} regressed · ${m.lastResult.fixed || 0} fixed`}</span>` : ''}
            </div>
            <div class="row wrap" style="gap:6px">
              <button class="btn sm" data-run>${icon('play')}Run now</button>
              ${m.lastResult && m.lastResult.runId && m.lastResult.slug ? `<a class="btn sm ghost" href="#/findings/${esc(m.lastResult.slug)}/${esc(m.lastResult.runId)}">Last results</a><a class="btn sm ghost" href="#/site/${esc(m.lastResult.slug)}">Timeline</a>` : ''}
              <button class="btn sm ghost" data-edit>Edit</button>
              <button class="btn sm ghost" data-delete>${icon('trash')}Delete</button>
            </div>
          </article>`).join('') : '<section class="panel pad empty"><h2 style="font-size:18px">No monitors yet</h2><p>Save a setup in New scan, then schedule it here.</p></section>'}
      </section>
      <aside class="stack" style="gap:18px">
        <section class="panel pad">
          <div class="panel-head"><h2 id="form-title">${icon('bell')}New monitor</h2></div>
          ${setupList.length ? `<form id="mform" class="stack" style="gap:10px">
            <input type="hidden" id="m-id">
            <label class="field"><span>Saved setup</span><select class="input" id="m-setup">${setupList.map((c) => `<option value="${esc(c.slug)}">${esc(c.name || c.slug)}</option>`).join('')}</select></label>
            <label class="field"><span>Name</span><input class="input" id="m-name" placeholder="Nightly production check"></label>
            <div class="grid cols-2" style="gap:10px">
              <label class="field"><span>How often</span><select class="input" id="m-every">${EVERY.map(([k, l]) => `<option value="${k}" ${k === 'daily' ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
              <label class="field" id="f-at"><span>Time</span><input class="input" type="time" id="m-at" value="02:00"></label>
              <label class="field" id="f-day" hidden><span>Day</span><select class="input" id="m-day">${DAYS.map((d, i) => `<option value="${i}" ${i === 1 ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
              <label class="field" id="f-min" hidden><span>Minutes</span><input class="input" type="number" id="m-min" min="15" value="60"></label>
            </div>
            <label class="field"><span>Alert me</span><select class="input" id="m-notify"><option value="new">Only when something is new or regressed</option><option value="any">Whenever issues are open</option></select></label>
            <div class="row" style="gap:8px"><button class="btn primary" type="submit">${icon('check')}Save monitor</button><button class="btn ghost" type="button" id="m-reset" hidden>Cancel edit</button></div>
            <p class="muted" style="font-size:12px;margin:0">${edition.server ? 'Monitors run on the server day and night; nobody needs to be signed in.' : 'Monitors run while QualityLens is open (the desktop app keeps running in the background when you close its window).'} A due run waits for any run in progress.</p>
          </form>` : '<p class="muted">Save a setup first: New scan → Save.</p>'}
        </section>
        <section class="panel pad">
          <div class="panel-head"><h2>${icon('alert')}Alerts</h2><div class="grow"></div>${alerts.some((a) => !a.read) ? '<button class="btn sm ghost" id="mark-read">Mark all read</button>' : ''}</div>
          ${alerts.length ? `<ul class="alert-list">${alerts.slice(0, 30).map((a) => `<li class="${a.read ? '' : 'unread'}"><a href="${esc(a.href)}"><strong>${esc(a.title)}</strong><span class="muted">${esc(when(a.at))}</span>${a.body ? `<small>${esc(a.body).replace(/\n/g, '<br>')}</small>` : ''}</a></li>`).join('')}</ul>` : '<p class="muted">No alerts. Quiet is good.</p>'}
        </section>
      </aside>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const syncFields = () => {
    const v = $('#m-every')?.value;
    if (!v) return;
    $('#f-at').hidden = !(v === 'daily' || v === 'weekly');
    $('#f-day').hidden = v !== 'weekly';
    $('#f-min').hidden = v !== 'custom';
  };
  $('#m-every')?.addEventListener('change', syncFields);
  syncFields();
  $('#mform')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/monitors', { method: 'POST', body: { id: $('#m-id').value || undefined, setup: $('#m-setup').value, name: $('#m-name').value || $('#m-setup').selectedOptions[0].textContent, every: $('#m-every').value, at: $('#m-at').value, weekday: Number($('#m-day').value), minutes: Number($('#m-min').value), notify: $('#m-notify').value } });
      toast('Monitor saved.', 'good');
      render(root, _params, { setCrumbs });
    } catch (err) { toast(err.message, 'bad'); }
  });
  $('#m-reset')?.addEventListener('click', () => render(root, _params, { setCrumbs }));
  $('#mark-read')?.addEventListener('click', async () => { await api('/api/monitors/alerts/read', { method: 'POST' }); render(root, _params, { setCrumbs }); });
  root.querySelectorAll('.monitor').forEach((card) => {
    const m = monitors.find((x) => x.id === card.dataset.id);
    card.querySelector('[data-run]').addEventListener('click', async () => {
      try { await api(`/api/monitors/${m.id}/run`, { method: 'POST' }); toast(`${m.name} started — watch it in Live.`, 'good'); location.hash = '#/live'; } catch (err) { toast(err.message, 'bad'); }
    });
    card.querySelector('[data-toggle]').addEventListener('change', async (e) => {
      try { await api('/api/monitors', { method: 'POST', body: { ...m, enabled: e.target.checked } }); render(root, _params, { setCrumbs }); } catch (err) { toast(err.message, 'bad'); }
    });
    card.querySelector('[data-delete]').addEventListener('click', async () => {
      if (!await askConfirm(`Delete the monitor “${m.name}”?`, 'It stops running. Its past runs stay.', 'Delete monitor', { danger: true })) return;
      await api(`/api/monitors/${m.id}`, { method: 'DELETE' });
      render(root, _params, { setCrumbs });
    });
    card.querySelector('[data-edit]').addEventListener('click', () => {
      $('#m-id').value = m.id; $('#m-setup').value = m.setup; $('#m-name').value = m.name; $('#m-every').value = m.every; $('#m-at').value = m.at || '02:00';
      $('#m-day').value = String(m.weekday ?? 1); $('#m-min').value = m.minutes || 60; $('#m-notify').value = m.notify; $('#m-reset').hidden = false;
      $('#form-title').innerHTML = `${icon('bell')}Edit “${esc(m.name)}”`;
      syncFields();
    });
  });
  return null;
}

