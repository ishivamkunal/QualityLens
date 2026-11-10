"use strict";
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const out=path.join(root,'test-results/workspace-comparison',String(Date.now()));
fs.mkdirSync(out,{recursive:true});
const sandbox=path.join(out,'app');fs.mkdirSync(sandbox);
for(const dir of ['studio','platform','engines','src','utils'])fs.cpSync(path.join(root,dir),path.join(sandbox,dir),{recursive:true,filter:p=>!p.includes('saved-configs')&&!p.includes(path.sep+'data'+path.sep)});
for(const file of ['cli.js','stealth-patch.js','package.json'])fs.copyFileSync(path.join(root,file),path.join(sandbox,file));
for(const dir of ['node_modules','forks'])fs.symlinkSync(path.join(root,dir),path.join(sandbox,dir),'junction');
const results={checks:[],axe:[]};
const listen=server=>new Promise(r=>server.listen(0,'127.0.0.1',()=>r('http://127.0.0.1:'+server.address().port)));
const traffic={source:[],target:[]};let browser,child;
const sites=['source','target'].map(kind=>http.createServer((req,res)=>{
 const expected='Basic '+Buffer.from(kind+':fixture-password').toString('base64');
 traffic[kind].push({path:req.url,hasAuth:!!req.headers.authorization,correct:req.headers.authorization===expected});
 if(req.headers.authorization!==expected){res.writeHead(401,{'WWW-Authenticate':'Basic realm="'+kind+'"'});res.end('Login required');return;}
 res.setHeader('Content-Type','text/html');res.end(`<html lang="en"><title>Comparison fixture</title><main style="font:20px Arial;padding:${kind==='target'?21:20}px"><h1>${kind} fixture</h1><p>Ready for a real comparison.</p></main></html>`);
}));
const check=name=>results.checks.push(name);
(async()=>{
 const source=await listen(sites[0]),target=await listen(sites[1]);
 const old=path.join(sandbox,'backstop_data/projects/old/runs/old-run');fs.mkdirSync(old,{recursive:true});
 fs.writeFileSync(path.join(old,'run-summary.json'),JSON.stringify({slug:'old',runId:'old-run',siteName:'Existing website comparison',finishedAt:new Date().toISOString(),outcome:'issues-found',reports:{comparison:'/backstop_data/projects/old/runs/old-run/report.html'}}));
 fs.writeFileSync(path.join(old,'report.html'),'<title>Existing report</title>Existing report');
 let base;const log=fs.createWriteStream(path.join(out,'server.log'));
 child=spawn(process.execPath,['cli.js','studio'],{cwd:sandbox,windowsHide:true,env:{...process.env,QUALITYLENS_MODE:'local',QUALITYLENS_DATA_DIR:path.join(sandbox,'workspace-data'),STUDIO_PORT:'0',VQA_SKIP_OPEN:'1',VQA_MAX_RETRIES:'0'}});
 child.stdout.on('data',x=>{log.write(x);base ||= x.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];});child.stderr.pipe(log,{end:false});
 for(let n=0;n<100&&!base;n++)await new Promise(r=>setTimeout(r,100));assert.ok(base);
 const post=async(route,data)=>{const r=await fetch(base+'/api/v3'+route,{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify(data)});assert.ok(r.ok,await r.clone().text());return r.json();};
 await post('/projects',{name:'Workspace project',url:source});
 browser=await chromium.launch();const page=await browser.newPage({viewport:{width:1440,height:1000},bypassCSP:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(base);await page.getByRole('button',{name:'Check website',exact:true}).first().waitFor();
 await page.locator('#nav [data-page=visual]').click();
 const frame=page.frameLocator('#website-frame');
 await frame.locator('#refUrlInput').waitFor();
 await frame.locator('body.workspace-embedded').waitFor();
 assert.equal(await page.getByRole('link',{name:'Engine studio',exact:true}).count(),0);
 await frame.locator('#checkVisual').check();
 await frame.locator('input[name=compareMode][value=cross-env]').check();
 await frame.locator('#siteNameInput').fill('Unified comparison');
 await frame.locator('#refUrlInput').fill(source+'/page');await frame.locator('#testUrlInput').fill(target);
 for(const kind of ['source','target']){await frame.locator('#'+kind+'AuthEnabled').check();await frame.locator('#'+kind+'AuthUser').fill(kind);await frame.locator('#'+kind+'AuthPass').fill('fixture-password');}
 for(const id of ['checkLinks','checkImages','checkConsole','checkLayout','runAudit'])await frame.locator('#'+id).uncheck();
 const chips=frame.locator('[data-vp]');for(let i=0;i<await chips.count();i++){const chip=chips.nth(i);const wanted=await chip.getAttribute('data-vp')==='desktop';if((await chip.getAttribute('class')).includes('active')!==wanted)await chip.click();}
 await frame.locator('#saveConfigBtn').click();await frame.locator('#presetNameModalInput').fill('Unified saved setup');await frame.locator('#confirmSaveModalBtn').click();await frame.locator('#savePresetModal.hidden').waitFor({state:'attached'});
 assert.equal(await frame.locator('#savedConfigSelect').inputValue(),'unified-saved-setup');
 check('Full native site-to-site form and separate credentials are inside the dashboard');
 await page.locator('#nav [data-page=runs]').click();await page.getByRole('link',{name:'Existing website comparison',exact:true}).waitFor();
 await page.locator('#nav [data-page=visual]').click();assert.equal(await frame.locator('#refUrlInput').inputValue(),source+'/page');assert.equal(await frame.locator('#targetAuthPass').inputValue(),'fixture-password');
 check('Existing reports appear in Runs; navigating away preserves form and in-memory credentials');
 await page.locator('#new-run').click();
 let status;results.states=[];
 for(let n=0;n<480;n++){
  status=await (await fetch(base+'/api/status')).json();
  if(results.states.at(-1)!==status.state)results.states.push(status.state);
  if(status.state==='error'||(status.reports.qa&&['success','issues'].includes(status.state)))break;
  await new Promise(r=>setTimeout(r,250));
 }
 assert.notEqual(status.state,'error',status.error);assert.ok(status.reports.qa,JSON.stringify(status));
 for(const kind of ['source','target'])assert.ok(traffic[kind].some(r=>r.correct&&r.path==='/page'));
 assert.ok(traffic.source.every(r=>!r.hasAuth||r.correct)&&traffic.target.every(r=>!r.hasAuth||r.correct));
 check('Dashboard Run checks executes native comparison with matching paths and origin-scoped credentials');
 await page.locator('[data-workflow-tab=results]').click();await frame.locator('#tab-reports').waitFor({state:'visible'});
 await page.reload();await frame.locator('#tab-reports').waitFor({state:'visible'});
 await page.locator('[data-workflow-tab=setup]').click();assert.equal(await frame.locator('#refUrlInput').inputValue(),source+'/page');
 await page.goBack();await frame.locator('#tab-reports').waitFor({state:'visible'});
 check('Setup/results routes survive refresh and browser Back; website URLs persist');
 await page.locator('[data-workflow-tab=setup]').click();
 for(const [width,theme] of [[1440,'light'],[798,'light'],[390,'light'],[1440,'dark']]){
  await page.setViewportSize({width,height:1000});await page.waitForTimeout(300);
  if(theme==='dark'){await page.locator('#theme').click();await frame.locator('html[data-theme=dark]').waitFor();}
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);assert.equal(overflow,false);
  const childFrame=page.frames().find(f=>f.url().includes('workspace=1'));
  assert.equal(await childFrame.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.screenshot({path:path.join(out,'workspace-'+width+'-'+theme+'.png'),fullPage:true});
  for(const doc of [page,childFrame]){
   await doc.addScriptTag({path:require.resolve('axe-core')});
   const violations=await doc.evaluate(async()=>{
    const audit=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}});
    return audit.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}));
   });
   results.axe.push({width,theme,document:doc===page?'workspace':'comparison',violations});
  }
 }
 const report=await browser.newPage();await report.goto(base+status.reports.qa);await report.locator('.snapshot').first().waitFor();assert.equal(await report.locator('#back-results').getAttribute('href'),'/#visual-results');await report.close();
 check('Native report opens and returns to the dashboard results route');
 await page.route('**/api/history',route=>route.fulfill({status:503,contentType:'application/json',body:'{}'}));
 await page.locator('#nav [data-page=runs]').click();await page.locator('#refresh').click();await page.getByRole('alert').filter({hasText:'Website check history could not load'}).waitFor();
 await page.unroute('**/api/history');await page.locator('#retry').click();await page.getByRole('link',{name:'Existing website comparison',exact:true}).waitFor();
 check('Missing website history is explicit and retry restores it');
 assert.deepEqual(errors,[]);results.traffic=traffic;results.reportURL=base+status.reports.qa;
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2));
 assert.ok(results.axe.every(r=>!r.violations.length),'Accessibility violations: see results.json');
 console.log(JSON.stringify({out,checks:results.checks,axeScans:results.axe.length},null,2));
})().catch(e=>{results.error=e.stack;fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2));console.error(e);process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();if(child)child.kill();for(const server of sites){server.closeAllConnections();await new Promise(r=>server.close(r));}});
