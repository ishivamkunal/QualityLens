const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const stabilize = require('../../core/qualitylens/stabilize');
const assertAccess = require('../../core/qualitylens/page-access');
test('capture readiness: scroll observers, deferred assets, timeouts and denial pages', {timeout:45000}, async t => {
  const out = path.resolve(__dirname,'../../test-results/readiness-'+Date.now());
  fs.mkdirSync(out,{recursive:true});
  const server = http.createServer((req,res) => {
    if(req.url==='/never.svg') return;
    if(req.url.startsWith('/late.svg')) return setTimeout(()=>{res.setHeader('Content-Type','image/svg+xml');res.end('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#b7d4ed"/></svg>');},900);
    res.setHeader('Content-Type','text/html');
    res.end('<title>Fixture</title><h1>Fixture</h1>');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch();
  try {
    await t.test('mobile scroll exposes deferred sections and returns to top',async()=>{
      const page=await browser.newPage({viewport:{width:390,height:600}});
      await page.goto(base);
      await page.setContent(`<html style="scroll-behavior:smooth!important"><style>body{margin:0}.space{height:1600px}#lazy{height:300px;background:#eee}</style><div class="space"></div><section id="lazy">NOT LOADED</section><script>new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting)setTimeout(()=>{e.target.textContent='LOADED CONTENT';e.target.style.background='#b7d4ed'},180)}).observe(document.querySelector('#lazy'))</script>`);
      const evidence=await stabilize(page,{timeout:7000,quietMs:300});
      assert.equal(await page.locator('#lazy').innerText(),'LOADED CONTENT');
      assert.equal(await page.evaluate(()=>scrollY),0);
      assert.equal(await page.evaluate(()=>document.documentElement.style.scrollBehavior),'smooth');
      assert.equal(evidence.ready,true);
      const image=PNG.sync.read(await page.screenshot({path:path.join(out,'loaded-mobile.png'),fullPage:true}));
      const offset=(1700*image.width+10)*4;
      assert.deepEqual([...image.data.slice(offset,offset+3)],[183,212,237]);
      fs.writeFileSync(path.join(out,'lazy-evidence.json'),JSON.stringify(evidence,null,2));
      await page.close();
    });
    await t.test('waits for lazy image decode and CSS backgrounds',async()=>{
      const page=await browser.newPage(); await page.goto(base);
      await page.setContent(`<style>#hero{height:200px;background-image:url('${base}/late.svg?background')}</style><div id="hero"></div><img width="120" height="80" loading="lazy" src="${base}/late.svg">`,{waitUntil:'domcontentloaded'});
      const started=Date.now();
      const result=await stabilize(page,{timeout:3500,quietMs:100,scrollLazy:false});
      assert.equal(result.ready,true);
      assert.equal(await page.locator('img').evaluate(img=>img.naturalWidth),120);
      assert.ok(Date.now()-started>=500,'must await the delayed image rather than skip loading=lazy');
      await page.close();
    });
    await t.test('pending assets and unmasked mutations fail capture',async()=>{
      const page=await browser.newPage(); await page.goto(base);
      await page.setContent(`<img width="120" height="80" src="${base}/never.svg">`,{waitUntil:'domcontentloaded'});
      await assert.rejects(stabilize(page,{timeout:600,quietMs:100,scrollLazy:false}),/did not stabilize/);
      await page.goto(base);
      await page.setContent('<p id="changing"></p><script>setInterval(()=>document.querySelector("#changing").textContent=Date.now(),20)</script>',{waitUntil:'domcontentloaded'});
      await assert.rejects(stabilize(page,{timeout:600,quietMs:100,scrollLazy:false}),/did not stabilize/);
      await page.close();
    });
    await t.test('off-canvas carousel images do not block the visible capture',async()=>{
      const page=await browser.newPage(); await page.goto(base);
      await page.setContent(`<style>body{overflow-x:hidden}</style><h1>Visible page</h1><img style="position:absolute;left:5000px;width:120px;height:80px" loading="lazy" src="${base}/never.svg">`,{waitUntil:'domcontentloaded'});
      const result=await stabilize(page,{timeout:1000,quietMs:100,scrollLazy:false});
      assert.equal(result.ready,true);
      await page.close();
    });
    await t.test('HTTP 429 and soft-200 Akamai denial cannot become baselines',async()=>{
      const page=await browser.newPage();
      await page.setContent('<title>Access Denied</title><h1>Access Denied</h1>You do not have permission to access this server. Reference #123 https://errors.edgesuite.net/123');
      await assert.rejects(stabilize(page,{strict:false}),/Website access\/capture failed/);
      await assert.rejects(stabilize(page,false),/Website access\/capture failed/);
      await page.setContent('<title>Real site</title><main>Content</main>');
      await assert.rejects(assertAccess(page,429),/HTTP 429/);
      assert.equal((await assertAccess(page,200)).title,'Real site');
      await page.close();
    });
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(r=>server.close(r)); }
});
