/* A simpler front door to the original engines. Existing controls and presets
   remain the source of truth; this layer changes presentation, not execution. */
(() => {
  const embedded = new URLSearchParams(location.search).get('workspace') === '1' && window.parent !== window;
  const el = id => document.getElementById(id);
  const tab = id => document.querySelector(`[data-tab="${id}"]`);
  document.body.classList.add('simple-studio');
  document.querySelector('.brand-tag').textContent = 'Website checks, in one place';
  el('runBtn').lastChild.textContent = ' Run checks';
  el('runSummary').textContent = 'Add a website, choose checks, then run.';
  el('openPresetStudioBtn').lastChild.textContent = ' Saved setups';
  el('saveConfigBtn').lastChild.textContent = ' Save setup';
  const labels = {'tab-control':'Check website','tab-urls':'More URL options','tab-gate':'Login & cookies','tab-engine':'Browser settings','tab-terminal':'Activity','tab-reports':'Results'};
  Object.entries(labels).forEach(([id,name]) => tab(id).textContent = name);
  const nav = document.querySelector('.nav-tabs');
  ['tab-control','tab-reports','tab-terminal','tab-urls','tab-gate','tab-engine'].forEach(id => nav.append(tab(id)));
  ['tab-urls','tab-gate','tab-engine'].forEach(id => tab(id).classList.add('advanced-tab'));
  const toggle = document.createElement('button');
  toggle.id = 'advanced-toggle'; toggle.type = 'button'; toggle.className = 'btn btn-ghost';
  toggle.textContent = 'Advanced settings'; toggle.setAttribute('aria-expanded','false');
  document.querySelector('.header-actions').append(toggle);
  const workspaceLink=document.createElement('a');workspaceLink.href='/';workspaceLink.className='btn btn-ghost';workspaceLink.textContent='Workspace';workspaceLink.id='back-workspace';
  if(location.pathname==='/engines'||location.pathname==='/engines/')document.querySelector('.header-actions').prepend(workspaceLink);
  toggle.onclick = () => { tab('tab-control').click(); el('setup-settings').open=true; el('setup-settings').scrollIntoView({behavior:'smooth',block:'start'}); };
  toggle.textContent='More settings';

  // Keep the website and chosen checks together on the first screen.
  const target = document.createElement('section');
  target.className = 'card simple-target';
  target.innerHTML = '<h2>2. Pages & comparison</h2><p class="simple-intro">Choose the pages to check. Protected sites can use Shield / HTTP Basic login below.</p>';
  target.append(el('siteNameInput').closest('.form-group'), el('referenceUrlsGroup'), el('testTargetGroup'));
  el('tab-control').prepend(target);
  el('siteNameInput').previousElementSibling.textContent = 'Website name (optional)';
  el('siteNameInput').placeholder = 'e.g. My website';
  el('refUrlInput').rows = 3;
  const saved = document.createElement('p'); saved.id = 'draft-status'; saved.className = 'simple-note';
  saved.setAttribute('role','status'); target.append(saved);
  const error = document.createElement('p'); error.id='input-feedback'; error.setAttribute('role','alert'); target.append(error);
  const checksCard = el('checkVisual').closest('.card');
  checksCard.querySelector('.card-title').textContent = '1. Choose checks';
  el('checkVisual').closest('.form-group').querySelector('.form-label').textContent = 'Select what you want to find';
  const visualOptions = document.createElement('section'); visualOptions.id = 'visual-options';
  visualOptions.setAttribute('aria-label','Visual comparison setup');
  visualOptions.append(el('comparisonStrategyGroup'),el('runActionGroup'),el('workflowHint'),el('baselineBanner'));
  target.insertBefore(visualOptions,el('referenceUrlsGroup'));
  el('tab-control').insertBefore(checksCard,target);
  const heading=document.createElement('div'); heading.className='setup-heading';
  heading.innerHTML='<h1>Check your website</h1><p>Choose checks, add your pages, then run. Your results stay together.</p>';
  el('tab-control').prepend(heading);
  const renameChoice=(name,value,title,description)=>{const tile=document.querySelector(`input[name="${name}"][value="${value}"]`).closest('.option-tile');tile.querySelector('.option-title').textContent=title;tile.querySelector('.option-desc').textContent=description;};
  renameChoice('compareMode','baseline','Compare with saved screenshots','Check this website against its approved baseline.');
  renameChoice('compareMode','cross-env','Compare two websites','Compare production with staging using matching page paths.');
  renameChoice('action','reference-and-test','Create if missing, then compare','Keep existing baselines. Create them only when missing.');
  renameChoice('action','test','Compare only','Use an existing saved baseline.');
  renameChoice('action','reference','Replace saved screenshots','Capture a new baseline for these pages.');
  el('runActionGroup').querySelector('.form-label').textContent='Saved screenshot action';
  const actionSelect=document.createElement('select');actionSelect.id='baseline-action';actionSelect.className='input-select';actionSelect.setAttribute('aria-label','Saved screenshot action');
  for(const [value,label] of [['reference-and-test','Compare — create baseline only if missing'],['test','Compare with existing baseline only'],['reference','Replace baseline with new screenshots']]) actionSelect.add(new Option(label,value));
  el('runActionGroup').querySelector('.grid-3').hidden=true;
  el('runActionGroup').append(actionSelect);
  actionSelect.onchange=()=>{const input=document.querySelector(`input[name=action][value="${actionSelect.value}"]`);input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}));};
  el('comparisonStrategyGroup').querySelector('.form-label').textContent='What should visual checks compare?';
  function addAuth(id,parent,title) {
    const section=document.createElement('div'); section.className='site-auth'; section.id=id+'Auth';
    section.innerHTML=`<label class="auth-toggle"><input type="checkbox" id="${id}AuthEnabled"> ${title}</label><div id="${id}AuthFields" class="auth-fields" hidden><label>Username<input id="${id}AuthUser" class="input-text" autocomplete="off"></label><label>Password<input id="${id}AuthPass" class="input-text" type="password" autocomplete="new-password"></label><p>Used for this run only. Passwords are not saved in setups or browser drafts. This is Shield / HTTP Basic authentication, not a website sign-in form.</p></div>`;
    parent.append(section);
    el(id+'AuthEnabled').onchange=()=>{el(id+'AuthFields').hidden=!el(id+'AuthEnabled').checked;};
  }
  addAuth('source',el('referenceUrlsGroup'),'Source website requires Shield login');
  addAuth('target',el('testTargetGroup'),'Staging / comparison website requires Shield login');
  const environments=document.createElement('div');environments.id='setup-environments';
  target.insertBefore(environments,el('referenceUrlsGroup'));
  environments.append(el('referenceUrlsGroup'),el('testTargetGroup'));
  el('testTargetGroup').querySelector('.form-label').textContent='Staging / comparison base URL';
  const devices=document.createElement('section'); devices.className='card setup-devices';
  devices.innerHTML='<h2>3. Screen sizes</h2><p>These are browser viewport sizes, not physical devices.</p>';
  devices.append(document.querySelector('[data-vp]').closest('.form-group'));
  devices.querySelector('.form-label').textContent='Capture at these screen sizes';
  target.after(devices);
  const settings=document.createElement('details'); settings.id='setup-settings';settings.className='card';
  toggle.setAttribute('aria-controls','setup-settings');
  settings.addEventListener('toggle',()=>toggle.setAttribute('aria-expanded',String(settings.open)));
  settings.innerHTML='<summary>More settings <span>URL import, cookies, browser and capture tuning</span></summary>';
  for(const [id,title] of [['tab-urls','Import URLs & site profile'],['tab-gate','Cookies & access gates'],['tab-engine','Browser & capture settings']]) {
    const detail=document.createElement('details');detail.className='setup-setting';
    const summary=document.createElement('summary');summary.textContent=title;detail.append(summary);
    const panel=el(id);panel.classList.remove('tab-panel');panel.removeAttribute('role');panel.removeAttribute('aria-labelledby');detail.append(panel);settings.append(detail);
  }
  devices.after(settings);
  const help = document.createElement('details'); help.className='simple-help';
  help.innerHTML='<summary>Do I need Qwen?</summary><p>No. All website checks run without AI. Qwen is an optional local assistant in the separate experimental workspace: it can summarize a completed run and suggest tests. It does not run the checks, fix the website, or decide whether a test passes. Your downloaded model can stay where it is.</p>';
  settings.append(help);
  const checks = ['checkVisual','checkLinks','checkImages','checkConsole','checkLayout','checkHealth','runAudit'];
  const descriptions = {
    checkVisual:['Visual changes','Compare screenshots with a saved baseline.'],
    checkLinks:['Broken links','Find dead links and links to staging or test sites.'],
    checkImages:['Images','Find broken images, soft 404s and missing alternative text.'],
    checkConsole:['Browser errors','Find JavaScript errors and failed requests.'],
    checkLayout:['Layout','Find overlaps, clipped text and small touch targets.'],
    checkHealth:['Page health','Check every page loads with a heading and content, and how fast.'],
    runAudit:['Performance & accessibility','Run Lighthouse. Takes longer than the other checks.']
  };
  checks.forEach(id => { const tile=el(id).closest('.option-tile'); tile.querySelector('.option-title').textContent=descriptions[id][0]; tile.querySelector('.option-desc').textContent=descriptions[id][1]; });
  // First-run defaults provide useful findings without asking for a baseline.
  checks.forEach(id => { el(id).checked=['checkLinks','checkImages','checkConsole','checkLayout','checkHealth'].includes(id); });
  el('templateSelect').value='minimal';
  const draftKey='qualitylens.studio.draft.v1';
  const fields=['siteNameInput','refUrlInput','testUrlInput','templateSelect',...checks];
  try {
    const draft=JSON.parse(sessionStorage.getItem(draftKey)||'null');
    if(draft) {
      fields.forEach(id => { if(Object.hasOwn(draft,id)) { if(el(id).type==='checkbox') el(id).checked=!!draft[id]; else el(id).value=String(draft[id]); }});
      loadedConfigSlug=draft.configSlug||'';
      for(const name of ['action','compareMode']) document.querySelectorAll(`input[name=${name}]`).forEach(input=>{if(draft[name]) {input.checked=input.value===draft[name];input.closest('.option-tile').classList.toggle('active',input.checked);}});
      if(Array.isArray(draft.viewports)) document.querySelectorAll('[data-vp]').forEach(chip=>{const active=draft.viewports.includes(chip.dataset.vp);chip.classList.toggle('active',active);chip.setAttribute('aria-pressed',String(active));});
      saved.textContent='Website details restored in this tab. Save a setup to reuse them later.';
    }
  } catch { saved.textContent='Draft storage is unavailable. Use Save setup to keep these details.'; }
  function sync() {
    checks.forEach(id => el(id).closest('.option-tile').classList.toggle('active',el(id).checked));
    visualOptions.hidden=!el('checkVisual').checked;
    const visual=el('checkVisual').checked;
    const cross=visual && document.querySelector('input[name=compareMode]:checked').value==='cross-env';
    environments.classList.toggle('cross-environment',cross);
    if(cross) {
      document.querySelectorAll('input[name=action]').forEach(input=>{input.checked=input.value==='reference-and-test';input.closest('.option-tile').classList.toggle('active',input.checked);});
    }
    updateWorkflowControls();
    actionSelect.value=document.querySelector('input[name=action]:checked').value;
    el('comparisonStrategyGroup').classList.remove('hidden');
    el('runActionGroup').hidden=cross;
    el('baselineBanner').hidden=cross || !visual;
    if(cross) el('workflowHint').textContent='Fresh source screenshots will be compared with the staging pages in this run. Your saved baselines are not used.';
    el('checkVisual').closest('.option-tile').querySelector('.option-desc').textContent=cross?'Compare source and staging screenshots.':'Compare screenshots with a saved baseline.';
    if(!el('checkVisual').checked) {
      el('testTargetGroup').classList.add('hidden');
      el('referenceUrlsLabel').textContent='Website URLs (one per line)';
      el('referenceUrlsHelp').textContent='Use full addresses such as https://example.com. These pages stay here while you review results.';
    }
  }
  function saveDraft() {
    sync();
    try { const draft={configSlug:loadedConfigSlug,viewports:[...document.querySelectorAll('[data-vp].active')].map(c=>c.dataset.vp)}; for(const name of ['action','compareMode']) draft[name]=document.querySelector(`input[name=${name}]:checked`).value; fields.forEach(id => draft[id]=el(id).type==='checkbox'?el(id).checked:el(id).value); sessionStorage.setItem(draftKey,JSON.stringify(draft)); saved.textContent='Draft kept in this browser tab. Save a setup to reuse it later.'; }
    catch { saved.textContent='Draft could not be saved. Use Save setup before closing this page.'; }
  }
  fields.forEach(id => { el(id).addEventListener('input',saveDraft); el(id).addEventListener('change',saveDraft); });
  document.addEventListener('qualitylens:setup-loaded',saveDraft);
  document.querySelectorAll('[data-vp]').forEach(chip=>chip.addEventListener('click',saveDraft));
  document.querySelectorAll('input[name=action],input[name=compareMode]').forEach(input=>input.addEventListener('change',saveDraft));
  el('savedConfigSelect').addEventListener('change',()=>{if(!el('savedConfigSelect').value)saveDraft();});
  window.addEventListener('pagehide',saveDraft);
  sync(); updateSiteGroups();
  window.qualityLensRunOptions = () => {
    const cross=el('checkVisual').checked && document.querySelector('input[name=compareMode]:checked').value==='cross-env';
    const source=el('sourceAuthEnabled').checked;
    const target=cross ? el('targetAuthEnabled').checked : source;
    const credentials=id=>({username:el(id+'AuthUser').value.trim(),password:el(id+'AuthPass').value});
    return {shieldApplyToReference:source,shieldApplyToTest:target,
      referenceShieldAuth:source?credentials('source'):undefined,
      shieldAuth:target?credentials(cross?'target':'source'):undefined};
  };
  window.qualityLensValidate = () => {
    const cross=el('checkVisual').checked && document.querySelector('input[name=compareMode]:checked').value==='cross-env';
    for(const id of cross?['source','target']:['source']) if(el(id+'AuthEnabled').checked && !el(id+'AuthUser').value.trim()) return `Enter the ${id==='source'?'source':'staging'} Shield username or turn off Shield login.`;
    return '';
  };
  el('testUrlInput').addEventListener('input',debounce(updateSiteGroups,400));
  document.querySelectorAll('input[name=compareMode]').forEach(input=>input.addEventListener('change',updateSiteGroups));

  // Validate before the existing execution handler. Never disappear into a
  // different tab when a required input is missing.
  document.addEventListener('click', e => {
    if(!e.target.closest('#runBtn, #captureBaselineBtn')) return;
    let message='';
    const urls=el('refUrlInput').value.split('\n').map(s=>s.trim()).filter(Boolean);
    if(!urls.length) message='Enter a website URL first.';
    else if(urls.some(s=>{try { const u=new URL(s); return !['http:','https:'].includes(u.protocol)||!u.hostname; }catch{return true;}})) message='Use a full, valid website address, such as https://example.com.';
    else if(!e.target.closest('#captureBaselineBtn') && !checks.some(id=>el(id).checked)) message='Choose at least one check.';
    el('input-feedback').textContent=message;
    if(message){e.preventDefault();e.stopImmediatePropagation();tab('tab-control').click();el('refUrlInput').focus();return;}
    // The baseline action and comparison mode only matter to the visual
    // check; the server ignores them when it is off, so the user's choice is
    // left alone for the next time visual checks are turned on.
    saveDraft();
  },true);

  const reportIntro=document.createElement('div'); reportIntro.className='simple-results-intro';
  reportIntro.innerHTML='<h1>Results</h1><p id="result-context">Run a check to see reports here. Your website details remain on Check website.</p>';
  el('tab-reports').prepend(reportIntro);
  const history=document.createElement('section'); history.className='card'; history.id='recent-results';
  history.innerHTML='<h2>Previous checks</h2><p>Loading saved results…</p>'; el('tab-reports').append(history);
  async function loadHistory() {
    try {
      const r=await fetch('/api/history'); if(!r.ok) throw new Error('Could not load previous checks.');
      const runs=await r.json(); history.replaceChildren(); const title=document.createElement('h2');title.textContent='Previous checks';history.append(title);
      if(!runs.length){const p=document.createElement('p');p.textContent='No completed checks yet. Reports appear here after your first run.';history.append(p);}
      runs.forEach(run=>{const row=document.createElement('article');row.className='history-row';const h=document.createElement('h3');h.textContent=run.siteName||run.slug||'Website'; const p=document.createElement('p');p.textContent=`${new Date(run.finishedAt).toLocaleString()} · ${({'issues-found':'Issues found',completed:'Completed',failed:'Failed'+(run.error?': '+run.error:''),stopped:'Stopped'})[run.outcome]||'Completed'}`;row.append(h,p);Object.entries(run.reports||{}).forEach(([kind,url])=>{if(!url||!url.startsWith('/backstop_data/'))return;const a=document.createElement('a');a.href=url;a.target='_blank';a.rel='noopener';a.textContent=({comparison:'Visual changes',link:'Links',image:'Images',console:'Browser errors',layout:'Layout',health:'Page health',audit:'Lighthouse',consoleExcel:'Download spreadsheet'})[kind]||kind;row.append(a);});history.append(row);});
    }catch(e){history.textContent=e.message;}
  }
  async function restoreStatus() {
    try {
      const response=await fetch('/api/status'); if(!response.ok) throw new Error('Could not read check status.');
      const status=await response.json();
      updateState(status.state==='done'?'success':status.state);
      revealReports(status.reports);
      if(status.error) el('runSummary').textContent=status.error;
      if(['success','issues','done'].includes(status.state)) el('runSummary').textContent=status.state==='issues'?'Checks completed with findings. Open Results.':'Checks completed. Open Results.';
    }catch(e){el('runSummary').textContent=e.message;}
  }
  evtSource.addEventListener('open',restoreStatus);
  evtSource.addEventListener('complete',loadHistory);
  tab('tab-reports').addEventListener('click',()=>{
    el('result-context').textContent=runState==='running'?'Checking your website. Reports appear below as each check finishes. You can follow the details in Activity.':'Open a report below to review findings. Your website details remain on Check website.';
    loadHistory();
  });
  loadHistory();
  const routeToTab={'#setup':'tab-control','#results':'tab-reports','#activity':'tab-terminal'};
  function restoreTab(){const id=routeToTab[location.hash];if(id)tab(id).click();}
  for(const [hash,id] of Object.entries(routeToTab)) tab(id).addEventListener('click',()=>{
    if(location.hash!==hash)window.history[embedded?'replaceState':'pushState'](null,'',hash);
    if(embedded)parent.postMessage({type:'qualitylens:workflow-step',step:hash.slice(1)},location.origin);
  });
  window.addEventListener('popstate',restoreTab);
  restoreTab();
  if(embedded) {
    document.body.classList.add('workspace-embedded');
    for(const href of ['/assets/tokens.css','/assets/website-workflow.css']){const link=document.createElement('link');link.rel='stylesheet';link.href=href;document.head.append(link);}
    const dock=document.querySelector('.run-dock');
    document.querySelector('header').after(dock);
    tab('tab-control').textContent='Set up comparison';
    function sendSize(){parent.postMessage({type:'qualitylens:workflow-size',height:Math.ceil(document.body.getBoundingClientRect().height)+16},location.origin);}
    new ResizeObserver(sendSize).observe(document.body);
    const sendProgress=()=>parent.postMessage({type:'qualitylens:workflow-state',running:runState==='running'},location.origin);
    new MutationObserver(sendProgress).observe(el('runState'),{childList:true,subtree:true,characterData:true});
    sendProgress();
    let modalOpen=false;
    new MutationObserver(()=>{
      const open=!!document.querySelector('.modal-backdrop:not(.hidden)');
      if(open!==modalOpen){modalOpen=open;parent.postMessage({type:'qualitylens:workflow-modal',open},location.origin);}
    }).observe(document.body,{attributes:true,attributeFilter:['class'],subtree:true});
    window.addEventListener('message',event=>{
      if(event.origin!==location.origin||event.source!==parent)return;
      if(event.data?.type==='qualitylens:workflow-tab'&&['setup','results','activity'].includes(event.data.step)){
        window.history.replaceState(null,'','#'+event.data.step);restoreTab();
      }
      if(event.data?.type==='qualitylens:theme'&&['light','dark'].includes(event.data.theme)) document.documentElement.dataset.theme=event.data.theme;
      if(event.data?.type==='qualitylens:workflow-run')el('runBtn').click();
      if(event.data?.type==='qualitylens:viewport'&&Number.isFinite(event.data.height))document.documentElement.style.setProperty('--workspace-viewport-height',Math.max(320,event.data.height)+'px');
    });
    evtSource.addEventListener('complete',()=>parent.postMessage({type:'qualitylens:workflow-complete'},location.origin));
    // The comparison options are visible on a first workspace visit; existing
    // drafts and saved setups remain authoritative after that first visit.
    if(!sessionStorage.getItem(draftKey)){el('checkVisual').checked=true;sync();}
    sendSize();
  }
})();

