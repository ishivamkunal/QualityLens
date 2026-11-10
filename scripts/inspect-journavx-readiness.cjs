'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const stabilize = require('../forks/backstopjs/core/qualitylens/stabilize');
const sandbox = path.resolve(process.argv[2]);
const cfg=JSON.parse(fs.readFileSync(path.join(sandbox,'runtime-backstop.json')));
const out=path.dirname(sandbox);
(async()=>{
  const launch={...cfg.engineOptions,headless:true,ignoreDefaultArgs:['--headless'],args:[...cfg.engineOptions.args,'--headless=new']};
  delete launch.browser; delete launch.contextOptions; delete launch.gotoParameters; delete launch.waitTimeout; delete launch.launchOptions;
  const browser=await chromium.launch(launch);
  try{
    const page=await browser.newPage({...cfg.engineOptions.contextOptions,viewport:cfg.viewports[0]});
    await require(path.join(sandbox,'engines/visual/runtime/runtime-before'))(page,cfg.scenarios[0],cfg.viewports[0],true);
    const response=await page.goto('https://www.journavx.com/',{waitUntil:'domcontentloaded',timeout:45000});
    const details={status:response.status()};
    await require(path.join(sandbox,'engines/visual/runtime/runtime-handler'))(page,cfg.scenarios[0],cfg.viewports[0]);
    try{details.stability=await stabilize(page,cfg.stabilization);}catch(e){details.error=e.message;}
    details.images=await page.evaluate(()=>[...document.images].filter(img=>!img.complete||!img.naturalWidth).map(img=>({src:img.currentSrc||img.src,loading:img.loading,complete:img.complete,attrs:[...img.attributes].map(a=>[a.name,a.value]),rect:img.getBoundingClientRect().toJSON(),parent:img.parentElement.outerHTML.slice(0,900)})));
    details.hidden=await page.evaluate(()=>[...document.querySelectorAll('main *,[data-aos]')].filter(el=>getComputedStyle(el).opacity==='0'&&el.getBoundingClientRect().height>40).slice(0,12).map(el=>({tag:el.tagName,class:el.className,rect:el.getBoundingClientRect().toJSON()})));
    await page.screenshot({path:path.join(out,'homepage-inspection.png'),fullPage:true});
    fs.writeFileSync(path.join(out,'homepage-inspection.json'),JSON.stringify(details,null,2));console.log(JSON.stringify(details,null,2));
  } finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
