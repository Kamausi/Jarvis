import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {createJarvisServer} from '../src/server.js';
async function withAPI(fn){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis33-integrated-'));const server=createJarvisServer({config:{host:'127.0.0.1',port:0,rootDir:process.cwd(),dataDir:path.join(dir,'data'),authMode:'development',devToken:'trusted-local-only',provider:'auto'}});await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const base='http://127.0.0.1:'+server.address().port;const call=async(route,opt={})=>{const r=await fetch(base+route,{...opt,headers:{Authorization:'Bearer trusted-local-only',...(opt.body?{'Content-Type':'application/json'}:{})}});return{status:r.status,data:await r.json()}};try{await fn({call,base})}finally{await new Promise(ok=>server.close(ok));await fs.rm(dir,{force:true,recursive:true})}}
test('downloads and intelligence share the same authenticated process as Apps',()=>withAPI(async({call,base})=>{
 for(const route of ['/api/downloads','/api/intelligence/status','/api/apps','/api/plugins']){const r=await call(route);assert.equal(r.status,200,route)}
 for(const route of ['/api/downloads','/api/intelligence/status','/api/apps'])assert.equal((await fetch(base+route)).status,401);
}));
test('File Vault and Trust Kernel are available through existing JARVIS routes',()=>withAPI(async({call})=>{
 const a=await call('/api/files/status'),b=await call('/api/trust/status');assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(a.data.cloudUpload,false);
}));
test('File Vault saves local text, and File Reader uses selected approved references',()=>withAPI(async({call})=>{
 const save=await call('/api/files/save',{method:'POST',body:JSON.stringify({name:'pass33-note.md',content:'JARVIS private local file'})});assert.equal(save.status,201);
 const r=await call('/api/files/search?q=pass33-note');assert.equal(r.status,200);const ref=r.data.items[0].ref;
 const view=await call('/api/files/preview?ref='+ref);assert.equal(view.status,200);assert.equal(view.data.text,'JARVIS private local file');
 const install=await call('/api/apps/install',{method:'POST',body:JSON.stringify({appId:'file-reader',requestKey:'reader-install-33',approvedCapabilities:['vault.read']})});assert.equal(install.status,200);
}));
