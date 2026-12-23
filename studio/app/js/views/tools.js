// Tools: browser journeys (scripted user flows) and API tests.
// Both run on the workspace engine; projects are created automatically.

import { api, esc, icon, toast, safeUrl, when, ensureProject, waitForRun, RUN_STATUS } from '../lib.js';

const ACTIONS = [['click', 'Click'], ['fill', 'Type into'], ['assertVisible', 'Check visible'], ['assertText', 'Check text']];

function historyTable(runs, projects) {
  if (!runs.length) return '<p class="muted" style="margin:0">No runs yet.</p>';
  const name = (id) => (projects.find((p) => p.id === id) || {}).url || '—';
  return `<table class="runs-table"><thead><tr><th>Result</th><th>Target</th><th>Findings</th><th>When</th><th><span class="sr-only">Open</span></th></tr></thead><tbody>
    ${runs.map((r) => {
      const [t, l] = RUN_STATUS[r.status] || ['muted', r.status];
      return `<tr data-run="${esc(r.id)}" tabindex="0"><td><span class="badge ${t}"><span class="pip"></span>${esc(l)}</span></td>
        <td class="mono" style="font-size:12px">${esc(name(r.projectId))}</td><td>${(r.findings || []).length}</td>
        <td class="muted">${esc(when(r.finishedAt || r.createdAt))}</td><td class="muted">${icon('arrow', 'style="width:16px;height:16px"')}</td></tr>`;
    }).join('')}</tbody></table>`;
}

function resultPanel(run) {
  if (!run) return '';
  const [t, l] = RUN_STATUS[run.status] || ['muted', run.status];
  const art = (kind) => (run.artifacts || []).find((a) => a.kind === kind);
  const shot = art('failure') || art('current');
  const video = art('video');
  const trace = art('trace');
  const report = art('report');
  return `<div class="row wrap" style="margin-bottom:12px"><span class="badge ${t}"><span class="pip"></span>${esc(l)}</span>
      <span class="muted">${esc(run.summary || '')}</span></div>
    ${run.status === 'running' || run.status === 'queued' ? '<div class="meter"><i style="width:60%;animation:shimmer 1.2s infinite"></i></div>' : ''}
    ${(run.findings || []).length ? `<div class="stack" style="gap:8px;margin:10px 0">${run.findings.map((f) => `<div class="finding" style="cursor:default;grid-template-columns:4px 1fr"><span class="bar ${f.severity === 'error' ? 'critical' : 'major'}"></span><span><span class="t">${esc(f.title)}</span>${f.selector ? `<span class="d mono" style="display:block">${esc(f.selector)}</span>` : ''}</span></div>`).join('')}</div>` : ''}
    ${shot ? `<img src="${esc(safeUrl(shot.url))}" alt="Final screen of the run" style="width:100%;border-radius:12px;border:1px solid var(--line);margin-top:10px">` : ''}
    ${video ? `<video src="${esc(safeUrl(video.url))}" controls style="width:100%;border-radius:12px;margin-top:10px"></video>` : ''}
    <div class="row wrap" style="margin-top:10px">
      ${trace ? `<a class="btn sm" href="${esc(safeUrl(trace.url))}" download>${icon('save')}Playwright trace</a>` : ''}
      ${report ? `<a class="btn sm" href="${esc(safeUrl(report.url))}" target="_blank" rel="noopener">${icon('external')}Raw results</a>` : ''}
    </div>`;
}

// ── Browser journeys ───────────────────────────────────────────────────────
export async function journeys(root, _params, { setCrumbs }) {
  setCrumbs(['Tools', 'Browser journeys']);
  const steps = [{ action: 'assertVisible', selector: 'h1', value: '' }];
  let current = null;

  root.innerHTML = `
    <div style="margin-bottom:20px"><h1 class="title">Browser journeys</h1>
      <p class="lede">Script what a user does — click, type, check — and replay it in a real browser. Every run keeps a screenshot, a video and a Playwright trace.</p></div>
    <div class="grid cols-2" style="align-items:start">
      <form class="panel pad stack" id="j-form" novalidate>
        <label class="field"><span>Start page</span><input class="input" name="url" type="url" required placeholder="https://example.com/login"></label>
        <div class="grid cols-2" style="gap:12px">
          <label class="field"><span>Browser</span><select class="input" name="browser"><option value="chromium">Chromium</option><option value="firefox">Firefox</option><option value="webkit">WebKit (Safari engine)</option></select></label>
          <label class="field"><span>Screen</span><select class="input" name="viewport"><option value="1280x800">Desktop 1280 × 800</option><option value="768x1024">Tablet 768 × 1024</option><option value="390x844">Phone 390 × 844</option></select></label>
        </div>
        <div><div class="label" style="margin-bottom:8px">Steps, in order</div><div id="j-steps" class="stack" style="gap:8px"></div>
          <button class="btn sm" type="button" id="j-add" style="margin-top:10px">+ Add a step</button></div>
        <p class="form-error" id="j-error" role="alert"></p>
        <button class="btn primary" type="submit">${icon('play')}Run journey</button>
      </form>
      <section class="panel pad"><div class="panel-head"><h2>Result</h2></div><div id="j-result"><p class="muted" style="margin:0">Run a journey to see each step's outcome with a screenshot, video and trace.</p></div></section>
    </div>
    <section class="panel pad" style="margin-top:22px"><div class="panel-head"><h2>History</h2></div><div id="j-history"></div></section>`;

  const paintSteps = () => {
    root.querySelector('#j-steps').innerHTML = steps.map((s, i) => `
      <div class="row" style="gap:8px" data-step="${i}">
        <span class="mono muted" style="width:20px">${i + 1}</span>
        <select class="input" data-k="action" style="width:150px" aria-label="Step ${i + 1} action">${ACTIONS.map(([v, l]) => `<option value="${v}" ${v === s.action ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input class="input mono" data-k="selector" placeholder="CSS selector, e.g. #email" value="${esc(s.selector)}" aria-label="Step ${i + 1} selector">
        ${['fill', 'assertText'].includes(s.action) ? `<input class="input" data-k="value" placeholder="${s.action === 'fill' ? 'Text to type' : 'Expected text'}" value="${esc(s.value)}" aria-label="Step ${i + 1} value">` : ''}
        <button class="btn sm ghost" type="button" data-remove aria-label="Remove step ${i + 1}">${icon('x')}</button>
      </div>`).join('');
  };
  const paintHistory = async () => {
    const [runs, projects] = await Promise.all([api('/api/v3/runs'), api('/api/v3/projects')]);
    const mine = runs.filter((r) => r.type === 'web').slice(0, 15);
    root.querySelector('#j-history').innerHTML = historyTable(mine, projects);
    root.querySelectorAll('#j-history [data-run]').forEach((row) => row.addEventListener('click', async () => {
      current = await api(`/api/v3/runs/${row.dataset.run}`);
      root.querySelector('#j-result').innerHTML = resultPanel(current);
    }));
  };
  root.querySelector('#j-steps').addEventListener('input', (e) => {
    const i = Number(e.target.closest('[data-step]').dataset.step);
    steps[i][e.target.dataset.k] = e.target.value;
    if (e.target.dataset.k === 'action') paintSteps();
  });
  root.querySelector('#j-steps').addEventListener('click', (e) => {
    if (!e.target.closest('[data-remove]')) return;
    steps.splice(Number(e.target.closest('[data-step]').dataset.step), 1);
    paintSteps();
  });
  root.querySelector('#j-add').addEventListener('click', () => { steps.push({ action: 'click', selector: '', value: '' }); paintSteps(); });
  root.querySelector('#j-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = root.querySelector('#j-error');
    err.textContent = '';
    const url = String(f.get('url') || '').trim();
    if (!/^https?:\/\//i.test(url)) { err.textContent = 'Enter the full address of the start page.'; return; }
    const clean = steps.filter((s) => s.selector.trim());
    if (!clean.length) { err.textContent = 'Add at least one step with a selector.'; return; }
    const [w, h] = String(f.get('viewport')).split('x').map(Number);
    const button = e.target.querySelector('[type=submit]');
    button.disabled = true;
    try {
      const project = await ensureProject(url);
      const run = await api('/api/v3/runs', { method: 'POST', body: { projectId: project.id, type: 'web', browser: f.get('browser'), viewport: { width: w, height: h }, steps: clean.map((s) => ({ action: s.action, selector: s.selector.trim(), ...(s.value ? { value: s.value } : {}) })) } });
      current = await waitForRun(run.id, (r) => { root.querySelector('#j-result').innerHTML = resultPanel(r); });
      toast(current.status === 'passed' ? 'Journey passed.' : 'Journey finished with problems.', current.status === 'passed' ? 'good' : 'bad');
      paintHistory();
    } catch (ex) { err.textContent = ex.message; }
    button.disabled = false;
  });
  paintSteps();
  // A browser this copy does not carry is shown, but cannot be chosen.
  api('/api/v3/browsers').then(({ installed }) => {
    for (const o of root.querySelectorAll('#j-form [name=browser] option')) if (!installed.includes(o.value)) { o.disabled = true; o.textContent += ' · not in this copy'; }
  }).catch(() => {});
  paintHistory().catch(() => { root.querySelector('#j-history').innerHTML = '<p class="muted">History is unavailable.</p>'; });
  return null;
}

// ── API tests ──────────────────────────────────────────────────────────────
export async function apiTests(root, _params, { setCrumbs }) {
  setCrumbs(['Tools', 'API tests']);
  root.innerHTML = `
    <div style="margin-bottom:20px"><h1 class="title">API tests</h1>
      <p class="lede">Call an endpoint, check the status and the response, and keep the result. Useful for the health and search endpoints behind a website.</p></div>
    <div class="grid cols-2" style="align-items:start">
      <form class="panel pad stack" id="a-form" novalidate>
        <div class="row" style="gap:10px">
          <select class="input" name="method" style="width:120px" aria-label="Method">${['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((m) => `<option>${m}</option>`).join('')}</select>
          <input class="input mono" name="url" type="url" required placeholder="https://example.com/api/health" aria-label="Request address">
        </div>
        <div class="grid cols-2" style="gap:12px">
          <label class="field"><span>Expected status</span><input class="input" name="status" type="number" min="100" max="599" placeholder="200"></label>
          <label class="field"><span>Response must contain</span><input class="input" name="bodyIncludes" placeholder="optional text"></label>
        </div>
        <label class="field"><span>Headers (JSON)</span><textarea class="input" name="headers" rows="3">{}</textarea></label>
        <label class="field"><span>Body</span><textarea class="input" name="body" rows="4" placeholder="Optional — sent with POST, PUT and PATCH"></textarea></label>
        <p class="muted" style="margin:0;font-size:12.5px">Header values that look like secrets (Authorization, cookies, tokens) are removed before anything is saved.</p>
        <p class="form-error" id="a-error" role="alert"></p>
        <button class="btn primary" type="submit">${icon('play')}Send and check</button>
      </form>
      <section class="panel pad"><div class="panel-head"><h2>Response</h2></div><div id="a-result"><p class="muted" style="margin:0">Send a request to see the status, the checks and the body.</p></div></section>
    </div>
    <section class="panel pad" style="margin-top:22px"><div class="panel-head"><h2>History</h2></div><div id="a-history"></div></section>`;

  const showRun = async (run) => {
    const box = root.querySelector('#a-result');
    box.innerHTML = resultPanel(run);
    const report = (run.artifacts || []).find((a) => a.kind === 'report');
    if (!report || ['queued', 'running'].includes(run.status)) return;
    try {
      const [r] = await api(report.url);
      if (!r) return;
      box.insertAdjacentHTML('beforeend', `<div class="counters" style="margin-top:12px"><div class="counter"><div class="n" style="color:var(--${r.status >= 400 || r.error ? 'bad' : 'good'})">${esc(r.status || 'ERR')}</div><div class="l">HTTP status</div></div><div class="counter"><div class="n">${(r.checks || []).filter((c) => c.passed).length}/${(r.checks || []).length}</div><div class="l">checks passed</div></div></div>
        ${r.error ? `<p style="color:var(--bad)">${esc(r.error)}</p>` : ''}
        ${r.body && r.body !== '[REDACTED]' ? `<pre class="console" style="height:auto;max-height:280px;margin-top:12px">${esc(r.body.slice(0, 4000))}</pre>` : '<p class="muted" style="font-size:12.5px;margin:12px 0 0">The response body is checked but not stored, so it can never leak secrets into saved results.</p>'}
        ${(r.checks || []).length ? `<div class="stack" style="gap:6px;margin-top:12px">${r.checks.map((c) => `<div class="row"><span class="badge ${c.passed ? 'good' : 'bad'}">${c.passed ? 'pass' : 'fail'}</span><span>${esc({ status: 'Status code', bodyIncludes: 'Response contains the text', 'HTTP success': 'Request succeeded' }[c.name] || c.name)}</span></div>`).join('')}</div>` : ''}`);
    } catch (_) { /* the summary above still stands */ }
  };
  const paintHistory = async () => {
    const [runs, projects] = await Promise.all([api('/api/v3/runs'), api('/api/v3/projects')]);
    root.querySelector('#a-history').innerHTML = historyTable(runs.filter((r) => r.type === 'api').slice(0, 15), projects);
    root.querySelectorAll('#a-history [data-run]').forEach((row) => row.addEventListener('click', async () => showRun(await api(`/api/v3/runs/${row.dataset.run}`))));
  };
  root.querySelector('#a-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = root.querySelector('#a-error');
    err.textContent = '';
    const url = String(f.get('url') || '').trim();
    if (!/^https?:\/\//i.test(url)) { err.textContent = 'Enter a full address starting with https://.'; return; }
    let headers = {};
    try { headers = JSON.parse(String(f.get('headers') || '{}') || '{}'); } catch (_) { err.textContent = 'Headers must be valid JSON, for example {"Accept": "application/json"}.'; return; }
    const assertions = {};
    if (f.get('status')) assertions.status = Number(f.get('status'));
    if (f.get('bodyIncludes')) assertions.bodyIncludes = String(f.get('bodyIncludes'));
    const button = e.target.querySelector('[type=submit]');
    button.disabled = true;
    try {
      const project = await ensureProject(new URL(url).origin + '/');
      const method = String(f.get('method'));
      const run = await api('/api/v3/runs', { method: 'POST', body: { projectId: project.id, type: 'api', collection: { requests: [{ name: `${method} ${new URL(url).pathname}`, url, method, headers, assertions, ...(['GET', 'HEAD'].includes(method) || !f.get('body') ? {} : { body: String(f.get('body')) }) }] } } });
      const done = await waitForRun(run.id, (r) => { root.querySelector('#a-result').innerHTML = resultPanel(r); });
      await showRun(done);
      paintHistory();
    } catch (ex) { err.textContent = ex.message; }
    button.disabled = false;
  });
  paintHistory().catch(() => { root.querySelector('#a-history').innerHTML = '<p class="muted">History is unavailable.</p>'; });
  return null;
}
