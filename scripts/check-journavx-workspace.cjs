'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {start}=require('../studio/platform-server');
const out=path.resolve('test-results/journavx-workspace/'+Date.now());
fs.mkdirSync(out,{recursive:true});
(async()=>{
 const app=start({port:0,dataRoot:path.join(out,'data'),env:{...process.env,QUALITYLENS_MODE:'local'}});
 await new Promise(r=>app.server.listening?r():app.server.once('listening',r));
 const base='http://127.0.0.1:'+app.server.address().port;
 const request=async(route,data)=>{const res=await fetch(base+route,{method:data?'POST':'GET',headers:data?{'Content-Type':'application/json',Origin:base}:undefined,body:data?JSON.stringify(data):undefined});const result=await res.json();if(!res.ok)throw Error(JSON.stringify(result));return result;};
 try{
  // Loading the engine entry mirrors the CLI's existing common launch patch.
  await fetch(base+'/engines?legacy=1');
  const project=await request('/api/v3/projects',{name:'JOURNAVX isolated live check',url:'https://www.journavx.com/'});
  const queued=await request('/api/v3/runs',{projectId:project.id,type:'visual',browser:'chromium',viewport:{width:1440,height:1000}});
  let run;
  for(let i=0;i<180;i++){run=await request('/api/v3/runs/'+queued.id);if(!['running','queued'].includes(run.status))break;await new Promise(r=>setTimeout(r,500));}
  fs.writeFileSync(path.join(out,'evidence.json'),JSON.stringify({base,project,run},null,2));
  console.log(JSON.stringify({out,status:run.status,summary:run.summary,capture:run.capture,artifacts:run.artifacts},null,2));
 }finally{await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
