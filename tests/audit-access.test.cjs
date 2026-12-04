const { listenSafe } = require('./helpers/listen.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {runLighthouseAudits} = require('../engines/audit/lighthouse-runner');
const {USER_AGENT} = require('../utils/browser-profile');
test('audit refuses HTTP and soft-200 denial pages instead of returning scores', {timeout:120000}, async()=>{
  const requests=[];
  const server=http.createServer((req,res)=>{
    requests.push({path:req.url,ua:req.headers['user-agent'],language:req.headers['accept-language']});
    res.writeHead(req.url==='/denied'?403:200,{'Content-Type':'text/html'});
    res.end('<title>Access Denied</title><h1>Access Denied</h1>You do not have permission to access this server. Reference #fixture https://errors.edgesuite.net/fixture');
  });
  await listenSafe(server);
  try{
    const base='http://127.0.0.1:'+server.address().port;
    const results=await runLighthouseAudits([base+'/denied',base+'/soft-denied'],{categories:['accessibility']});
    assert.equal(results.length,2);
    for(const result of results){assert.match(result.error,/Website access\/capture failed/);assert.equal(result.scores,undefined);}
    assert.ok(requests.filter(r=>r.path==='/denied'||r.path==='/soft-denied').every(r=>r.ua===USER_AGENT&&r.language.startsWith('en-US')));
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
