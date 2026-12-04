const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const waitForStability=require('../engines/visual/stabilizer/visual-stability');
const waitForViewport=require('../engines/visual/stabilizer/viewport-settle');
// Browser launch plus the deliberate stability timeout can exceed 15 s when
// the whole suite runs in parallel; the assertions, not the clock, matter.
test('legacy stabilizer reports DOM churn honestly and accepts the actual phone width',{timeout:45000},async()=>{
  const browser=await chromium.launch();
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.setContent('<title>Changing fixture</title><p id="clock"></p><script>setInterval(()=>document.querySelector("#clock").textContent=Date.now(),20)</script>');
    const start=Date.now(); await waitForViewport(page,390);
    assert.ok(Date.now()-start<1000,'phone must not wait for a hard-coded desktop viewport');
    assert.equal((await waitForStability(page)).domSettled,false,'timeout must not be logged as settled');
  }finally{await browser.close();}
});
