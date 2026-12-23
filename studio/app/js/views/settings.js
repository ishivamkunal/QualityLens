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
  const row = (title, body, side) => `<div class="row wrap" style="justify-content:space-between;padding:14px 0;border-top:1px solid var(--line);gap:16px">
    <div style="max-width:62ch"><strong>${title}</strong><div class="muted" style="font-size:13px">${body}</div></div><div>${side}</div></div>`;
  root.innerHTML = `
    <div style="margin-bottom:20px"><h1 class="title">Settings</h1></div>
    <div class="grid cols-2" style="align-items:start">
      <section class="panel pad">
        <div class="panel-head"><h2>Saved setups</h2><div class="grow"></div><a class="btn sm" href="#/launch">${icon('rocket')}New scan</a></div>
        <div id="s-configs">${configs.length ? configs.map((c) => `<div class="row" style="justify-content:space-between;padding:10px 0;border-top:1px solid var(--line)" data-config="${esc(c.slug)}">
          <span><strong>${esc(c.name || c.slug)}</strong> <span class="muted mono" style="font-size:12px">${esc(c.slug)}</span></span>
          <span class="row" style="gap:6px"><a class="btn sm" href="#/launch?setup=${encodeURIComponent(c.slug)}">Open</a><button class="btn sm ghost" data-delete="${esc(c.slug)}" aria-label="Delete ${esc(c.name || c.slug)}">${icon('trash')}</button></span></div>`).join('') : '<p class="muted" style="margin:0">No saved setups. Use <strong>Save</strong> on New scan to keep a website\'s pages, checks and access steps.</p>'}</div>
      </section>
      <section class="panel pad">
        <div class="panel-head"><h2>Instance</h2></div>
        ${row('Version', 'QualityLens', `<span class="badge info">${esc(health.version || '3.x')}</span>`)}
        ${row('Where checks run', edition.server ? 'On your QualityLens server, in a real Chromium browser. Only public websites can be reached unless the administrator allows more.' : 'On this computer, in a real Chromium browser (browser journeys can also use Firefox and WebKit). Nothing is uploaded.', `<span class="badge good">${esc(health.mode || 'local')}</span>`)}
        <div style="padding:14px 0 4px;border-top:1px solid var(--line)"><strong>Where results are kept</strong><div class="muted" style="font-size:13px;max-width:62ch">${edition.server ? 'On the server, in your workspace. Only people in this workspace can open them.' : 'Each website has its own folder, with one folder per run inside it, holding the screenshots, reports and evidence. Uninstalling or updating QualityLens leaves these folders alone.'}</div></div>
        ${folderRow('', '', 'Results')}
        ${row('Motion', 'How much the interface moves. Reduced keeps every change visible but swaps movement for short fades. Follow system uses your computer’s reduce-motion setting.', `<div class="segmented" role="group" aria-label="Motion">${[['system', 'Follow system'], ['reduced', 'Reduced'], ['full', 'Full']].map(([v, l]) => `<button type="button" data-motion-pref="${v}" aria-pressed="${motionPref() === v}">${l}</button>`).join('')}</div>`)}
        ${row('Passwords', 'Site passwords and sign-in details are used for one run and never written to disk.', `<span class="badge good">${icon('shield', 'style="width:12px;height:12px"')}Not stored</span>`)}
        ${row('AI summaries (optional)', esc(ai.message || ai.reason || 'Set QL_AI_ENDPOINT to a local model server to enable summaries. Every check works without it.'), `<span class="badge ${ai.available || ai.connected ? 'good' : 'muted'}">${ai.available || ai.connected ? 'Connected' : 'Off'}</span>`)}
        ${row('Ask your runs (experimental)', askState.enabled ? `Questions ending with “?” in the search box (${keys('K')}) are answered by your local model from your run results. Answers can be wrong: check the linked issues.` : 'Off by default. To try it, run a local model server (for example Ollama) and start QualityLens with <span class="mono">QL_ASK=1</span>.', `<span class="badge ${askState.enabled ? 'good' : 'muted'}">${askState.enabled ? 'On' : 'Off'}</span>`)}
      </section>
      <section class="panel pad" style="grid-column:1/-1">
        <div class="panel-head"><h2>Tickets</h2></div>
        <form id="ticket-form" class="row wrap" style="gap:10px;align-items:end">
          <label class="field" style="flex:1;min-width:260px"><span>GitHub repository for “Open GitHub issue”</span><input class="input" id="ticket-repo" placeholder="https://github.com/your-org/your-repo"></label>
          <button class="btn" type="submit">Save</button>
        </form>
        <p class="muted" style="font-size:12.5px;margin:8px 0 0">Kept in this browser only. QualityLens opens a prefilled new-issue page; you review and submit it yourself. “Copy as ticket” works for Jira, Linear and anything else.</p>
      </section>
      <section class="panel pad" style="grid-column:1/-1">
        <div class="panel-head"><h2>Engines</h2><div class="grow"></div>${engine ? `<span class="badge ${engine.native.available ? 'good' : 'muted'}">${engine.native.available ? esc(engine.native.version || 'native engine') : 'Native engine not built'}</span>${engine.native.checksum === 'verified' ? '<span class="badge good" style="margin-left:6px">Checksum verified</span>' : ''}` : ''}</div>
        ${engine ? `<div class="grid cols-2" style="gap:6px 28px">${Object.entries({ visualDiff: 'Visual comparison', links: 'Link checking', crawl: 'Page discovery', browser: 'Browser checks', lighthouse: 'Performance audit', evidence: 'Run evidence' }).map(([k, l]) => `<div class="row" style="justify-content:space-between;border-top:1px solid var(--line);padding:9px 0"><span>${l}</span><span class="muted">${esc(engine.engines[k])}</span></div>`).join('')}</div>
        <p class="muted" style="font-size:12.5px;margin:12px 0 0">${engine.native.available ? 'The Rust engine produces the same results as the JavaScript engine, faster and with bounded memory. Set QL_NATIVE=off to compare.' : 'Install the Rust engine with <span class="mono">npm run native:install</span> to enable page discovery and faster checks. Everything else works without it.'}${engine.native.error ? ` <span style="color:var(--bad)">${esc(engine.native.error)}</span>` : ''}</p>` : '<p class="muted">Engine status is unavailable.</p>'}
      </section>
      <section class="panel pad" style="grid-column:1/-1">
        <div class="panel-head"><h2>Automate it (CI)</h2></div>
        <p class="muted" style="margin:0 0 12px">After a run has been set up once in the app, each check can run from the command line and fails the build when it finds problems.</p>
        <pre class="console" style="height:auto">qlens crawl https://example.com --max-pages 200   # discover pages (Rust)
node cli.js scan      # visit every page and screen once
node cli.js links     # broken links and leaks      (exit 1 on problems)
node cli.js images    # broken images               (exit 1 on problems)
node cli.js console   # browser errors              (exit 1 on problems)
node cli.js a11y      # WCAG accessibility          (exit 1 on serious issues)
node cli.js health    # pages up and sane           (exit 1 if a page is down)
node cli.js audit     # Lighthouse                  (exit 1 on issues)
qlens verify backstop_data/projects/&lt;site&gt;/runs/&lt;run&gt;   # evidence untouched (exit 1 if changed)</pre>
      </section>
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
  ['rocket', 'New scan', '#/launch', 'Paste the pages to check (example.com is enough), or paste the home page and press Discover to find the rest. Choose the checks and screen sizes, then launch. Cookie banners, confirmation gates and sign-in are set up under Access.'],
  ['pulse', 'Watch it run', '#/live', 'A running scan shows its progress page by page. Open it from the status chip in the top bar or the banner on Overview. Pause updates freezes the screen while you read; the scan keeps going. Stop ends the whole run and keeps what finished.'],
  ['list', 'Read the results', '#/runs', `Every run has one page with tabs: Summary (score, checks, screenshots, files), Issues (every problem, worst first, each with what to do about it; Ignore and Accept can be undone with ${keys('Z')}), Visual changes, Accessibility and Links.`],
  ['radar', 'Overview', '#/', 'Every website you check, the ones that need attention first, with the latest result, score and trend. Click a website to open its latest issues.'],
  ['clock', 'Runs', '#/runs', 'The full history. History on a run page shows that site’s scores over time and its quality budgets.'],
  ['bell', 'Monitors', '#/monitors', 'Run a saved setup on a schedule and get an alert when something breaks.'],
  ['journey', 'Browser journeys', '#/journeys', 'Script a user flow — click, type, check — and replay it in Chromium, Firefox or WebKit with a video and trace.'],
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
