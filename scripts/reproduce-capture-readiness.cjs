"use strict";
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const lazy = require('../engines/visual/stabilizer/lazy-load-detector');
const stabilize = require('../forks/backstopjs/core/qualitylens/stabilize');
const out = path.resolve('test-results/capture-readiness');
fs.mkdirSync(out, {recursive:true});
(async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:900,height:600}});
    await page.setContent(`<!doctype html><style>body{margin:0}.space{height:1600px}#lazy{height:300px;background:#eee}</style><h1>Capture readiness fixture</h1><div class="space"></div><section id="lazy">NOT LOADED</section><script>new IntersectionObserver(entries=>{for(const e of entries)if(e.isIntersecting)setTimeout(()=>{e.target.textContent='LOADED CONTENT';e.target.style.background='#b7d4ed'},180)}).observe(document.querySelector('#lazy'))</script>`);
    await lazy(page);
    const text = await page.locator('#lazy').innerText();
    await page.screenshot({path:path.join(out,'before-lazy.png'),fullPage:true});
    await page.setContent('<title>Access Denied</title><h1>Access Denied</h1>You do not have permission to access this server. Reference #123 https://errors.edgesuite.net/123');
    let denialAccepted = true;
    try { await stabilize(page,{timeout:1200,quietMs:100}); } catch (_) { denialAccepted=false; }
    const result={lazyText:text,lazyContentMissed:text!=='LOADED CONTENT',denialAccepted};
    fs.writeFileSync(path.join(out,'before.json'),JSON.stringify(result,null,2));
    console.log(result);
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
