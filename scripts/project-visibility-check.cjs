const {chromium}=require('playwright');
const {start}=require('../studio/platform-server');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
  const root=fs.mkdtempSync(path.resolve('.tmp/project-visibility-'));
  const app=start({port:7918,dataRoot:root});let browser;
  try {
    await new Promise(r=>app.server.listening?r():app.server.once('listening',r));
    browser=await chromium.launch();const page=await browser.newPage();
    await page.goto('http://127.0.0.1:7918');
    await page.locator('[data-page=runs]').first().click();
    await page.locator('#new-run').click();
    await page.locator('#project-form [name=name]').fill('Visible website');
    await page.locator('#project-form [name=url]').fill('http://localhost:3000');
    await page.locator('#project-form button').filter({hasText:'Create project'}).click();
    await page.locator('.project-info').getByText('Visible website',{exact:true}).waitFor();
    assert.equal(new URL(page.url()).hash,'#overview');
    await page.reload();await page.locator('.project-info').getByText('Visible website',{exact:true}).waitFor();
    await page.locator('#new-run').click();
    assert.equal(await page.locator('#run-project option:checked').textContent(),'Visible website');
    console.log('PASS: website created from Runs is visible immediately, persists after reload, and is selected for the next run.');
  }finally{await browser?.close();await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
