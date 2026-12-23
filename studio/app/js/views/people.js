// Server edition, administrators only: who can sign in to this workspace,
// and what happened in it.

import { api, esc, icon, when, toast, askConfirm, askText, edition } from '../lib.js';

const ROLES = [['viewer', 'Viewer', 'sees results'], ['member', 'Member', 'runs scans and triages'], ['admin', 'Administrator', 'also manages people']];

export async function people(root, _params, { setCrumbs }) {
  setCrumbs(['People']);
  root.innerHTML = '<div class="panel skeleton" style="height:260px"></div>';
  const { users } = await api('/api/server/users');
  root.innerHTML = `
    <div class="page-head"><div><h1>People</h1><p>Everyone who can sign in to ${esc(edition.server.workspaceName || edition.server.workspace)}.</p></div></div>
    <table class="runs-table"><thead><tr><th>Email</th><th>Role</th><th>Last signed in</th><th></th></tr></thead><tbody>
    ${users.map((u) => `<tr data-email="${esc(u.email)}" style="cursor:default"><td><strong>${esc(u.email)}</strong>${u.email === edition.server.email ? ' <span class="muted">(you)</span>' : ''}</td>
      <td><select class="input" data-role aria-label="Role of ${esc(u.email)}" style="width:180px" ${u.email === edition.server.email ? 'disabled title="You cannot change your own role"' : ''}>${ROLES.map(([v, l]) => `<option value="${v}" ${v === u.role ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
      <td class="muted">${u.lastSignIn ? esc(when(u.lastSignIn)) : 'Never'}</td>
      <td style="text-align:right">${u.email === edition.server.email ? '' : `<button class="btn sm ghost" data-reset>New password</button> <button class="btn sm ghost danger-text" data-remove>Remove</button>`}</td></tr>`).join('')}
    </tbody></table>
    <section class="run-section"><div class="section-head"><h2>Add someone</h2></div>
      <p class="section-lede">They get a one-time password from you and choose their own at first sign-in.</p>
      <form id="add" class="row wrap" style="gap:12px;align-items:end">
        <label class="field" style="flex:1;min-width:240px"><span>Email</span><input class="input" name="email" type="email" autocomplete="off" required></label>
        <label class="field" style="min-width:260px"><span>Role</span><select class="input" name="role">${ROLES.map(([v, l, d]) => `<option value="${v}" ${v === 'member' ? 'selected' : ''}>${l}: ${d}</option>`).join('')}</select></label>
        <button class="btn primary" type="submit">${icon('people')}Add</button>
      </form><p class="form-error" id="add-error" role="alert"></p>
      <div id="handover" role="status"></div></section>`;
  const again = () => people(root, _params, { setCrumbs });
  const handover = (email, password) => {
    root.querySelector('#handover').innerHTML = `<div class="handover"><p><strong>One-time password for ${esc(email)}</strong><br>Send it to them privately. It is shown only once.</p><code>${esc(password)}</code></div>`;
    root.querySelector('#handover').scrollIntoView({ block: 'nearest' });
  };
  root.querySelector('#add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const r = await api('/api/server/users', { method: 'POST', body: { email: f.get('email'), role: f.get('role') } });
      await again();
      handover(r.email, r.password);
    } catch (err) { root.querySelector('#add-error').textContent = err.message; }
  });
  root.querySelectorAll('tr[data-email]').forEach((row) => {
    const email = row.dataset.email;
    const url = `/api/server/users/${encodeURIComponent(email)}`;
    row.querySelector('[data-role]').addEventListener('change', async (e) => {
      try { await api(url, { method: 'PATCH', body: { role: e.target.value } }); toast('Role changed.', 'good'); } catch (err) { toast(err.message, 'bad'); again(); }
    });
    row.querySelector('[data-reset]')?.addEventListener('click', async () => {
      if (!await askConfirm(`New password for ${email}?`, 'Their current password stops working and they are signed out everywhere.', 'Make a new password')) return;
      try { const r = await api(url, { method: 'PATCH', body: { resetPassword: true } }); handover(email, r.password); } catch (err) { toast(err.message, 'bad'); }
    });
    row.querySelector('[data-remove]')?.addEventListener('click', async () => {
      if (!await askConfirm(`Remove ${email}?`, 'They are signed out and can no longer open this workspace. Their scans stay.', 'Remove', { danger: true })) return;
      try { await api(url, { method: 'DELETE' }); toast('Removed.', 'good'); again(); } catch (err) { toast(err.message, 'bad'); }
    });
  });
  return null;
}

const WORDS = {
  'sign-in': 'signed in', 'sign-in-failed': 'failed to sign in', 'sign-out': 'signed out', 'password-changed': 'changed their password',
  'user-added': 'added a person', 'user-changed': 'changed a person', 'user-removed': 'removed a person', 'scan-started': 'started a scan',
  'scan-stopped': 'stopped a scan', 'run-deleted': 'deleted a run', 'site-deleted': 'deleted a website', 'baseline-approved': 'approved a baseline',
  'triage': 'triaged an issue', 'setup-saved': 'saved a setup', 'setup-deleted': 'deleted a setup', 'monitor-changed': 'changed a monitor', 'budgets-changed': 'changed budgets',
};

export async function activity(root, _params, { setCrumbs }) {
  setCrumbs(['Activity']);
  root.innerHTML = '<div class="panel skeleton" style="height:260px"></div>';
  const { events } = await api('/api/server/activity');
  root.innerHTML = `
    <div class="page-head"><div><h1>Activity</h1><p>Who did what in this workspace. The newest 500 entries are shown; the server keeps the full log.</p></div>
      <a class="btn" href="/api/server/activity.csv" download>${icon('save')}Download CSV</a></div>
    ${events.length ? `<table class="runs-table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody>${events.map((e) => `<tr style="cursor:default"><td class="muted">${esc(when(e.at))}</td><td>${esc(e.email || '—')}</td><td>${esc(WORDS[e.event] || e.event)}</td><td class="muted">${esc(e.detail || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing yet.</div>'}`;
  return null;
}
