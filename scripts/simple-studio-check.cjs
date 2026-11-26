const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const out=path.join(root,'test-results','simple-studio');
fs.mkdirSync(out,{recursive:true});
const sandbox=fs.mkdtempSync(path.join(root,'.tmp','simple-studio-'));
let child,browser,fixture,protectedFixture;
const results=[];
(async()=>{
  for(const dir of ['studio','platform','engines','src','utils']) fs.cpSync(path.join(root,dir),path.join(sandbox,dir),{recursive:true,filter:src=>!src.includes('saved-configs')});
  for(const file of ['cli.js','stealth-patch.js','package.json']) fs.copyFileSync(path.join(root,file),path.join(sandbox,file));
  fs.symlinkSync(path.join(root,'node_modules'),path.join(sandbox,'node_modules'),'junction');
  if(fs.existsSync(path.join(root,'forks','backstopjs'))) fs.symlinkSync(path.join(root,'forks'),path.join(sandbox,'forks'),'junction');
  let changed=false;
  let sourceReceivedAuth=false, protectedRequests=0;
  fixture=http.createServer((req,res)=>{
    if(req.headers.authorization) sourceReceivedAuth=true;
    if(req.url==='/missing'){res.writeHead(404);res.end('Missing');return;}
    res.setHeader('Content-Type','text/html');
    res.end(`<!doctype html><html lang="en"><title>Studio fixture</title><body style="font:20px Arial;background:${changed?'#b5d3f0':'white'};color:#111"><main><h1>${changed?'Changed heading':'Original heading'}</h1><p>Deterministic local fixture</p><a href="/missing">Broken link</a><img src="/missing" alt="Test image"><script>console.error('Intentional fixture error')</script></main></body></html>`);
  });
  await new Promise(r=>fixture.listen(7917,'127.0.0.1',r));
  protectedFixture=http.createServer((req,res)=>{
    if(req.headers.authorization!=='Basic '+Buffer.from('fixture-user:fixture-password').toString('base64')) {res.writeHead(401,{'WWW-Authenticate':'Basic realm="Staging"'});res.end('Protected');return;}
    protectedRequests++;
    res.setHeader('Content-Type','text/html');res.end('<html lang="en"><title>Protected fixture</title><h1>Authenticated staging</h1></html>');
  });
  await new Promise(r=>protectedFixture.listen(7918,'127.0.0.1',r));
  const log=fs.openSync(path.join(out,'server.log'),'w');
  child=spawn(process.execPath,['cli.js','studio'],{cwd:sandbox,env:{...process.env,QUALITYLENS_MODE:'local',STUDIO_PORT:'7916',VQA_SKIP_OPEN:'1',VQA_MAX_RETRIES:'1'},windowsHide:true,stdio:['ignore',log,log]});
  const base='http://127.0.0.1:7916';
  for(let i=0;i<60;i++){try{if((await fetch(base+'/health')).ok)break;}catch{} await new Promise(r=>setTimeout(r,250));}
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1050}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/engines?legacy=1');
  await page.locator('#advanced-toggle').waitFor();
  assert.equal(await page.locator('.tab-item:visible').count(),3);
  await page.locator('#runBtn').click();
  await page.getByText('Enter a website URL first.',{exact:true}).waitFor();
  await page.locator('#siteNameInput').fill('Studio regression');
  await page.locator('#refUrlInput').fill('http://127.0.0.1:7917');
  await page.reload();
  await page.locator('#advanced-toggle').waitFor();
  assert.equal(await page.locator('#refUrlInput').inputValue(),'http://127.0.0.1:7917');
  results.push('URL survives refresh; three default tabs; inline missing-URL feedback');
  await page.locator('#saveConfigBtn').click();
  await page.locator('#presetNameModalInput').fill('Regression saved setup');
  await page.locator('#confirmSaveModalBtn').click();
  await page.locator('#savePresetModal.hidden').waitFor({state:'attached'});
  assert.equal(await page.locator('#savedConfigSelect').inputValue(),'regression-saved-setup');
  await page.reload();await page.locator('#advanced-toggle').waitFor();
  await page.waitForFunction(()=>document.querySelector('#savedConfigSelect').value==='regression-saved-setup');
  assert.equal(await page.locator('#refUrlInput').inputValue(),'http://127.0.0.1:7917');
  results.push('Saved setup, selected identity, and URL survive reload');
  await page.addScriptTag({path:require.resolve('axe-core')});
  for(const width of [1440,390]){
    await page.setViewportSize({width,height:1050});
    for(const id of ['tab-control','tab-reports','tab-terminal']){
      await page.locator(`[data-tab=${id}]`).click();
      const audit=await page.evaluate(async()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,violations:(await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}))}));
      fs.writeFileSync(path.join(out,`${width}-${id}.json`),JSON.stringify(audit,null,2));
      await page.screenshot({path:path.join(out,`${width}-${id}.png`),fullPage:true});
      assert.equal(audit.scrollWidth,width);assert.deepEqual(audit.violations,[]);
    }
  }
  results.push('Six desktop/mobile states: no selected automated accessibility violations or page overflow');
  if(process.env.QUALITYLENS_SETUP_ONLY==='1') {
    await page.locator('[data-tab=tab-control]').click();
    await page.locator('#checkVisual').check();
    await page.locator('input[name=compareMode][value=cross-env]').check();
    await page.locator('#testUrlInput').fill('http://127.0.0.1:7918');
    await page.locator('#targetAuthEnabled').check();
    await page.locator('#advanced-toggle').click();
    for(const summary of await page.locator('.setup-setting > summary').all())await summary.click();
    assert.equal(await page.locator('#baseline-action').isVisible(),false);
    for(const width of [1440,798,390]) {
      await page.setViewportSize({width,height:1000});
      const audit=await page.evaluate(async()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,violations:(await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}))}));
      if(audit.scrollWidth!==width)console.log(JSON.stringify(await page.evaluate(()=>[...document.querySelectorAll('body *')].filter(e=>e.getClientRects().length&&e.getBoundingClientRect().right>innerWidth+1).map(e=>({tag:e.tagName,id:e.id,class:e.className,right:e.getBoundingClientRect().right})).slice(0,15))));
      assert.equal(audit.scrollWidth,width);assert.deepEqual(audit.violations,[]);
      await page.screenshot({path:path.join(out,`${width}-comparison-setup.png`),fullPage:true});
    }
    await page.locator('input[name=compareMode][value=baseline]').check();
    await page.locator('#baseline-action').selectOption('reference');
    assert.equal(await page.locator('input[name=action][value=reference]').isChecked(),true);
    assert.equal(await page.locator('#testTargetGroup').isVisible(),false);
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(out,'layout-results.json'),JSON.stringify({passed:true,widths:[1440,798,390],checks:['three navigation tabs','inline comparison and credentials','conditional baseline action','responsive layout','selected axe rules'],errors},null,2));
    console.log('Setup layout and interaction checks passed.');
    return;
  }
  await page.setViewportSize({width:1440,height:1050});
  await page.locator('[data-tab=tab-control]').click();
  await page.locator('#advanced-toggle').click();
  await page.locator('.setup-setting').filter({hasText:'Browser & capture settings'}).locator('summary').first().click();
  for(const name of ['phone','iPad']) await page.locator(`[data-vp=${name}]`).click();
  await page.locator('#delayInput').fill('100');
  await page.locator('[data-tab=tab-control]').click();
  await page.locator('#runBtn').click();
  await page.locator('[data-tab=tab-reports][aria-selected=true]').waitFor();
  let status;
  async function waitRun(){const deadline=Date.now()+240000; do{await new Promise(r=>setTimeout(r,500));status=await(await fetch(base+'/api/status')).json();}while(status.state==='running'&&Date.now()<deadline);assert.ok(['success','issues'].includes(status.state),JSON.stringify(status));return status;}
  await waitRun();
  for(const kind of ['link','image','console','layout']) assert.ok(status.reports[kind],`${kind} report missing: ${JSON.stringify(status)}`);
  assert.equal(status.state,'issues');
  assert.ok(status.findings.links>0);assert.ok(status.findings.console>0);assert.ok(status.findings.images>0);
  results.push({journey:'Real original engines: link/image/console/layout',status});
  await page.reload();await page.locator('#advanced-toggle').waitFor();
  await page.locator('[data-tab=tab-reports]').click();
  await page.locator('#viewLinkReportBtn:not(.hidden)').waitFor();
  await page.locator('#recent-results a').first().waitFor();
  assert.equal((await fetch(base+status.reports.link)).status,200);
  await page.screenshot({path:path.join(out,'completed-results.png'),fullPage:true});
  results.push('Results, report links and website restored after reload');
  // Keep the second journey small: one viewport and visual checks only.
  const spec={siteName:'Visual regression',urlsRaw:'http://127.0.0.1:7917',template:'minimal',action:'reference-and-test',compareMode:'baseline',viewportLabels:['desktop'],checkVisual:true,checkLinks:false,checkImages:false,checkConsole:false,checkLayout:false,runAudit:false,delay:100};
  const post=body=>fetch(base+'/api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post(spec)).status,202); await waitRun();
  function pngs(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?pngs(path.join(dir,e.name)):e.name.endsWith('.png')?[path.join(dir,e.name)]:[]);}
  const refs=pngs(path.join(sandbox,'backstop_data','projects')).filter(p=>p.includes(path.sep+'reference'+path.sep));
  assert.ok(refs.length);const crypto=require('node:crypto');const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');const before=refs.map(hash);
  changed=true;assert.equal((await post(spec)).status,202);await waitRun();
  assert.deepEqual(refs.map(hash),before,'Ordinary repeat must not overwrite baseline');
  assert.equal(status.state,'issues');assert.ok(status.findings.visual>0);
  results.push('Repeated visual run preserves baseline bytes and detects changed heading');
  assert.equal((await fetch(base+'/api/baseline-status?config=visual-regression').then(r=>r.json())).exists,true);
  assert.equal((await post({...spec,action:'audit-only',checkVisual:false,runAudit:true})).status,202);
  await waitRun();assert.ok(status.reports.audit,'Lighthouse report missing');
  results.push('Lighthouse audit produces a retrievable report');
  await page.locator('[data-tab=tab-control]').click();
  for(const id of ['checkLinks','checkImages','checkConsole','checkLayout','runAudit']) await page.locator('#'+id).uncheck();
  await page.locator('#checkVisual').check();
  await page.locator('input[name=compareMode][value=cross-env]').check();
  await page.locator('#testUrlInput').fill('http://127.0.0.1:7918');
  assert.equal(await page.locator('#runActionGroup').isVisible(),false);
  assert.equal(await page.locator('#baselineBanner').isVisible(),false);
  await page.locator('#targetAuthEnabled').check();
  await page.locator('#targetAuthUser').fill('fixture-user');
  await page.locator('#targetAuthPass').fill('fixture-password');
  await page.locator('#runBtn').click();
  await page.locator('[data-tab=tab-reports][aria-selected=true]').waitFor();
  await waitRun();
  assert.ok(protectedRequests>0,'Staging must receive credentials');
  assert.equal(sourceReceivedAuth,false,'Public source must not receive staging credentials');
  for(const file of ['runtime-config.json','runtime-backstop.json']) assert.ok(!fs.readFileSync(path.join(sandbox,file),'utf8').includes('fixture-password'));
  assert.ok(!fs.readFileSync(path.join(out,'server.log'),'utf8').includes('fixture-password'));
  await page.locator('[data-tab=tab-control]').click();
  for(const width of [1440,798,390]) {
    await page.setViewportSize({width,height:1000});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.screenshot({path:path.join(out,`${width}-comparison-setup.png`),fullPage:true});
  }
  await page.reload(); await page.locator('#targetAuthPass').waitFor({state:'attached'});
  assert.equal(await page.locator('#targetAuthPass').inputValue(),'');
  assert.ok(!(await page.evaluate(()=>JSON.stringify(sessionStorage))).includes('fixture-password'));
  results.push('Protected staging capture authenticates; source stays unauthenticated; secrets absent from configs/logs/draft; comparison controls responsive');
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({results,errors,sandbox},null,2));
  console.log(JSON.stringify({results,errors},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await browser?.close();child?.kill();await new Promise(r=>fixture?fixture.close(r):r());await new Promise(r=>protectedFixture?protectedFixture.close(r):r());});
