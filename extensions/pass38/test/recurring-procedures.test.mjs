import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {createWorkbench} from '../server.mjs';

async function environment(fn){
 let now=1000000,wb=null;
 const dir=await mkdtemp(join(tmpdir(),'jarvis-recurring-')),token='local-recurring-test',calls=[];
 const tool={name:'get_status',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:true}};
 const connection={id:'clock',url:'http://127.0.0.1:4009/mcp',allowReadOnlyTools:[tool.name]};
 let simulate=null;
 const adapter={inspect:async()=>[tool],execute:async(...args)=>{calls.push(args);if(simulate)return await simulate();return {structuredContent:{ready:true},content:[]};}};
 async function boot(){
  wb=createWorkbench({connections:[connection],adapter,secret:token,jobStore:join(dir,'jobs.json'),scheduleOptions:{clock:()=>now,autoStart:false}});
  await new Promise(resolve=>wb.server.listen(0,'127.0.0.1',resolve));
 }
 async function req(route,body,auth=token){
  const res=await fetch('http://127.0.0.1:'+wb.server.address().port+'/api/'+route,{method:body?'POST':'GET',headers:{'content-type':'application/json',authorization:'Bearer '+auth},...(body?{body:JSON.stringify(body)}:{})});
  return {code:res.status,...await res.json()};
 }
 async function finish(id){
  for(let i=0;i<200;i++){const j=await wb.jobs.get(id);if(['completed','failed','cancelled','interrupted'].includes(j.status))return j;await sleep(6);}
  throw Error('Job did not finish');
 }
 const plan={title:'Check service',steps:['a','b'].map(id=>({id,serverId:'clock',toolName:'get_status',args:{},verify:{pointer:'/ready',equals:true}}))};
 try{
  await boot();const j=await wb.jobs.create(plan);await wb.jobs.start(j.id);await finish(j.id);
  const {procedure}=await req('procedures',{project:'Test',referenceJobId:j.id});
  const promoted=(await req('procedures/'+procedure.id+'/promote',{version:1})).procedure;
  const body={procedure:procedure.id,revision:promoted.revision,version:1,policy:1,input:{},minutes:1,budget:2};
  await fn({body,calls,req,finish,tool,clock:minute=>{now+=minute*60000;},get wb(){return wb;},simulate:f=>{simulate=f;},restart:async()=>{await wb.close();await boot();}});
 }finally{await wb?.close();await rm(dir,{recursive:true,force:true});}
}
const route='recurring-procedures';
test('bounded authenticated schedule persists across restart, coalesces missed slots and runs a pinned procedure once per occurrence',()=>environment(async e=>{
 const {body,req}=e;
 assert.equal((await req(route,body,'bad')).code,401);
 for(const pair of [{budget:61},{minutes:0},{version:2},{policy:0},{revision:0},{shell:'no'}])assert.ok((await req(route,{...body,...pair})).code>=400);
 const item=(await req(route,body)).item;
 assert.equal((await req(route,body)).item.id,item.id);
 e.clock(10);await Promise.all([e.wb.schedules.tick(),e.wb.schedules.tick()]);let row=e.wb.schedules.get(item.id);
 assert.equal(row.cursor,1);await e.finish(row.last_job);assert.equal(e.calls.length,4);
 await e.restart();await e.wb.schedules.tick();row=e.wb.schedules.get(item.id);assert.equal(row.cursor,1);assert.equal(e.calls.length,4);
 e.clock(1);await e.wb.schedules.tick();await e.finish(e.wb.schedules.get(item.id).last_job);await e.wb.schedules.tick();
 assert.equal(e.wb.schedules.get(item.id).mode,'finished');e.clock(5);await e.wb.schedules.tick();assert.equal(e.calls.length,6);
 const renewed=(await req(route,{...body,after:item.id})).item;
 assert.notEqual(renewed.id,item.id);assert.equal(renewed.cursor,0);
 assert.equal((await req(route,{...body,after:item.id})).item.id,renewed.id);
}));
test('revocation during a running read stops subsequent steps, prevents resumption, and stale controls fail',()=>environment(async e=>{
 const {item}=await e.req(route,e.body);let release,started;
 const begun=new Promise(ok=>started=ok),gate=new Promise(ok=>release=ok);
 e.simulate(async()=>{started();await gate;return {structuredContent:{ready:true}};});
 e.clock(1);await e.wb.schedules.tick();await begun;
 assert.equal((await e.req(route+'/'+item.id+'/revoke',{epoch:0})).code,409);
 const result=await e.req(route+'/'+item.id+'/revoke',{epoch:1});assert.equal(result.item.mode,'revoked');
 release();await e.finish(e.wb.schedules.get(item.id).last_job);
 assert.equal(e.calls.length,3);assert.equal((await e.req(route+'/'+item.id+'/resume',{epoch:2})).code,409);
}));
test('policy/contract changes and an ambiguous crash suspend scheduling without replay',()=>environment(async e=>{
 const first=(await e.req(route,e.body)).item;
 const {item:paused}=await e.req(route+'/'+first.id+'/pause',{epoch:1});
 e.clock(5);await e.wb.schedules.tick();assert.equal(e.calls.length,2);
 const {item:resumed}=await e.req(route+'/'+first.id+'/resume',{epoch:paused.epoch});assert.equal(resumed.mode,'active');
 // Simulate process loss immediately after durable slot reservation, before a job checkpoint.
 e.wb.schedules.db.prepare('UPDATE recurring_procedure SET claim=1,cursor=1 WHERE id=?').run(first.id);
 await e.restart();e.clock(1);await e.wb.schedules.tick();assert.equal(e.wb.schedules.get(first.id).mode,'review');assert.equal(e.calls.length,2);
 const second=(await e.req(route,{...e.body,minutes:2})).item;
 e.tool.annotations.readOnlyHint=false;e.clock(2);await e.wb.schedules.tick();assert.equal(e.wb.schedules.get(second.id).mode,'review');assert.equal(e.calls.length,2);
 e.tool.annotations.readOnlyHint=true;
 const third=(await e.req(route,{...e.body,minutes:3})).item;
 await e.req('procedures/policy',{project:'Test',expectedVersion:1});e.clock(3);await e.wb.schedules.tick();
 assert.equal(e.wb.schedules.get(third.id).mode,'review');assert.equal(e.calls.length,2);
}));
