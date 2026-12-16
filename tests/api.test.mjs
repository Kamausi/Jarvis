import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {handleDownloads,shutdownDownloads} from '../src/download-api.mjs';
import {DownloadManager} from '../src/download-manager.mjs';
import {fixture,temp,waitFor} from './helpers.mjs';
async function apiContext(t){const f=await fixture(),root=await temp(),m=new DownloadManager({root,allowedOrigins:[f.origin],chunkSize:32768});await m.ready;
 const server=http.createServer(async(req,res)=>{if(req.headers.authorization!=='Bearer test'){res.writeHead(401);res.end();return;}await handleDownloads(req,res,new URL(req.url,'http://localhost'),{uid:'local-dev',mode:'development'},{dataDir:root},m);});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await m.close();await f.close();await fs.rm(root,{recursive:true,force:true});});
 return {...f,m,base,send:async(route,body,headers={})=>fetch(base+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer test',...(body?{'Content-Type':'application/json'}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})})};}
test('API requires auth and rejects foreign origins plus form writes',async t=>{const{base,send,url}=await apiContext(t);assert.equal((await fetch(base+'/api/downloads')).status,401);assert.equal((await send('/api/downloads')).status,200);assert.equal((await send('/api/downloads',{url,networkConsent:true},{Origin:'https://attacker.invalid'})).status,403);assert.equal((await send('/api/downloads',{url,networkConsent:true},{'Content-Type':'text/plain'})).status,415);});
test('owner API supports real create, list, receipt and authenticated file reads',async t=>{const{send,url,ctl,m}=await apiContext(t);const r=await send('/api/downloads',{url,networkConsent:true});assert.equal(r.status,202);const{job}=await r.json();await waitFor(()=>m.get('local-dev',job.id),j=>j.status==='completed');const data=await (await send('/api/downloads')).json();assert.equal(data.jobs.length,1);assert.equal(data.capabilities.androidDualNetwork,false);assert.equal((await send('/api/downloads/'+job.id+'/receipt')).status,200);const saved=await send('/api/downloads/'+job.id+'/file');assert.deepEqual(Buffer.from(await saved.arrayBuffer()),ctl.data);assert.equal((await send('/api/downloads/'+job.id+'/cancel',{})).status,403);});
test('unknown routes return 404 and arbitrary network destinations are not accepted',async t=>{const{send,url}=await apiContext(t);assert.equal((await send('/api/downloads/nonsense')).status,404);assert.equal((await send('/api/downloads',{url,networkConsent:true,networkIds:['127.0.0.1']})).status,400);});
test('additive patch exposes Downloads through real preexisting JARVIS authentication',async t=>{
 const dir=await temp();await fs.mkdir(path.join(dir,'src'));await fs.writeFile(path.join(dir,'package.json'),'{"type":"module"}');
 for(const name of ['server.js','store.js','inference.js','agent-protocol.js'])await fs.copyFile(new URL('./fixtures/pass6/src/'+name,import.meta.url),path.join(dir,'src',name));
 for(const name of ['download-api.mjs','download-manager.mjs','download-http.mjs','download-security.mjs'])await fs.copyFile(new URL('../src/'+name,import.meta.url),path.join(dir,'src',name));
 execFileSync('python3',['scripts/patch.py','server',path.join(dir,'src/server.js'),path.join(dir,'src/server.js')]);
 const {createJarvisServer}=await import(pathToFileURL(path.join(dir,'src/server.js')));
 const{shutdownDownloads:close}=await import(pathToFileURL(path.join(dir,'src/download-api.mjs')));
 const server=createJarvisServer({env:{},config:{devToken:'test',dataDir:path.join(dir,'data'),rootDir:dir}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 try{const base=`http://127.0.0.1:${server.address().port}`;assert.equal((await fetch(base+'/api/downloads')).status,401);for(const route of ['/api/downloads','/api/state'])assert.equal((await fetch(base+route,{headers:{Authorization:'Bearer test'}})).status,200);}
 finally{server.closeAllConnections();await new Promise(r=>server.close(r));await close();await fs.rm(dir,{recursive:true,force:true});}
});
