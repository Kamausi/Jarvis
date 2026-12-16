import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbench} from '../server.mjs';

const clock={name:'get_info',annotations:{readOnlyHint:true},inputSchema:{type:'object'}};
const writer={name:'edit_data',annotations:{readOnlyHint:false},inputSchema:{type:'object'}};
const connections=[{id:'demo_local',url:'http://127.0.0.1:3999/mcp',allowReadOnlyTools:['get_info']}];
const steps=(tools=['get_info'])=>({title:'Quick test',steps:tools.map((toolName,i)=>({id:'s'+i,serverId:'demo_local',toolName,args:{}}))});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function withApp(fn,{mutations=false}={}){
 const dir=await mkdtemp(join(tmpdir(),'jarvis38-http-'));
 const invoked=[];
 const adapter={inspect:async()=>[clock,writer],execute:async(_id,name)=>{invoked.push(name);return {content:[{type:'text',text:name}]};},close:async()=>{}};
 const wb=createWorkbench({connections,adapter,mutations,approvalSecret:'a-very-long-approval-secret',secret:'api-protected',jobStore:join(dir,'state.json')});
 await new Promise(resolve=>wb.server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+wb.server.address().port;
 const request=async(path,body,headers={})=>{
 const res=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',authorization:'Bearer api-protected',...headers},body:body===undefined?undefined:JSON.stringify(body)});
 return {code:res.status,body:await res.json()};};
 try{await fn({request,base,invoked,dir});}finally{await wb.close();await rm(dir,{recursive:true,force:true});}
}
async function poll(request,id,want){for(let n=0;n<100;n++){const x=await request('/api/jobs/'+id);if(x.body.job.status===want)return x.body.job;await delay(15);}throw Error('Timed out for '+want);}
test('HTTP task create, start, inspect, list, persist and complete',async()=>withApp(async({request,base,invoked,dir})=>{
 const unauthorized=await fetch(base+'/api/jobs');assert.equal(unauthorized.status,401);
 const health=await request('/api/health');assert.equal(health.body.tasksEnabled,true);
 const created=await request('/api/jobs',steps(['get_info','get_info']));assert.equal(created.code,201);const id=created.body.job.id;
 const started=await request(`/api/jobs/${id}/start`,{});assert.equal(started.code,200);
 const done=await poll(request,id,'completed');assert.deepEqual(invoked,['get_info','get_info']);assert.equal(done.cursor,2);
 const list=await request('/api/jobs');assert.equal(list.body.items.length,1);
 const disk=JSON.parse(await readFile(join(dir,'state.json'),'utf8'));assert.equal(disk.jobs[0].status,'completed');
}));
test('HTTP approval cannot bypass mutation policy or passphrase',async()=>withApp(async({request,invoked})=>{
 const created=await request('/api/jobs',steps(['edit_data']));const id=created.body.job.id;await request(`/api/jobs/${id}/start`,{});
 const awaiting=await poll(request,id,'awaiting_approval');assert.equal(awaiting.cursor,0);
 const forbidden=await request(`/api/jobs/${id}/approve`,{}, {'X-Jarvis-Approval':'incorrect'});assert.equal(forbidden.code,403);assert.equal(invoked.length,0);
 const good=await request(`/api/jobs/${id}/approve`,{}, {'X-Jarvis-Approval':'a-very-long-approval-secret'});assert.equal(good.code,200);
 const done=await poll(request,id,'completed');assert.equal(done.cursor,1);assert.equal(invoked.length,1);
 const replay=await request(`/api/jobs/${id}/approve`,{}, {'X-Jarvis-Approval':'a-very-long-approval-secret'});assert.equal(replay.code,403);
},{mutations:true}));
test('HTTP rejects arbitrary unconfigured servers and unknown task ids',async()=>withApp(async({request})=>{
 const invalid=await request('/api/jobs',{title:'bad',steps:[{serverId:'unknown',toolName:'get_info',args:{}}]});assert.equal(invalid.code,400);
 const missing=await request('/api/jobs/00000000-0000-0000-0000-000000000000');assert.equal(missing.code,404);
}));
