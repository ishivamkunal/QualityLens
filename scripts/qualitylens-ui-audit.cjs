const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const assert = require('node:assert/strict');
const baseUrl = 'http://127.0.0.1:7892';
let studio;
const out = path.resolve('docs/browserstack-study/evidence', process.env.AUDIT_PHASE || 'before');
fs.mkdirSync(out, { recursive: true });
(async () => {
 studio = spawn(process.execPath, ['-e', "require('./studio/server').start()"], {cwd:path.resolve('.'),env:{...process.env,STUDIO_PORT:'7892',VQA_SKIP_OPEN:'1'},stdio:'ignore',windowsHide:true});
 for(let i=0;i<30;i++) {
  try { if((await fetch(baseUrl+'/api/status')).ok) break; } catch {}
  await new Promise(r=>setTimeout(r,200));
 }
 const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--remote-debugging-port=9333'] });
 const context = await browser.newContext({viewport: {width:1440,height:1000}});
 const page = await context.newPage();
 const errors = [];
 page.on('pageerror', e => errors.push(e.message));
 await page.goto(baseUrl);
 await page.locator('#advanced-toggle').waitFor();
 await page.locator('#advanced-toggle').click();
 await page.locator('#checkVisual').check();
 await page.locator('#visual-options summary').click();
 await page.addScriptTag({path:require.resolve('axe-core')});
 const scans = [];
 for (const width of [1440,390]) {
  await page.setViewportSize({width,height:1000});
  for (const id of ['tab-control','tab-urls','tab-gate','tab-engine','tab-terminal','tab-reports']) {
   await page.locator(`[data-tab="${id}"]`).click();
   await page.screenshot({path:path.join(out,`${width}-${id}.png`),fullPage:true});
   const result = await page.evaluate(async()=>{
    const a=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}});
    return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,overflowElements:[...document.querySelectorAll('body *')].filter(e=>e.getClientRects().length && e.getBoundingClientRect().right>innerWidth && !e.closest('.nav-tabs')).map(e=>({tag:e.tagName,id:e.id,class:e.className,right:e.getBoundingClientRect().right})),violations:a.violations.map(v=>({id:v.id,impact:v.impact,description:v.description,helpUrl:v.helpUrl,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})),inputs:[...document.querySelectorAll('input:not([type=hidden]),textarea,select')].filter(e=>e.getClientRects().length).map(e=>({id:e.id,labels:e.labels?.length||0,ariaLabel:e.getAttribute('aria-label')}))};
   });
   scans.push({tab:id,...result});
  }
 }
 await page.setViewportSize({width:1440,height:1000});
 await page.locator('#saveConfigBtn').click();
 await page.keyboard.press('Escape');
 const escapeCloses=await page.locator('#savePresetModal').evaluate(e=>e.classList.contains('hidden'));
 const dialogSemantics=await page.locator('#savePresetModal').evaluate(e=>({role:e.getAttribute('role'),ariaModal:e.getAttribute('aria-modal')}));
 if(escapeCloses) await page.locator('#saveConfigBtn').click();
 await page.screenshot({path:path.join(out,'save-dialog.png'),fullPage:true});
 await page.locator('#cancelSaveModalBtn').click();
 await page.locator('[data-tab="tab-control"]').click();
 await page.locator('#siteNameInput').fill('<img src=x onerror="window.auditProbe=1">');
 await page.locator('#saveConfigBtn').click();
 const htmlInjection=await page.locator('#presetEngineSummary img').count();
 const handlerExecuted=await page.evaluate(()=>window.auditProbe===1);
 await page.locator('#cancelSaveModalBtn').click();
 await page.locator('#siteNameInput').fill('');
 await page.locator('[data-tab="tab-control"]').click();
 await page.locator('[data-tab="tab-control"]').focus();
 await page.keyboard.press('ArrowRight');
 const keyboardTab=await page.locator('[data-tab="tab-reports"]').getAttribute('aria-selected');
 await page.locator('[data-tab="tab-engine"]').click();
 const chip=page.locator('[data-vp="desktop"]');
 const pressedBefore=await chip.getAttribute('aria-pressed');
 await chip.focus(); await page.keyboard.press('Space');
 const keyboardChip=(await chip.getAttribute('aria-pressed'))!==pressedBefore;
 await chip.click();
 await page.locator('#saveConfigBtn').click();
 await page.locator('#closeSaveModalBtn').focus(); await page.keyboard.press('Shift+Tab');
 const focusTrapped=await page.locator('#confirmSaveModalBtn').evaluate(e=>document.activeElement===e);
 await page.locator('#cancelSaveModalBtn').click();
 const focusRestored=await page.locator('#saveConfigBtn').evaluate(e=>document.activeElement===e);
 const invalidSlugStatus=(await fetch(baseUrl+'/api/configs/bad%5Cslug')).status;
 const escapedStaticStatus=(await fetch(baseUrl+'/backstop_data/..%5Cbackstop_data-sibling%5Cprobe')).status;
 // Nonempty preset-manager fixture is intercepted in this browser only.
 await page.route('**/api/configs**', route => {
  const payload=route.request().url().endsWith('/api/configs') ? [{slug:'audit-fixture',name:'Audit fixture'}] : {name:'<img src=x onerror="window.auditProbe=2">',formData:{urlsRaw:'http://localhost/',template:'custom',checkVisual:true}};
  return route.fulfill({contentType:'application/json',body:JSON.stringify(payload)});
 });
 await page.locator('#openPresetStudioBtn').click();
 await page.locator('#presetGrid .preset-card').waitFor();
 const presetFixture={rendered:await page.locator('#presetGrid').innerText(),imageElements:await page.locator('#presetGrid img').count(),loadAction:await page.locator('#presetGrid button').first().getAttribute('onclick')};
 const modalAxe=await page.evaluate(async()=>({violations:(await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>v.id)}));
 await page.keyboard.press('Escape');
 const result={environment:{browser:await browser.version(),testedWidths:[1440,390],url:baseUrl,axeVersion:require('axe-core/package.json').version},scans,errors,escapeCloses,dialogSemantics,htmlInjection,handlerExecuted,keyboardTab,keyboardChip,focusTrapped,focusRestored,invalidSlugStatus,escapedStaticStatus,presetFixture,modalAxe};
 fs.writeFileSync(path.join(out,'ui-audit.json'),JSON.stringify(result,null,2));
 if(process.env.AUDIT_PHASE === 'after') {
  assert.ok(scans.every(s=>s.violations.length===0 && s.width===s.scrollWidth));
  assert.deepEqual(errors,[]); assert.equal(escapeCloses,true); assert.equal(dialogSemantics.role,'dialog');
  assert.equal(htmlInjection,0); assert.equal(handlerExecuted,false); assert.equal(keyboardTab,'true');
  assert.equal(keyboardChip,true); assert.equal(focusTrapped,true); assert.equal(focusRestored,true);
  assert.equal(invalidSlugStatus,400); assert.equal(escapedStaticStatus,403);
  assert.equal(presetFixture.imageElements,0); assert.ok(presetFixture.loadAction.includes('audit-fixture'));
  assert.deepEqual(modalAxe.violations,[]);
 }
 console.log(JSON.stringify({...result,scans:scans.map(s=>({tab:s.tab,width:s.width,scrollWidth:s.scrollWidth,violations:s.violations.map(v=>({id:v.id,nodes:v.nodes.length,impact:v.impact}))}))},null,2));
 // Keep an isolated browser available briefly for passive REA inspection.
 await new Promise(r=>setTimeout(r,Number(process.env.AUDIT_HOLD_MS)||0));
 await browser.close();
 studio.kill();
})().catch(e=>{studio?.kill();console.error(e);process.exit(1)});
