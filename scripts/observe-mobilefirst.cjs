const {chromium}=require('playwright');
const fs=require('fs');
(async()=>{
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--remote-debugging-port=9335']});
 const page=await browser.newPage({viewport:{width:1440,height:1000}});
 await page.goto('https://www.webmobilefirst.com/en/',{waitUntil:'domcontentloaded',timeout:60000});
 fs.mkdirSync('docs/mobilefirst-study',{recursive:true});
 await page.screenshot({path:'docs/mobilefirst-study/website.png',fullPage:true});
 console.log(JSON.stringify({url:page.url(),title:await page.title(),scripts:await page.locator('script[src]').evaluateAll(nodes=>nodes.map(n=>n.src))}));
 await new Promise(r=>setTimeout(r,240000));
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
