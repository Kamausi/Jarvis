import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createJarvisServer} from '../src/server.js';

const base=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
// Pin the actual uploaded Pass 33 build; do not rewrite the homepage on integration.
const ORIGINAL_SHA = 'c3bcf6f0042dac24fd2f632bccc50d0e33ea96c2b39cda81f6d76da300629008';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const listen = server => new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
const close = server => new Promise(resolve=>server.close(resolve));

test('original dashboard layout and the approved Pass 51 face, renderer and palette are pinned',async()=>{
 const original=await readFile(path.join(base,'docs/pass33-original-index.html'),'utf8');
 const current=await readFile(path.join(base,'index.html'),'utf8');
 assert.equal(sha256(original),ORIGINAL_SHA);
 const dashboard = /function dashboardPage\(\)[\s\S]*?\n<\/div>`}/;
 assert.ok(current.match(dashboard));
 assert.equal(current.match(dashboard)[0], original.match(dashboard)[0]);
 // Hashes are of complete elements from the approved Emerald release.
 for (const [id, tag, expected] of [
  ['jarvisBustPointData','script','a9b927e8dfc7997310b0f601c02690df6ba60656c8aac735707eeb09c2dcf4d5'],
  ['jarvisBustRenderer','script','ce17a3a25e1c707d5a062cae6f05dfe64be86c00286cb77d88268ad2f3f07502'],
  ['jarvis-pass51-emerald','style','7d2ee5e42083dbfafdcc983ad2465f6cb5c6014aa23a99852c9f239cbfe4d05c'],
 ]) {
  const element=current.match(new RegExp(`<${tag} id="${id}"[^>]*>[\\s\\S]*?</${tag}>`));
  assert.ok(element, id);
  assert.equal(sha256(element[0]), expected, id);
 }
});

test('integrated dashboard, separate full bust, and workbench serve without replacing each other',async()=>{
 const data=await mkdtemp(path.join(tmpdir(),'jarvis-pass39-layout-'));
 const server=createJarvisServer({config:{rootDir:base,dataDir:data,host:'127.0.0.1',port:0,devToken:'test-secret',authMode:'development',mcpPort:1}});
 try{
  const port=await listen(server),origin=`http://127.0.0.1:${port}`;
  const root=await fetch(origin+'/');
  assert.equal(root.status,200);
  assert.equal(sha256(Buffer.from(await root.arrayBuffer())),sha256(await readFile(path.join(base,'index.html'))));
  const health=await fetch(origin+'/api/health');assert.equal(health.status,200);
  assert.equal((await health.json()).service,'jarvis-api');
  const work=await fetch(origin+'/workbench/');assert.equal(work.status,200);
  const workHtml=await work.text();assert.match(workHtml,/Agent Tasks|MCP Workbench/i);
  assert.match(workHtml,/agent-api/);
  const neural=await fetch(origin+'/neural-bust/');assert.equal(neural.status,200);
  const bust=await neural.text();assert.match(bust,/LIP INTERFACE/);
  assert.match(bust,/39000|39,000/);
  assert.equal(neural.headers.get('x-frame-options'),'SAMEORIGIN');
  const bad=await fetch(origin+'/workbench/',{method:'POST'});assert.equal(bad.status,405);
 }finally{await close(server);await rm(data,{recursive:true,force:true});}
});

test('agent API proxy stays loopback, forwards token, blocks cross-origin writes',async()=>{
 const data=await mkdtemp(path.join(tmpdir(),'jarvis-pass38-proxy-'));
 const gateway=createServer(async (req,res)=>{
  const chunks=[];for await(const part of req)chunks.push(part);
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({url:req.url,auth:req.headers.authorization,body:Buffer.concat(chunks).toString()}));
 });
 const port=await listen(gateway);
 const server=createJarvisServer({config:{rootDir:base,dataDir:data,host:'127.0.0.1',port:0,devToken:'test-secret',authMode:'development',mcpPort:port}});
 try{
  const mainPort=await listen(server),origin=`http://127.0.0.1:${mainPort}`;
  let r=await fetch(origin+'/agent-api/health',{headers:{Authorization:'Bearer my-temporary-workbench-token'}});
  assert.equal(r.status,200);let obj=await r.json();
  assert.equal(obj.url,'/api/health');
  assert.equal(obj.auth,'Bearer my-temporary-workbench-token');
  r=await fetch(origin+'/agent-api/mcp/inspect',{method:'POST',headers:{Origin:'https://unauthorized.example','Content-Type':'application/json'},body:'{}'});
  assert.equal(r.status,403);
  r=await fetch(origin+'/agent-api/mcp/inspect',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"id":"sample"}'});
  assert.equal(r.status,200);obj=await r.json();
  assert.equal(obj.url,'/api/mcp/inspect');assert.equal(obj.body,'{"id":"sample"}');
  r=await fetch(origin+'/agent-api/%2e%2e%2fprivate');
  assert.equal(r.status,403);
 }finally{await close(server);await close(gateway);await rm(data,{recursive:true,force:true});}
});
