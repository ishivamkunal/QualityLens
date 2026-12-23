// Settings and the in-app guide.

import { api, esc, icon, toast, folderRow, bindFolder, motionPref, setMotionPref, askConfirm, edition, place, keys } from '../lib.js';

export async function settings(root, _params, { setCrumbs }) {
  setCrumbs(['Settings']);
  root.innerHTML = '<div class="panel skeleton" style="height:360px"></div>';
  const [health, ai, configs, engine, askState] = await Promise.all([
    api('/health').catch(() => ({})),
    api('/api/v3/ai/status').catch(() => ({})),
    api('/api/configs').catch(() => []),
    api('/api/engine').catch(() => null),
    api('/api/ask/status').catch(() => ({ enabled: false })),
  ]);
  // One shape for every setting: what it is on the left, its value or control
  // on the right, a hairline between.
  const row = (title, body, side = '') => `<div class="set-row"><div><h3>${title}</h3>${body ? `<p>${body}</p>` : ''}</div><div class="set-side">${side}</div></div>`;
  const section = (title, lede, body, id = '') => `<section class="set-section"${id ? ` id="${id}"` : ''}><header><h2>${title}</h2>${lede ? `<p>${lede}</p>` : ''}</header><div>${body}</div></section>`;
  const state = (on, yes, no) => `<span class="badge ${on ? 'good' : 'muted'}">${on ? yes : no}</span>`;
  const aiOn = !!(ai.available || ai.connected);
  root.innerHTML = `
    <div class="page-head"><div><h1>Settings</h1><p>QualityLens ${esc(health.version || '')}${edition.server ? ' on your server' : ', running on this computer'}.</p></div></div>
    <div class="settings">
      ${section('Results and privacy', edition.server ? 'Kept on the server, in your workspace.' : 'Nothing is uploaded.', `
        ${row('Where checks run', edition.server ? 'On your QualityLens server, in a real Chromium browser. Only public websites can be reached unless the administrator allows more.' : 'On this computer, in a real Chromium browser.')}
        ${row('Where results are kept', edition.server ? 'Only people in this workspace can open them.' : 'Each website has its own folder, with one folder per run holding its screenshots, reports and evidence. Updating or uninstalling QualityLens leaves them alone.')}
        ${folderRow('', '', 'Results')}
        ${row('Site passwords', 'Sign-in details for the websites you test are used for one run and never written to disk.', `<span class="badge good">${icon('shield', 'style="width:12px;height:12px"')}Not stored</span>`)}`)}
      ${section('Appearance', '', row('Motion', 'Reduced keeps every change visible but swaps movement for short fades.', `<div class="segmented" role="group" aria-label="Motion">${[['system', 'Follow system'], ['reduced', 'Reduced'], ['full', 'Full']].map(([v, l]) => `<button type="button" data-motion-pref="${v}" aria-pressed="${motionPref() === v}">${l}</button>`).join('')}</div>`))}
      ${section('Saved setups', 'Pages, checks and sign-in steps you can run again or schedule.', `<div id="s-configs">${configs.length ? configs.map((c) => `<div class="set-row" data-config="${esc(c.slug)}"><div><h3>${esc(c.name || c.slug)}</h3></div>
          <div class="set-side"><a class="btn sm" href="#/launch?setup=${encodeURIComponent(c.slug)}">Open</a><button class="btn sm ghost" data-delete="${esc(c.slug)}" aria-label="Delete ${esc(c.name || c.slug)}">${icon('trash')}</button></div></div>`).join('') : row('None yet', 'Use <strong>Save setup</strong> on New scan to keep a website’s pages, checks and access steps.', '<a class="btn sm" href="#/launch">New scan</a>')}</div>`)}
      ${section('Tickets', '', `<form id="ticket-form" class="set-row"><div><h3><label for="ticket-repo">GitHub repository</label></h3><p>“Open GitHub issue” opens a prefilled page there; you review and submit it. For Jira, Linear and others, use “Copy as ticket”.</p></div>
        <div class="set-side set-field"><input class="input" id="ticket-repo" placeholder="https://github.com/your-org/your-repo"><button class="btn" type="submit">Save</button></div></form>`)}
      ${edition.server ? '' : section('Local AI', 'Optional. Every check works without it.', `
        ${row('Summaries', esc(ai.message || ai.reason || 'Set QL_AI_ENDPOINT to a model server on this computer to enable summaries.'), state(aiOn, 'Connected', 'Off'))}
        ${row('Ask your runs', askState.enabled ? `Questions ending with “?” in the search box (${keys('K')}) are answered by your local model from your run results. Answers can be wrong: check the linked issues.` : 'Experimental. Run a model server such as Ollama and start QualityLens with <span class="mono">QL_ASK=1</span>.', state(askState.enabled, 'On', 'Off'))}`)}
      ${section('Engines', 'What does the work.', engine ? `
        ${row('Native engine', engine.native.available ? 'Written in Rust. Same results as the JavaScript engine, faster and with bounded memory.' : 'Not installed. Everything except page discovery works without it, more slowly.', `${state(engine.native.available, esc(engine.native.version || 'Installed'), 'Not installed')}${engine.native.checksum === 'verified' ? '<span class="badge good">Checksum verified</span>' : ''}`)}
        ${engine.native.error ? `<p class="form-error" role="alert">${esc(engine.native.error)}</p>` : ''}
        <dl class="set-list">${Object.entries({ visualDiff: 'Visual comparison', links: 'Link checking', crawl: 'Page discovery', browser: 'Browser checks', lighthouse: 'Performance audit', evidence: 'Run evidence' }).map(([k, l]) => `<div><dt>${l}</dt><dd>${esc(engine.engines[k])}</dd></div>`).join('')}</dl>` : '<p class="muted">Engine status is unavailable.</p>')}
      ${edition.server ? '' : section('Use it in CI', 'From a checkout of the QualityLens repository.', `
        <p class="muted" style="margin:14px 0 12px;max-width:68ch">Each command works on the folder of a finished run and can fail a build. Every run page also offers the same files as downloads.</p>
        <pre class="console" style="height:auto">node cli.js gate &lt;run&gt;                          # exit 1 if a quality budget is broken
node cli.js export &lt;run&gt; --format junit         # test results for any CI server
node cli.js export &lt;run&gt; --format sarif         # GitHub code scanning, Azure DevOps
node cli.js pr-comment &lt;run&gt; --out comment.md   # summary for a pull request
qlens verify &lt;run&gt;                              # exit 1 if a file was changed later</pre>`)}
    </div>`;
  bindFolder(root);
  root.querySelectorAll('[data-motion-pref]').forEach((b) => b.addEventListener('click', () => {
    setMotionPref(b.dataset.motionPref);
    root.querySelectorAll('[data-motion-pref]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    toast(b.dataset.motionPref === 'reduced' ? 'Motion reduced: changes now fade instead of moving.' : b.dataset.motionPref === 'full' ? 'Full motion on.' : 'Motion follows your system setting.', 'good');
  }));
  root.querySelectorAll('[data-delete]').forEach((b) => b.addEventListener('click', async () => {
    if (!await askConfirm('Delete this saved setup?', 'Only the setup is deleted. Its runs and results are kept.', 'Delete setup', { danger: true })) return;
    try { await api(`/api/configs/${encodeURIComponent(b.dataset.delete)}`, { method: 'DELETE' }); b.closest('[data-config]').remove(); toast('Setup deleted.', ''); }
    catch (e) { toast(e.message, 'bad'); }
  }));
  const repo = root.querySelector('#ticket-repo');
  if (repo) {
    try { repo.value = localStorage.getItem('ql.ticketRepo') || ''; } catch (_) { /* storage blocked */ }
    root.querySelector('#ticket-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = repo.value.trim().replace(/\/$/, '');
      if (v && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(v)) { toast('Use the repository address, like https://github.com/org/repo', 'bad'); return; }
      try { localStorage.setItem('ql.ticketRepo', v); toast(v ? 'Issues can now open a prefilled GitHub issue.' : 'GitHub link turned off.', 'good'); } catch (_) { toast('This browser blocks local storage.', 'bad'); }
    });
  }
  return null;
}

const GUIDE = [
  ['rocket', 'New scan', '#/launch', 'Paste the pages to check (example.com is enough), or paste the home page and press Discover to find the rest. Choose how thorough to be, then launch. Cookie banners, confirmation gates and sign-in are set up under Sign-in and cookie banners.'],
  ['pulse', 'Watch it run', '#/live', 'A running scan shows its progress page by page. Open it from the status chip in the top bar or the banner on Overview. Pause updates freezes the screen while you read; the scan keeps going. Stop ends the whole run and keeps what finished.'],
  ['list', 'Read the results', '#/runs', `Every run has one page with tabs: Summary (score, checks, screenshots, files), Issues (every problem, worst first, each with what to do about it; Ignore and Accept can be undone with ${keys('Z')}), Visual changes, Accessibility and Links.`],
  ['radar', 'Overview', '#/', 'Every website you check, the ones that need attention first, with the latest result, score and trend. Click a website to open its latest issues.'],
  ['clock', 'Runs', '#/runs', 'The full history. History on a run page shows that site’s scores over time and its quality budgets.'],
  ['bell', 'Monitors', '#/monitors', 'Run a saved setup on a schedule and get an alert when something breaks.'],
  ['journey', 'Browser journeys', '#/journeys', 'Script a user flow — click, type, check — and replay it with a video and trace.'],
  ['api', 'API tests', '#/api', 'Call an endpoint and check its status and response.'],
];

export async function help(root, _params, { setCrumbs }) {
  setCrumbs(['How it works']);
  root.innerHTML = `
    <div style="margin-bottom:22px"><h1 class="title">How it works</h1>
      <p class="lede">Most work is three steps: start a <strong>New scan</strong>, watch it run, then read the run's <strong>Issues</strong> tab. Press <kbd>${keys('K')}</kbd> anywhere to jump to a site, run or issue.</p></div>
    <div class="engines" style="grid-template-columns:repeat(auto-fill,minmax(280px,1fr))">
      ${GUIDE.map(([ic, name, href, text], i) => `<a class="engine" href="${href}" style="text-decoration:none">
        <div class="row"><div class="ico" style="color:var(--cyan)">${icon(ic)}</div><div class="name">${i < 3 ? `<span class="mono muted">${i + 1}.</span> ` : ''}${esc(name)}</div></div>
        <div class="muted" style="font-size:13px">${esc(text)}</div></a>`).join('')}
    </div>
    <section class="panel pad" style="margin-top:22px">
      <div class="panel-head"><h2>Where your results are saved</h2></div>
      <p class="muted" style="margin:0 0 12px;max-width:72ch">${edition.server ? 'Results are kept on your QualityLens server, in your workspace. Only people in this workspace can open them. To give a result to someone else, send them the evidence pack.' : "Everything stays on this computer. Each website gets a folder, with one folder per run inside it holding that run's screenshots, reports and proof file. Uninstalling or updating QualityLens leaves them alone."}</p>
      ${folderRow('', '', 'Results')}
      <div class="grid cols-2" style="gap:10px 28px;font-size:13.5px;margin-top:14px">
        <div><strong>Evidence pack</strong> <span class="muted">— one HTML file per run with the score, issues and screenshots. Send it to a client or attach it to a ticket; it opens in any browser.</span></div>
        <div><strong>Report for each check</strong> <span class="muted">— the full detail behind each check (every link, every error), for when a developer needs more than the issues.</span></div>
      </div>
    </section>
    <section class="panel pad" style="margin-top:22px">
      <div class="panel-head"><h2>What each check finds</h2></div>
      <div class="grid cols-2" style="gap:10px 28px;font-size:13.5px">
        <div><strong>Page health</strong> <span class="muted">— the page loads, has a heading and content, and how fast.</span></div>
        <div><strong>Links</strong> <span class="muted">— dead links, and links to staging, test or preview sites.</span></div>
        <div><strong>Images</strong> <span class="muted">— broken images, soft 404s and missing alt text.</span></div>
        <div><strong>Browser errors</strong> <span class="muted">— JavaScript exceptions and failed requests.</span></div>
        <div><strong>Accessibility</strong> <span class="muted">— WCAG 2.2 A/AA failures (axe-core).</span></div>
        <div><strong>Layout</strong> <span class="muted">— overlaps, clipped text, elements off screen.</span></div>
        <div><strong>Lighthouse</strong> <span class="muted">— performance, best practices, SEO and Core Web Vitals.</span></div>
        <div><strong>Visual</strong> <span class="muted">— pixel changes against a saved baseline or another website.</span></div>
      </div>
    </section>
    <section class="panel pad" style="margin-top:22px">
      <div class="panel-head"><h2>How the quality score works</h2></div>
      <p class="muted" style="margin:0 0 12px">The score summarises the checks that ran; it is a prioritisation aid, not a certification. Checks that did not run are left out rather than counted as perfect, and the raw findings always stay one click away.</p>
      <table class="runs-table"><thead><tr><th>Check</th><th>Weight</th><th>Score for that check</th></tr></thead><tbody>
        <tr><td>Page health</td><td class="mono">3</td><td class="muted">healthy 100, needs review 65, down 0 — averaged over pages</td></tr>
        <tr><td>Links</td><td class="mono">2</td><td class="muted">100 − 500 × (broken + leaks) ÷ links − 100 × blocked ÷ links</td></tr>
        <tr><td>Browser errors</td><td class="mono">2</td><td class="muted">100 − (15 per blocking error + 3 per console.error) ÷ page × screen</td></tr>
        <tr><td>Accessibility</td><td class="mono">2</td><td class="muted">100 − (12 critical, 7 serious, 3 moderate, 1 minor per rule per page) ÷ pages</td></tr>
        <tr><td>Lighthouse</td><td class="mono">2</td><td class="muted">mean of category averages × share of pages audited</td></tr>
        <tr><td>Visual</td><td class="mono">2</td><td class="muted">share of screenshots that passed</td></tr>
        <tr><td>Images</td><td class="mono">1.5</td><td class="muted">100 − 500 × broken ÷ images − 60 × missing alt ÷ images</td></tr>
        <tr><td>Layout</td><td class="mono">1</td><td class="muted">100 − (12 critical, 6 high, 2 medium, 0.5 low issues) ÷ page × screen</td></tr>
      </tbody></table>
      <p class="muted" style="font-size:12.5px;margin:12px 0 0">Each check is clamped to 0–100; the overall score is their weighted mean. 90+ Excellent, 75+ Good, 50+ Needs work, below 50 Critical.</p>
    </section>`;
  bindFolder(root);
  return null;
}
