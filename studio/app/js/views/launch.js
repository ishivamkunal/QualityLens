// Launch: describe a scan, see what it will cost, start it.

import { api, esc, icon, toast, when, ENGINES, live, place, keys, askConfirm, askText, canEdit } from '../lib.js';
import { withScheme, withSchemes, siteNameOf, isPrivateAddress, DEPTHS, depthOf, withDepth } from '../pure.js';

const DRAFT_KEY = 'qualitylens.launch.draft.v1';
const CHECKS = [
  ['checkHealth', 'health', 4], ['checkLinks', 'links', 3], ['checkImages', 'images', 2], ['checkConsole', 'console', 1],
  ['checkA11y', 'a11y', 2], ['checkLayout', 'layout', 3], ['runAudit', 'audit', 25], ['checkVisual', 'visual', 7],
];
const SCREENS = [
  ['desktop', 'Desktop', '1440 × 1015', 'monitor'],
  ['iPad', 'Tablet', '768 × 1024', 'tablet'],
  ['phone', 'Phone', '390 × 844', 'phone'],
];
const PROFILES = [
  ['custom', 'Standard — steps per site below'],
  ['cookie-banner', 'Cookie banner sites'],
  ['access-gate', 'Confirmation gate sites (no delay)'],
  ['minimal', 'Static sites, no pop-ups'],
];

/** Seconds a run should take by the plan alone, before calibration. */
function estimate(pages, screens, checks, conc, cross, auditRuns) {
  const targets = pages * screens;
  const scan = [...checks].some((k) => !['audit', 'visual'].includes(k)) ? (targets * 6) / conc : 0;
  const visual = checks.has('visual') ? (targets * 7 * (cross ? 2 : 1)) / 2 : 0;
  const audit = checks.has('audit') ? pages * 25 * auditRuns : 0;
  // Starting the browsers, writing the reports and sealing the run take about
  // 20 s whatever the size; a first run measured 38 s for one page on two screens.
  return scan + visual + audit + 20;
}


/**
 * How much slower or faster this computer runs than the plan-only estimate:
 * the median ratio of actual to estimated time over recent finished runs.
 */
function calibrate(runs) {
  const ratios = runs
    .filter((r) => r.durationMs > 0 && r.pages > 0 && r.outcome !== 'failed' && r.outcome !== 'stopped')
    .slice(0, 20)
    .map((r) => {
      const checks = new Set(Object.entries(r.checks || {}).filter(([, on]) => on).map(([k]) => k));
      return r.durationMs / 1000 / estimate(r.pages, Math.max(1, (r.viewports || []).length), checks, 3, false, 1);
    })
    .filter((x) => Number.isFinite(x) && x > 0)
    .sort((a, b) => a - b);
  if (ratios.length < 3) return { speed: 1, n: 0 };
  return { speed: Math.min(6, Math.max(0.3, ratios[Math.floor(ratios.length / 2)])), n: ratios.length };
}

function defaults() {
  return {
    siteName: '', urlsRaw: '', testBaseUrl: '', compareMode: 'baseline', action: 'reference-and-test', template: 'custom',
    checkHealth: true, checkLinks: true, checkImages: true, checkConsole: true, checkA11y: true, checkLayout: false, runAudit: false, checkVisual: false,
    viewportLabels: ['desktop', 'phone'], devicePresets: [], networkProfile: 'none', auditFormFactor: 'desktop',
    advancedSettings: { auditRuns: 1 }, concurrency: 3, delay: undefined, linkLeakHostsRaw: '',
    excludeExtensions: '.pdf, .png, .jpg, .jpeg, .webp, .svg, .gif, .mp4, .zip, .docx, .xlsx, .css, .js',
    customSelectors: { stickyHideRaw: '', cookieConsentRaw: '', gateConfirmRaw: '' },
    siteGroups: [],
  };
}

export async function render(root, params, { setCrumbs }) {
  setCrumbs(['New scan']);
  if (!canEdit()) {
    root.innerHTML = '<section class="panel pad empty"><h1 style="font-size:22px">You can look, not scan</h1><p>Your account has the Viewer role. Ask an administrator of this workspace to make you a Member to start scans.</p></section>';
    return null;
  }
  let form = defaults();
  // A quick start (?url=…&go=1) begins from the standard scan, not from
  // whatever was left in the form last time.
  const quick = (params && params.query && params.query.get('url')) || '';
  if (quick) {
    form = withDepth(form, 'standard');
    // Used once: Back or a reload shows the form, it does not scan again.
    history.replaceState(null, '', '#/launch');
  } else try { form = { ...form, ...(JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null') || {}) }; } catch (_) { /* fresh */ }
  let loadedSlug = form.configSlug || '';
  const groups = new Map((form.siteGroups || []).map((g) => [g.key, g]));
  const creds = {};
  const shield = { source: { on: false, user: '', pass: '' }, target: { on: false, user: '', pass: '' } };

  const [components, catalog, configs, devicesRes, pastRuns] = await Promise.all([
    api('/api/gate-components').catch(() => []),
    api('/api/catalog').catch(() => ({ sites: {} })),
    api('/api/configs').catch(() => []),
    api('/api/device-presets').catch(() => ({ devices: [] })),
    api('/api/runs').catch(() => []),
  ]);
  const { speed, n: speedRuns } = calibrate(pastRuns);
  const devices = (devicesRes.devices || []).map((d) => d.name || d).filter(Boolean).slice(0, 12);
  const valueKeys = components.filter((c) => c.type === 'select' || c.type === 'text').map((c) => c.key);

  const urls = () => form.urlsRaw.split('\n').map((s) => withScheme(s)).filter(Boolean);
  // The name an unnamed scan gets: the first page's domain, as the server does.
  const derivedName = () => siteNameOf(urls()[0] || '');
  const visualCross = () => form.checkVisual && form.compareMode === 'cross-env';

  root.innerHTML = `
    <div class="row wrap" style="justify-content:space-between;margin-bottom:22px">
      <div><h1 class="title">New scan</h1>
        <p class="lede">Add the pages, choose how thorough to be, and launch. Everything runs in a real browser on ${place()}.</p></div>
      <div class="row wrap">
        <select class="input" id="setup-select" aria-label="Saved setups" style="width:220px"${configs.length ? '' : ' hidden'}>
          <option value="">Saved setups…</option>${configs.map((c) => `<option value="${esc(c.slug)}">${esc(c.name || c.slug)}</option>`).join('')}
        </select>
        <button class="btn ghost" id="delete-setup" aria-label="Delete the selected setup" title="Delete the selected setup" hidden>${icon('trash')}</button>
        <button class="btn" id="save-setup" title="Keep these pages, checks and access steps to use again or to schedule">${icon('save')}Save setup</button>
      </div>
    </div>
    <div class="launch-grid">
      <form class="stack" id="launch-form" novalidate style="gap:22px">
        <section class="panel pad">
          <div class="step"><span class="n">01</span><h2>Pages</h2></div>
          <p class="step-lede">One address per line. For a whole website, enter its home page and press <strong>Discover</strong>.</p>
          <label class="field"><span class="sr-only">Pages to check</span>
            <textarea class="input" id="urlsRaw" rows="5" placeholder="example.com&#10;example.com/pricing" aria-describedby="url-hint"></textarea></label>
          <p class="muted" id="url-hint" style="margin:8px 0 0;font-size:12.5px"></p>
          <div class="where-extra">
            <div class="field"><span>Find more pages</span>
              <div class="row"><input class="input" id="sitemap-url" placeholder="Home page or sitemap.xml" aria-label="Website or sitemap address to find pages from" title="Leave empty to start from the first page above">
                <button class="btn" type="button" id="crawl-btn" title="Follow the site's links (up to 100 pages, 90 seconds)">${icon('graph')}Discover</button>
                <button class="btn ghost" type="button" id="sitemap-btn" title="Read the site's sitemap.xml">${icon('sitemap')}Sitemap</button></div></div>
            <label class="field"><span>Website name <span class="optional">optional</span></span><input class="input" id="siteName" placeholder="Named after the website" autocomplete="off"></label>
          </div>
        </section>

        <section class="panel pad">
          <div class="step"><span class="n">02</span><h2>How thorough</h2></div>
          <div class="depths" role="radiogroup" aria-label="How thorough">
            ${DEPTHS.map((d) => `<label class="depth"><input type="radio" name="depth" value="${d.id}"><span class="depth-name">${esc(d.name)}</span><span class="depth-about">${esc(d.about)}</span><span class="depth-time" data-time="${d.id}"></span></label>`).join('')}
          </div>
        </section>

        <details class="disclosure big" id="customise">
          <summary><span>Customise checks and screens</span><span class="disclosure-note" id="customise-note"></span></summary>
          <div class="body">
          <h3 class="sub-h">Checks</h3>
          <div class="checks-grid">
            ${CHECKS.map(([id, key]) => `
              <label class="check-card">
                <input type="checkbox" id="${id}">
                <div class="top"><div class="ico">${icon(ENGINES[key].icon)}</div><div class="tick">${icon('check')}</div></div>
                <h3>${esc(ENGINES[key].name)}</h3>
                <p>${esc(ENGINES[key].desc)}</p>
              </label>`).join('')}
          </div>
          <div id="visual-options" style="margin-top:18px" hidden>
            <div class="row wrap" style="gap:18px">
              <div class="field"><span>Compare screenshots with</span>
                <div class="segmented" role="group" aria-label="Visual comparison mode">
                  <button type="button" data-mode="baseline">Saved baseline</button>
                  <button type="button" data-mode="cross-env">Another website</button>
                </div></div>
              <label class="field" id="action-field" style="min-width:280px"><span>Baseline</span>
                <select class="input" id="action">
                  <option value="reference-and-test">Create it if missing, then compare</option>
                  <option value="test">Compare with the existing baseline</option>
                  <option value="reference">Capture a new baseline only</option>
                </select></label>
              <label class="field" id="target-field" style="flex:1;min-width:260px" hidden><span>Compare against (base address)</span>
                <input class="input" id="testBaseUrl" placeholder="https://staging.example.com"></label>
            </div>
            <p class="muted" id="baseline-note" style="margin:10px 0 0;font-size:12.5px"></p>
          </div>
          <h3 class="sub-h">Screens</h3>
          <div class="chips" id="screens">
            ${SCREENS.map(([id, name, size, ic]) => `<button type="button" class="chip" data-vp="${id}"><span style="width:16px;height:16px;display:inline-flex">${icon(ic)}</span>${name}<span class="count">${size}</span></button>`).join('')}
          </div>
          ${devices.length ? `<details class="disclosure" style="margin-top:14px"><summary>Device emulation <span class="muted" style="font-weight:500">(touch, pixel density, user agent)</span></summary><div class="body"><div class="chips" id="devices">${devices.map((d) => `<button type="button" class="chip" data-device="${esc(d)}">${esc(d)}</button>`).join('')}</div></div></details>` : ''}
          </div>
        </details>

        <details class="disclosure big" id="access">
          <summary><span>Sign-in and cookie banners</span><span class="disclosure-note" id="access-note"></span></summary>
          <div class="body">
          <div id="gates"></div>
          <details class="disclosure" style="margin-top:14px">
            <summary>${icon('shield', 'style="width:16px;height:16px"')}Password-protected site (HTTP Basic / Shield)</summary>
            <div class="body stack">
              ${['source', 'target'].map((side) => `
                <div class="${side === 'target' ? 'target-only' : ''}">
                  <label class="row" style="gap:10px"><span class="switch"><input type="checkbox" data-shield="${side}"><i></i></span><span>${side === 'source' ? 'The checked website needs a password' : 'The comparison website needs a password'}</span></label>
                  <div class="grid cols-2" style="gap:10px;margin-top:10px" data-shield-fields="${side}" hidden>
                    <label class="field"><span>Username</span><input class="input" data-shield-user="${side}" autocomplete="off"></label>
                    <label class="field"><span>Password</span><input class="input" type="password" data-shield-pass="${side}" autocomplete="new-password"></label>
                  </div>
                </div>`).join('')}
              <p class="muted" style="margin:0;font-size:12.5px">Used for this run only. Passwords are never saved in setups or drafts.</p>
            </div>
          </details>
          <details class="disclosure" style="margin-top:10px">
            <summary>${icon('shield', 'style="width:16px;height:16px"')}Site headers (bot protection allowlist)</summary>
            <div class="body stack">
              <p class="muted" style="margin:0;font-size:13px">If your CDN or bot manager (Akamai, Cloudflare, Imperva) answers 403, ask its owner to allowlist QualityLens with a secret request header, then enter it here. One <span class="mono">Name: value</span> per line.</p>
              <label class="field"><span>Headers</span><textarea class="input mono" id="siteHeadersRaw" rows="3" spellcheck="false" autocomplete="off" placeholder="X-QA-Allow: your-secret-token"></textarea></label>
              <p class="muted" style="margin:0;font-size:12.5px">Sent only to the website's own addresses, never to third-party scripts or CDNs on the page. Used for this run only and never saved.</p>
            </div>
          </details>
          </div>
        </details>

        <details class="disclosure big" id="tuning">
          <summary><span>Fine-tuning</span><span class="disclosure-note">Speed, network, Lighthouse, certificates</span></summary>
          <div class="body grid cols-3" style="gap:14px">
            <label class="field"><span>Site profile</span><select class="input" id="template">${PROFILES.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></label>
            <label class="field"><span>Pages in parallel</span><input class="input" type="number" id="concurrency" min="1" max="8"></label>
            <label class="field"><span>Wait before preparing (ms)</span><input class="input" type="number" id="delay" min="0" step="250" placeholder="Profile default"></label>
            <label class="field"><span>Network</span><select class="input" id="networkProfile">
              <option value="none">Full speed</option><option value="4g">4G</option><option value="fast-3g">Fast 3G</option><option value="slow-3g">Slow 3G</option></select></label>
            <label class="field"><span>Lighthouse device</span><select class="input" id="auditFormFactor"><option value="desktop">Desktop</option><option value="mobile">Mobile (throttled)</option></select></label>
            <label class="field"><span>Screenshot comparison</span><select class="input" id="visualSensitivity">
              <option value="strict">Strict — baselines from this machine</option><option value="tolerant">Tolerant — baselines from another machine</option></select></label>
            <label class="field"><span>Lighthouse runs per page</span><select class="input" id="auditRuns"><option value="1">1 — fastest</option><option value="3">3 — median</option><option value="5">5 — median</option></select></label>
            <label class="field" style="grid-column:span 2"><span>Flag links to these hosts as leaks (one per line)</span><textarea class="input" id="linkLeakHostsRaw" rows="2" placeholder="staging.example.com&#10;uat"></textarea></label>
            <label class="field"><span>Hide before screenshots (CSS selectors)</span><textarea class="input" id="stickyHideRaw" rows="2" placeholder=".chat-widget"></textarea></label>
            <label class="row" style="gap:10px;grid-column:1/-1"><span class="switch"><input type="checkbox" id="strictTls"><i></i></span><span><strong>Strict certificates</strong><br><span class="muted" style="font-size:12.5px">Treat an invalid HTTPS certificate as a failure. Off by default so staging sites with self-signed certificates still work.</span></span></label>
            <label class="row" style="gap:10px;grid-column:1/-1"><span class="switch"><input type="checkbox" id="disableWebSecurity"><i></i></span><span><strong>Turn off same-origin protection</strong><br><span class="muted" style="font-size:12.5px">Only for a site whose entry gate needs cross-origin access. Leave off: pages under test then run with normal browser security.</span></span></label>
          </div>
        </details>
      </form>

      <aside class="panel summary-card" id="summary" aria-label="Scan summary">
        <p class="eyebrow">This scan</p>
        <p class="summary-empty">Add an address to see what the scan will do and how long it should take.</p>
        <div class="big" title="Each page is opened once for every screen size"><span id="sum-targets">0</span><span class="muted" id="sum-unit" style="font-size:16px;font-weight:600"> page views</span></div>
        <ul class="summary-list" id="sum-list"></ul>
        <p class="form-error" id="form-error" role="alert"></p>
        <button class="btn primary xl" style="width:100%" id="launch-btn">${icon('rocket')}Launch scan</button>
        <p class="muted" style="font-size:12px;margin:12px 0 0;text-align:center">${keys('Enter')} launches from anywhere on this page.</p>
      </aside>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const fields = ['siteName', 'urlsRaw', 'testBaseUrl', 'template', 'concurrency', 'networkProfile', 'auditFormFactor', 'linkLeakHostsRaw'];

  // ── Form → screen ───────────────────────────────────────────────────────
  const fill = () => {
    for (const id of fields) if ($('#' + id)) $('#' + id).value = form[id] ?? '';
    $('#delay').value = form.delay ?? '';
    $('#auditRuns').value = String((form.advancedSettings && form.advancedSettings.auditRuns) || 1);
    $('#stickyHideRaw').value = (form.customSelectors && form.customSelectors.stickyHideRaw) || '';
    $('#strictTls').checked = !!(form.advancedSettings && form.advancedSettings.strictTls);
    $('#visualSensitivity').value = (form.advancedSettings && form.advancedSettings.visualSensitivity) || 'strict';
    $('#disableWebSecurity').checked = !!(form.advancedSettings && form.advancedSettings.disableWebSecurity);
    $('#action').value = form.action === 'test' || form.action === 'reference' ? form.action : 'reference-and-test';
    for (const [id] of CHECKS) $('#' + id).checked = !!form[id];
    root.querySelectorAll('[data-vp]').forEach((c) => c.setAttribute('aria-pressed', String(form.viewportLabels.includes(c.dataset.vp))));
    root.querySelectorAll('[data-device]').forEach((c) => c.setAttribute('aria-pressed', String((form.devicePresets || []).includes(c.dataset.device))));
  };

  const saveDraft = () => {
    form.configSlug = loadedSlug;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...form, siteGroups: [...groups.values()] })); } catch (_) { /* ignore */ }
  };

  const sync = () => {
    $('#visual-options').hidden = !form.checkVisual;
    root.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === form.compareMode)));
    $('#target-field').hidden = !visualCross();
    $('#action-field').hidden = visualCross();
    root.querySelectorAll('.target-only').forEach((el) => { el.hidden = !visualCross(); });
    const depth = depthOf(form);
    root.querySelectorAll('[name="depth"]').forEach((r) => { r.checked = r.value === depth; });
    const checksOn = CHECKS.filter(([id]) => form[id]).length;
    const screensOn = form.viewportLabels.length + (form.devicePresets || []).length;
    $('#customise-note').textContent = `${depth === 'custom' ? 'Your own mix: ' : ''}${checksOn} check${checksOn === 1 ? '' : 's'}, ${screensOn} screen${screensOn === 1 ? '' : 's'}`;
    const signIns = [...groups.values()].filter((g) => g.login && g.login.enabled).length + (shield.source.on ? 1 : 0);
    $('#access-note').textContent = signIns ? 'Sign-in set up' : groups.size ? 'Cookie banners are accepted automatically' : 'Only if the site needs it';
    $('#delete-setup').hidden = !$('#setup-select').value;
    const list = urls();
    const invalid = list.filter((u) => { try { return !/^https?:$/.test(new URL(u).protocol); } catch (_) { return true; } });
    const sites = new Set(list.map((u) => { try { return new URL(u).hostname; } catch (_) { return ''; } }).filter(Boolean)).size;
    const hint = $('#url-hint');
    hint.classList.toggle('is-bad', invalid.length > 0);
    hint.textContent = invalid.length
      ? `“${invalid[0]}”${invalid.length > 1 ? ` and ${invalid.length - 1} more` : ''} ${invalid.length === 1 ? "isn't a web address" : "aren't web addresses"}. Write it like example.com/page.`
      : list.length ? `${list.length} page${list.length === 1 ? '' : 's'}${sites > 1 ? ` on ${sites} websites` : ''}.` : '';
    // Named after the website unless the person names it.
    $('#siteName').placeholder = derivedName() || 'Named after the website';
    paintSummary();
    // An error from an earlier launch attempt follows the form as it changes.
    const err = $('#form-error');
    if (err.textContent) err.textContent = validate();
    saveDraft();
  };

  const paintSummary = () => {
    const pages = urls().length;
    const screens = form.viewportLabels.length + (form.devicePresets || []).length;
    const targets = pages * screens;
    const chosen = CHECKS.filter(([id]) => form[id]);
    const conc = Math.max(1, Number(form.concurrency) || 3);
    const model = estimate(pages, screens, new Set(chosen.map(([, k]) => k)), conc, visualCross(), Number(form.advancedSettings.auditRuns) || 1);
    // The same site with the same pages and screens ran before: its own time is the best guess.
    const same = pastRuns.find((r) => r.durationMs > 0 && r.outcome !== 'failed' && r.outcome !== 'stopped'
      && r.siteName === (form.siteName.trim() || derivedName()) && r.pages === pages && (r.viewports || []).length === screens);
    const eta = Math.round(same ? same.durationMs / 1000 : model * speed);
    const time = (s) => (s < 60 ? `about ${Math.max(5, Math.round(s / 5) * 5)} s` : `about ${Math.round(s / 60)} min`);
    for (const d of DEPTHS) {
      const as = withDepth(form, d.id);
      const keysOn = new Set(CHECKS.filter(([id]) => as[id]).map(([, k]) => k));
      root.querySelector(`[data-time="${d.id}"]`).textContent = pages ? time(estimate(pages, d.screens.length, keysOn, conc, false, Number(form.advancedSettings.auditRuns) || 1) * speed) : '';
    }
    $('#summary').classList.toggle('is-empty', !pages);
    $('#sum-targets').textContent = targets;
    $('#sum-unit').textContent = targets === 1 ? ' page view' : ' page views';
    $('#sum-list').innerHTML = `
      <li>Pages <strong>${pages}</strong></li>
      <li>Screens <strong>${esc([...form.viewportLabels, ...(form.devicePresets || [])].join(', ') || 'none')}</strong></li>
      <li>Checks <strong>${chosen.length ? chosen.map(([, k]) => esc(ENGINES[k].name)).join(', ') : 'none'}</strong></li>
      <li>Access steps <strong>${[...groups.values()].reduce((n, g) => n + (g.components || []).length, 0) || 'none'}</strong></li>
      <li title="${same ? `This setup took ${Math.round(same.durationMs / 1000)}s last time` : speedRuns ? `Calibrated on how long your last ${speedRuns} runs took on ${place()}` : 'A rough guess until a few runs have finished'}">Estimated time <strong>${eta < 60 ? `~${eta}s` : `~${Math.round(eta / 60)} min`}${same || speedRuns ? '' : '<span class="optional"> rough</span>'}</strong></li>`;
    $('#launch-btn').disabled = live.state === 'running';
    if (live.state === 'running') $('#form-error').textContent = 'A scan is already running — open Live to watch it.';
  };

  // ── Access gates per site ───────────────────────────────────────────────
  const defaultGroup = (g) => {
    const host = (g.hosts && g.hosts[0]) || g.key;
    const cat = catalog.sites ? catalog.sites[host.replace(/^www\./i, '').toLowerCase()] : null;
    const state = { key: g.key, name: g.suggestedName || host, hosts: g.hosts || [], components: ['cookie'], values: {}, login: { enabled: false } };
    if (!cat) return state;
    const hg = cat.homepageGates || {};
    const comps = new Set();
    if (hg.cookie && hg.cookie.present) { comps.add('cookie'); if (hg.cookie.acceptSelector) state.values.cookie = hg.cookie.acceptSelector; }
    if (hg.gateConfirm && hg.gateConfirm.present) { comps.add('gate'); if (hg.gateConfirm.affirmSelector) state.values.gate = hg.gateConfirm.affirmSelector; }
    const f = hg.form || {};
    if (f.openTrigger) { comps.add('openGate'); state.values.openGate = f.openTrigger; }
    for (const key of ['region', 'role', 'country', 'license']) if (f[key] && f[key].selector) { comps.add(key); state.values[key] = { selector: f[key].selector, value: '' }; }
    if (f.submitSelector) { comps.add('submit'); state.values.submit = f.submitSelector; }
    state.components = [...comps];
    const login = cat.innerLoginGate;
    if (login && login.present) state.login = { enabled: !!login.requiresCredentials, signInSelector: login.signInSelector || '', userSelector: login.userFieldSelector || '', passSelector: login.passFieldSelector || '', submitSelector: login.submitSelector || '' };
    state.fromCatalog = true;
    return state;
  };

  const normalize = (g) => {
    const set = new Set(g.components || []);
    const needsSubmit = valueKeys.some((k) => set.has(k));
    if (needsSubmit) set.add('submit');
    g.components = components.map((c) => c.key).filter((k) => set.has(k));
    return needsSubmit;
  };

  const paintGates = () => {
    const host = $('#gates');
    if (!groups.size) { host.innerHTML = '<p class="muted" style="margin:0">Add a page above to set up its cookie banner, gate or sign-in. Sites without steps are opened directly.</p>'; return; }
    host.innerHTML = [...groups.values()].map((g) => {
      const locked = normalize(g);
      const c = creds[g.key] || {};
      return `<div class="site-card" data-group="${esc(g.key)}">
        <div class="row wrap"><strong>${esc((g.hosts && g.hosts[0]) || g.key)}</strong>${g.fromCatalog ? '<span class="badge info">From the site catalog</span>' : ''}<div class="grow"></div>
          <span class="muted" style="font-size:12px">${g.components.length ? `${g.components.length} step${g.components.length === 1 ? '' : 's'}, run before every check` : 'Opened directly'}</span></div>
        <details class="disclosure" style="margin-top:10px;background:transparent"><summary>Entry steps</summary><div class="body">
          ${components.map((comp) => {
            const on = g.components.includes(comp.key);
            const isLocked = comp.key === 'submit' && locked;
            let fieldsHtml = '';
            if (on && comp.type === 'selector') {
              fieldsHtml = `<input class="input mono" data-g-sel="${comp.key}" placeholder="${esc(comp.placeholder || 'CSS selector')}${Array.isArray(comp.default) && comp.default.length ? ' — built-in defaults if empty' : ''}" value="${esc(typeof g.values[comp.key] === 'string' ? g.values[comp.key] : '')}">`
                + (comp.key === 'gate' ? `<input class="input" style="margin-top:6px" data-g-text placeholder="Button text, e.g. Yes (optional)" value="${esc(g.values.gateConfirmText || '')}">` : '');
            } else if (on) {
              const v = g.values[comp.key] && typeof g.values[comp.key] === 'object' ? g.values[comp.key] : {};
              fieldsHtml = `<div class="grid cols-2" style="gap:8px"><input class="input mono" data-g-pair="${comp.key}" data-part="selector" placeholder="Selector, e.g. ${esc(comp.selectorPlaceholder || '')}" value="${esc(v.selector || '')}"><input class="input" data-g-pair="${comp.key}" data-part="value" placeholder="Value, e.g. ${esc(comp.valuePlaceholder || '')}" value="${esc(v.value || '')}"></div>`;
            }
            return `<div class="gate-step"><span class="switch"><input type="checkbox" data-g-toggle="${comp.key}" ${on ? 'checked' : ''} ${isLocked ? 'disabled' : ''} aria-label="${esc(comp.label)}"><i></i></span>
              <div><strong>${esc(comp.label)}</strong>${isLocked ? ' <span class="muted">(needed by the steps above)</span>' : ''}<div class="muted" style="font-size:12.5px">${esc(comp.description || '')}</div>${fieldsHtml ? `<div style="margin-top:8px">${fieldsHtml}</div>` : ''}</div></div>`;
          }).join('')}
        </div></details>
        <details class="disclosure" style="margin-top:10px;background:transparent" ${g.login && g.login.enabled ? 'open' : ''}><summary>${icon('key', 'style="width:16px;height:16px"')}Sign in before checking</summary><div class="body stack">
          <label class="row" style="gap:10px"><span class="switch"><input type="checkbox" data-login-toggle ${g.login && g.login.enabled ? 'checked' : ''}><i></i></span><span>Sign in once, then check every page with that session</span></label>
          ${g.login && g.login.enabled ? `<div class="grid cols-2" style="gap:8px">
            ${[['loginStartPath', 'Sign-in page path', '/login'], ['signInSelector', 'Button that opens the form', 'a.sign-in'], ['userSelector', 'Username field', 'input[type=email]'], ['passSelector', 'Password field', 'input[type=password]'], ['submitSelector', 'Submit button', 'button[type=submit]']].map(([k, l, p]) => `<label class="field"><span>${l}</span><input class="input mono" data-login="${k}" placeholder="${esc(p)}" value="${esc(g.login[k] || '')}"></label>`).join('')}
            <span></span>
            <label class="field"><span>Username</span><input class="input" data-cred="username" autocomplete="off" value="${esc(c.username || '')}"></label>
            <label class="field"><span>Password</span><input class="input" type="password" data-cred="password" autocomplete="new-password" value="${esc(c.password || '')}"></label>
          </div><p class="muted" style="margin:0;font-size:12.5px">The password is used for this run only and is never saved.</p>` : ''}
        </div></details>
      </div>`;
    }).join('');
  };

  let groupTimer = null;
  const refreshGroups = () => {
    clearTimeout(groupTimer);
    groupTimer = setTimeout(async () => {
      loadGroups();
    }, 350);
  };
  // Launching must not race the debounce above: this waits for the groups.
  const groupsReady = () => { clearTimeout(groupTimer); return loadGroups(); };
  const loadGroups = async () => {
      const raw = [form.urlsRaw, visualCross() ? form.testBaseUrl : ''].filter(Boolean).join('\n');
      if (!raw.trim()) { groups.clear(); paintGates(); sync(); return; }
      try {
        const res = await api('/api/group-hosts', { method: 'POST', body: { urlsRaw: raw } });
        const keys = new Set((res.groups || []).map((g) => g.key));
        for (const key of [...groups.keys()]) if (!keys.has(key)) { groups.delete(key); delete creds[key]; }
        for (const g of res.groups || []) {
          if (!groups.has(g.key)) groups.set(g.key, defaultGroup(g));
          else groups.get(g.key).hosts = g.hosts;
        }
        paintGates();
        sync();
      } catch (_) { /* keep the previous groups */ }
  };

  const gatesHost = $('#gates');
  gatesHost.addEventListener('change', (e) => {
    const card = e.target.closest('[data-group]');
    const g = card && groups.get(card.dataset.group);
    if (!g) return;
    if (e.target.dataset.gToggle) {
      const set = new Set(g.components);
      if (e.target.checked) set.add(e.target.dataset.gToggle); else set.delete(e.target.dataset.gToggle);
      g.components = [...set];
      g.fromCatalog = false;
      paintGates();
      card.ownerDocument.querySelector(`[data-group="${CSS.escape(g.key)}"] details`)?.setAttribute('open', '');
    } else if (e.target.hasAttribute('data-login-toggle')) {
      g.login = { ...(g.login || {}), enabled: e.target.checked };
      paintGates();
    }
    sync();
  });
  gatesHost.addEventListener('input', (e) => {
    const card = e.target.closest('[data-group]');
    const g = card && groups.get(card.dataset.group);
    if (!g) return;
    const t = e.target;
    if (t.dataset.gSel) g.values[t.dataset.gSel] = t.value;
    else if (t.hasAttribute('data-g-text')) g.values.gateConfirmText = t.value;
    else if (t.dataset.gPair) { const v = typeof g.values[t.dataset.gPair] === 'object' && g.values[t.dataset.gPair] ? g.values[t.dataset.gPair] : {}; v[t.dataset.part] = t.value; g.values[t.dataset.gPair] = v; }
    else if (t.dataset.login) g.login[t.dataset.login] = t.value;
    else if (t.dataset.cred) (creds[g.key] ||= {})[t.dataset.cred] = t.value;
    saveDraft();
  });

  // ── Screen → form ──────────────────────────────────────────────────────
  for (const id of fields) {
    $('#' + id).addEventListener('input', (e) => {
      form[id] = id === 'concurrency' ? Number(e.target.value) || 3 : e.target.value;
      if (id === 'urlsRaw' || id === 'testBaseUrl') refreshGroups();
      sync();
    });
  }
  $('#delay').addEventListener('input', (e) => { const n = parseInt(e.target.value, 10); form.delay = Number.isFinite(n) && n >= 0 ? n : undefined; sync(); });
  $('#auditRuns').addEventListener('change', (e) => { form.advancedSettings = { ...form.advancedSettings, auditRuns: Number(e.target.value) }; sync(); });
  $('#visualSensitivity').addEventListener('change', (e) => { form.advancedSettings = { ...form.advancedSettings, visualSensitivity: e.target.value }; sync(); });
  for (const id of ['strictTls', 'disableWebSecurity']) {
    $('#' + id).addEventListener('change', (e) => { form.advancedSettings = { ...form.advancedSettings, [id]: e.target.checked }; sync(); });
  }
  $('#stickyHideRaw').addEventListener('input', (e) => { form.customSelectors = { ...form.customSelectors, stickyHideRaw: e.target.value }; sync(); });
  $('#action').addEventListener('change', (e) => { form.action = e.target.value; sync(); });
  for (const [id] of CHECKS) $('#' + id).addEventListener('change', (e) => { form[id] = e.target.checked; if (id === 'checkVisual') refreshGroups(); sync(); });
  root.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { form.compareMode = b.dataset.mode; refreshGroups(); sync(); checkBaseline(); }));
  root.querySelectorAll('[name="depth"]').forEach((r) => r.addEventListener('change', () => {
    form = withDepth(form, r.value);
    fill(); refreshGroups(); sync(); checkBaseline();
  }));
  root.querySelectorAll('[data-vp]').forEach((c) => c.addEventListener('click', () => {
    const set = new Set(form.viewportLabels);
    if (set.has(c.dataset.vp)) set.delete(c.dataset.vp); else set.add(c.dataset.vp);
    form.viewportLabels = SCREENS.map(([id]) => id).filter((id) => set.has(id));
    c.setAttribute('aria-pressed', String(set.has(c.dataset.vp)));
    sync();
  }));
  root.querySelectorAll('[data-device]').forEach((c) => c.addEventListener('click', () => {
    const set = new Set(form.devicePresets || []);
    if (set.has(c.dataset.device)) set.delete(c.dataset.device); else set.add(c.dataset.device);
    form.devicePresets = [...set];
    c.setAttribute('aria-pressed', String(set.has(c.dataset.device)));
    sync();
  }));
  root.querySelectorAll('[data-shield]').forEach((box) => box.addEventListener('change', () => {
    shield[box.dataset.shield].on = box.checked;
    root.querySelector(`[data-shield-fields="${box.dataset.shield}"]`).hidden = !box.checked;
    sync();
  }));
  root.querySelectorAll('[data-shield-user],[data-shield-pass]').forEach((input) => input.addEventListener('input', () => {
    const side = input.dataset.shieldUser || input.dataset.shieldPass;
    shield[side][input.dataset.shieldUser ? 'user' : 'pass'] = input.value;
  }));

  const checkBaseline = async () => {
    const note = $('#baseline-note');
    if (!form.checkVisual || form.compareMode === 'cross-env') { note.textContent = form.checkVisual ? 'Both websites are captured fresh in this run; saved baselines are not touched.' : ''; return; }
    const slug = loadedSlug || (form.siteName.trim() || derivedName() || 'my-project').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    try {
      const res = await api(`/api/baseline-status?config=${encodeURIComponent(slug)}`);
      note.textContent = res.exists ? `A baseline of ${res.imageCount} screenshot${res.imageCount === 1 ? '' : 's'} exists for “${form.siteName || slug}”.` : `No baseline for “${form.siteName || slug}” yet — the first run will create it.`;
    } catch (_) { note.textContent = ''; }
  };
  $('#siteName').addEventListener('change', checkBaseline);
  // Tidy the addresses when the person leaves the box, so they see what will run.
  $('#urlsRaw').addEventListener('blur', () => {
    const tidy = withSchemes(form.urlsRaw);
    if (tidy !== form.urlsRaw) { form.urlsRaw = tidy; $('#urlsRaw').value = tidy; refreshGroups(); sync(); }
    checkBaseline();
  });

  // ── Sitemap import ─────────────────────────────────────────────────────
  // Discover: the native crawler follows links within the site, bounded by
  // pages, depth and time, and respects robots.txt.
  const discover = async (maxPages = 100) => {
    const target = $('#sitemap-url').value.trim() || urls()[0];
    if (!target) { toast('Enter the website address to discover its pages.', 'bad'); return false; }
    let found = false;
    const btn = $('#crawl-btn');
    btn.disabled = true; btn.innerHTML = `${icon('refresh')}Discovering… (up to 90 s)`;
    try {
      // Clicking Discover on a private/staging address is the user's explicit
      // consent; the API itself refuses such seeds without this flag.
      const seed = /^https?:\/\//i.test(target) ? target : `https://${target}`;
      const res = await api('/api/crawl', { method: 'POST', body: { url: seed, maxPages, allowPrivate: isPrivateAddress(seed) } });
      if (!res.ok) throw new Error(res.error);
      if (!res.urls.length) throw new Error('No pages were found. The site may block crawlers; try Sitemap or paste addresses.');
      form.urlsRaw = res.urls.join('\n');
      $('#urlsRaw').value = form.urlsRaw;
      const limits = res.limitsHit.length ? ` Stopped at the ${res.limitsHit.map((l) => ({ maxPages: 'page', maxDepth: 'depth', maxDuration: 'time' }[l] || l)).join(' and ')} limit.` : '';
      toast(`Found ${res.urls.length} page${res.urls.length === 1 ? '' : 's'} in ${(res.durationMs / 1000).toFixed(1)} s.${limits}${res.failed ? ` ${res.failed} could not be opened.` : ''}`, 'good');
      refreshGroups(); sync();
      found = true;
    } catch (e) { toast(e.message, 'bad'); }
    btn.disabled = false; btn.innerHTML = `${icon('graph')}Discover`;
    return found;
  };
  $('#crawl-btn').addEventListener('click', () => discover());

  $('#sitemap-btn').addEventListener('click', async () => {
    const target = withScheme($('#sitemap-url').value) || urls()[0];
    if (!target) { toast('Enter a website or sitemap address to import from.', 'bad'); return; }
    const btn = $('#sitemap-btn');
    btn.disabled = true; btn.innerHTML = `${icon('refresh')}Importing…`;
    try {
      const res = await api('/api/fetch-sitemap', { method: 'POST', body: { url: target, excludeExtensions: form.excludeExtensions.split(',').map((s) => s.trim().replace(/^\./, '')).filter(Boolean) } });
      if (!res.ok || !res.urls || !res.urls.length) throw new Error(res.error || 'No pages were found in that sitemap.');
      form.urlsRaw = res.urls.join('\n');
      $('#urlsRaw').value = form.urlsRaw;
      toast(`Imported ${res.urls.length} page${res.urls.length === 1 ? '' : 's'}${res.excludedDocs ? ` (skipped ${res.excludedDocs} files)` : ''}.`, 'good');
      refreshGroups(); sync();
    } catch (e) { toast(e.message, 'bad'); }
    btn.disabled = false; btn.innerHTML = `${icon('sitemap')}Sitemap`;
  });

  // ── Saved setups ───────────────────────────────────────────────────────
  $('#setup-select').addEventListener('change', async (e) => {
    const slug = e.target.value;
    $('#delete-setup').hidden = !slug;
    if (!slug) return;
    try {
      const cfg = await api(`/api/configs/${encodeURIComponent(slug)}`);
      const d = cfg.formData || {};
      form = { ...defaults(), ...d, advancedSettings: { auditRuns: 1, ...(d.advancedSettings || {}) }, customSelectors: { ...defaults().customSelectors, ...(d.customSelectors || {}) } };
      if (!Array.isArray(form.viewportLabels)) form.viewportLabels = ['desktop'];
      groups.clear();
      for (const g of d.siteGroups || []) if (g && g.key) groups.set(g.key, { values: {}, login: { enabled: false }, ...g });
      loadedSlug = slug;
      fill(); paintGates(); sync(); checkBaseline();
      toast(`Loaded “${cfg.name || slug}”.`, 'good');
    } catch (err) { toast(err.message, 'bad'); }
  });
  $('#save-setup').addEventListener('click', async () => {
    const name = await askText('Save this setup', 'Name', form.siteName || derivedName() || 'My website', 'Save setup');
    if (!name) return;
    try {
      const res = await api('/api/configs', { method: 'POST', body: { name, formData: { ...form, siteName: form.siteName || name, siteGroups: [...groups.values()] } } });
      loadedSlug = res.slug;
      const select = $('#setup-select');
      if (!select.querySelector(`option[value="${CSS.escape(res.slug)}"]`)) select.add(new Option(res.name, res.slug));
      select.hidden = false;
      select.value = res.slug;
      $('#delete-setup').hidden = false;
      saveDraft();
      toast(`Saved “${res.name}”. Passwords are not stored.`, 'good');
    } catch (e) { toast(e.message, 'bad'); }
  });
  $('#delete-setup').addEventListener('click', async () => {
    const select = $('#setup-select');
    if (!select.value) { toast('Choose a saved setup to delete.', ''); return; }
    if (!await askConfirm(`Delete “${select.selectedOptions[0].text}”?`, 'Only the saved setup is deleted. Its runs and results are kept.', 'Delete setup', { danger: true })) return;
    try {
      await api(`/api/configs/${encodeURIComponent(select.value)}`, { method: 'DELETE' });
      select.selectedOptions[0].remove();
      select.value = '';
      loadedSlug = '';
      saveDraft();
      $('#delete-setup').hidden = true;
      select.hidden = select.options.length < 2;
      toast('Setup deleted.', '');
    } catch (e) { toast(e.message, 'bad'); }
  });

  // ── Launch ─────────────────────────────────────────────────────────────
  const validate = () => {
    const list = urls();
    if (!list.length) return 'Add at least one page to check.';
    const bad = list.find((u) => { try { return !/^https?:$/.test(new URL(u).protocol); } catch (_) { return true; } });
    if (bad) return `“${bad}” isn't a web address. Write it like example.com/page.`;
    if (!CHECKS.some(([id]) => form[id])) return 'Choose at least one thing to look for.';
    if (!form.viewportLabels.length && !(form.devicePresets || []).length) return 'Choose at least one screen.';
    if (visualCross() && !/^https?:\/\//i.test(form.testBaseUrl.trim())) return 'Enter the address of the website to compare against.';
    for (const side of ['source', 'target']) if (shield[side].on && (side === 'source' || visualCross()) && !shield[side].user.trim()) return 'Enter the username for the password-protected site, or turn that option off.';
    const missing = [...groups.values()].find((g) => g.login && g.login.enabled && !(creds[g.key] && creds[g.key].username));
    if (missing) return `Enter the sign-in username for ${(missing.hosts && missing.hosts[0]) || missing.key}.`;
    const badHeader = siteHeaderLines().find((l) => !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+\s*:\s*\S/.test(l));
    if (badHeader) return `“${badHeader}” is not a header. Write it as Name: value.`;
    return '';
  };
  const siteHeaderLines = () => (($('#siteHeadersRaw') && $('#siteHeadersRaw').value) || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const siteHeaders = () => siteHeaderLines().map((l) => { const i = l.indexOf(':'); return { name: l.slice(0, i).trim(), value: l.slice(i + 1).trim() }; });

  const launch = async () => {
    const tidy = withSchemes(form.urlsRaw);
    if (tidy !== form.urlsRaw) { form.urlsRaw = tidy; $('#urlsRaw').value = tidy; refreshGroups(); }
    const problem = validate();
    $('#form-error').textContent = problem;
    if (problem) {
      // Open the folded part the message is about.
      if (/look for|screen|compare/i.test(problem)) $('#customise').open = true;
      if (/username|sign-in|header/i.test(problem)) $('#access').open = true;
      return;
    }
    const cross = visualCross();
    const payload = {
      ...form,
      siteName: form.siteName.trim() || undefined,
      configSlug: loadedSlug || undefined,
      action: form.checkVisual ? (cross ? 'reference-and-test' : form.action) : 'test',
      siteGroups: [...groups.values()].map((g) => ({ key: g.key, name: g.name, hosts: g.hosts, components: g.components, values: g.values, login: g.login })),
      innerLoginCreds: Object.fromEntries(Object.entries(creds).filter(([k, c]) => groups.get(k)?.login?.enabled && c.username)),
      shieldApplyToReference: shield.source.on,
      shieldApplyToTest: cross ? shield.target.on : shield.source.on,
      referenceShieldAuth: shield.source.on ? { username: shield.source.user.trim(), password: shield.source.pass } : undefined,
      shieldAuth: (cross ? shield.target.on : shield.source.on) ? { username: (cross ? shield.target.user : shield.source.user).trim(), password: cross ? shield.target.pass : shield.source.pass } : undefined,
      siteHeaders: siteHeaders(),
    };
    if (form.action === 'reference' && form.checkVisual && !cross) payload.action = 'reference';
    const btn = $('#launch-btn');
    btn.disabled = true; btn.innerHTML = `${icon('refresh')}Launching…`;
    try {
      await api('/api/run', { method: 'POST', body: payload });
      location.hash = '#/live';
    } catch (e) {
      $('#form-error').textContent = e.message;
      btn.disabled = false; btn.innerHTML = `${icon('rocket')}Launch scan`;
    }
  };
  $('#launch-btn').addEventListener('click', launch);
  const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); launch(); } };
  document.addEventListener('keydown', onKey);

  fill();
  if (loadedSlug) $('#setup-select').value = loadedSlug;
  // Deep links: #/launch?check=a11y turns a check on, ?setup=slug opens a saved setup.
  const query = (params && params.query) || new URLSearchParams();
  const want = CHECKS.find(([, key]) => key === query.get('check'));
  if (want) { form[want[0]] = true; $('#' + want[0]).checked = true; }
  if (query.get('setup')) { const sel = $('#setup-select'); sel.value = query.get('setup'); sel.dispatchEvent(new Event('change')); }
  // ?again=slug/runId: the pages, screens and checks of an earlier run, ready to launch.
  const again = (query.get('again') || '').match(/^([\w-]+)\/([\w-]+)$/);
  if (again) {
    try {
      const run = await api(`/api/runs/${again[1]}/${again[2]}`);
      const plan = run.plan || {};
      const CHECK_KEYS = { visual: 'checkVisual', links: 'checkLinks', images: 'checkImages', console: 'checkConsole', layout: 'checkLayout', health: 'checkHealth', a11y: 'checkA11y', audit: 'runAudit' };
      for (const [k, field] of Object.entries(CHECK_KEYS)) if (plan.checks && k in plan.checks) form[field] = !!plan.checks[k];
      form.siteName = run.siteName || form.siteName;
      // ?only= narrows the run to some of its pages (re-checking one issue).
      const only = (query.get('only') || '').split('\n').map((s) => s.trim()).filter((u) => /^https?:\/\//i.test(u));
      form.urlsRaw = (only.length ? only : (plan.pages || []).map((p) => p.url)).join('\n') || form.urlsRaw;
      const labels = (plan.viewports || []).map((v) => v.label);
      const known = SCREENS.map(([id]) => id);
      if (labels.length) {
        form.viewportLabels = labels.filter((l) => known.includes(l));
        form.devicePresets = labels.filter((l) => !known.includes(l) && devices.includes(l));
      }
      fill();
      toast(only.length
        ? `Re-checking ${only.length} page${only.length === 1 ? '' : 's'} with the checks and screens of the run of ${when(run.finishedAt)}. Launch when ready.`
        : `Same pages, screens and checks as the run of ${when(run.finishedAt)}. Review, then launch.`, 'good');
    } catch (e) { toast(`Could not load that run: ${e.message}`, 'bad'); }
  }
  if (quick) { form.urlsRaw = withScheme(quick); fill(); }
  if (query.get('focus') === 'discover') $('#sitemap-url').focus();
  if (depthOf(form) === 'custom') $('#customise').open = true;
  paintGates();
  refreshGroups();
  sync();
  checkBaseline();
  if (quick && query.get('go') === '1') {
    // Runs after this view is on screen, so leaving it is still possible.
    setTimeout(async () => {
      if (!root.isConnected) return;
      if (query.get('scope') === 'site') {
        const btn = $('#launch-btn');
        btn.disabled = true; btn.innerHTML = `${icon('refresh')}Finding pages…`;
        const found = await discover(25);
        if (!root.isConnected) return;
        btn.disabled = false; btn.innerHTML = `${icon('rocket')}Launch scan`;
        // Say so and stop: scanning one page is not what was asked for.
        if (!found) { $('#form-error').textContent = 'The other pages could not be found. Launch to check this page only, or add addresses.'; return; }
      }
      await groupsReady();
      if (root.isConnected) launch();
    }, 0);
  }
  return () => { document.removeEventListener('keydown', onKey); clearTimeout(groupTimer); };
}
