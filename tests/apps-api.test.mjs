import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createJarvisServer} from '../src/server.js';
async function appServer(fn){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis33-server-'));const root=path.join(dir,'public');await fs.mkdir(root);await fs.writeFile(path.join(root,'index.html'),'<title>JARVIS</title>');
 const server=createJarvisServer({config:{host:'127.0.0.1',port:0,rootDir:root,dataDir:path.join(dir,'data'),authMode:'development',devToken:'local-test-token',provider:'auto',llamaUrl:'http://127.0.0.1:1',ollamaUrl:'http://127.0.0.1:2',inferenceTimeoutMs:100}});
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const base=`http://127.0.0.1:${server.address().port}`;
 const req=async(route,method='GET',body,headers={})=>{const r=await fetch(base+route,{method,headers:{Authorization:'Bearer local-test-token',...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json()}};
 try{await fn({base,req})}finally{await new Promise(ok=>server.close(ok));await fs.rm(dir,{recursive:true,force:true})}
}
test('catalog accessible only to authenticated owner and origin spoof rejected',()=>appServer(async({base,req})=>{
 assert.equal((await fetch(base+'/api/apps/catalog')).status,401);
 const c=await req('/api/apps/catalog');assert.equal(c.status,200);assert.equal(c.data.apps.length,6);
 const bad=await req('/api/apps/install','POST',{appId:'local-notes',requestKey:'notes-install'}, {Origin:'https://evil.example'});assert.equal(bad.status,403);
}));
test('File Vault capability reports integrated availability without claiming model inference',()=>appServer(async({req})=>{
 const r=await req('/api/apps/status');assert.equal(r.status,200);assert.equal(r.data.capabilities['vault.read'],true);assert.equal(r.data.capabilities['model.inference'],false);
}));
test('actual installed notes, checklist, and widgets persist through authenticated API',()=>appServer(async({req})=>{
 let r=await req('/api/apps/install','POST',{appId:'local-notes',requestKey:'notes-install'});assert.equal(r.status,200);
 r=await req('/api/apps/local-notes/records','POST',{key:'n1',expectedRevision:0,data:{title:'Hello',body:'From API'}});assert.equal(r.status,200);
 r=await req('/api/apps/local-notes/records');assert.equal(r.data.records[0].data.title,'Hello');
 r=await req('/api/widgets/place','POST',{appId:'local-notes',widgetId:'recent-note',slot:'dashboard'});assert.equal(r.status,200);
 r=await req('/api/widgets');assert.equal(r.data.widgets[0].appId,'local-notes');
 r=await req('/api/apps/install','POST',{appId:'project-checklist',requestKey:'task-install',approvedCapabilities:['workspace.tasks']});assert.equal(r.status,200);
 r=await req('/api/apps/project-checklist/tasks','POST',{action:'add',text:'Ship the unified build',expectedRevision:0});assert.equal(r.status,200);
 r=await req('/api/apps/project-checklist/tasks');assert.equal(r.data.tasks[0].text,'Ship the unified build');
}));
test('catalog-only integration stays unavailable and plugin directory never implies connection',()=>appServer(async({req})=>{
 const a=await req('/api/apps/install','POST',{appId:'ask-my-documents',requestKey:'request-doc-ai',approvedCapabilities:['model.inference','vault.read']});assert.equal(a.status,409);
 const p=await req('/api/plugins');assert.equal(p.status,200);assert.ok(p.data.plugins.length>=20);assert.ok(p.data.plugins.every(x=>x.status==='catalogue-only'));
}));
