import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';import {pathToFileURL,fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
test('actual patched JARVIS API requires auth and keeps existing health route working',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-live32-'));let server;
 try{const src=path.join(dir,'src'),dataDir=path.join(dir,'data');await fs.mkdir(src);await fs.mkdir(dataDir);await fs.writeFile(path.join(dir,'package.json'),'{"type":"module"}');await fs.writeFile(path.join(dir,'index.html'),'<title>JARVIS</title>');
 const patch=spawnSync('python3',[path.join(root,'scripts','patch.py'),'server',path.join(root,'tests','server-pass6.js'),path.join(src,'server.js')],{encoding:'utf8'});assert.equal(patch.status,0,patch.stderr);
 for(const item of ['agent-core.mjs','backup-core.mjs','game-adapter.mjs','game-engine.mjs','intelligence-api.mjs','mcp-client.mjs','mcp-demo-server.mjs','rl-eval.mjs'])await fs.copyFile(path.join(root,'src',item),path.join(src,item));await fs.mkdir(path.join(src,'rl'));await fs.copyFile(path.join(root,'src','rl','train.py'),path.join(src,'rl','train.py'));
 await fs.writeFile(path.join(src,'inference.js'),'export async function getInferenceStatus(){return {ready:false}};export async function generateAssistantReply(){return {reply:""}}');
 await fs.writeFile(path.join(src,'agent-protocol.js'),'export function agentCapabilities(){return {}};export class AgentHandoffStore{async list(){return []};async submit(){return {}}}');
 await fs.writeFile(path.join(src,'store.js'),'export class JsonWorkspaceStore{async getWorkspace(){return {revision:0,workspace:{}}};async putWorkspace(){return {revision:1}}}');
 const {createJarvisServer}=await import(pathToFileURL(path.join(src,'server.js')).href);server=createJarvisServer({config:{rootDir:dir,dataDir,authMode:'development',devToken:'safe-local-token',host:'127.0.0.1',port:0}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
 let response=await fetch(base+'/api/health');assert.equal(response.status,200);assert.equal((await response.json()).ok,true);
 response=await fetch(base+'/api/intelligence/status');assert.equal(response.status,401);
 response=await fetch(base+'/api/intelligence/status',{headers:{Authorization:'Bearer safe-local-token'}});assert.equal(response.status,200);assert.equal((await response.json()).features.gameEnvironment,true);
 response=await fetch(base+'/api/intelligence/game/reset',{method:'POST',headers:{Authorization:'Bearer safe-local-token','Content-Type':'application/json'},body:'{}'});assert.equal(response.status,200);
 response=await fetch(base+'/api/intelligence/game/step',{method:'POST',headers:{Authorization:'Bearer safe-local-token','Content-Type':'application/json'},body:JSON.stringify({action:'right'})});assert.equal(response.status,200);assert.equal((await response.json()).observation.steps,1);
 response=await fetch(base+'/api/intelligence/context',{method:'POST',headers:{Authorization:'Bearer safe-local-token','Content-Type':'application/json','Origin':'https://evil.invalid'},body:'{}'});assert.equal(response.status,403);
 }finally{if(server)await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true});}
});
