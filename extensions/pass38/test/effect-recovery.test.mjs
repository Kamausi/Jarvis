import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createWorkbench} from '../server.mjs';
import {EffectLedger} from '../effect-ledger.mjs';
import {contractFingerprint} from '../../../src/workflow-contract.mjs';

const tick=()=>new Promise(resolve=>setTimeout(resolve,15));
async function waitFor(get,match){
 for(let i=0;i<180;i++){const row=await get();if(match(row))return row;await tick();}
 throw Error('Expected state did not arrive');
}
function client(origin,auth='private-test-owner'){
 return async(path,body,admin=false)=>{
  const res=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+auth,
   'content-type':'application/json',...(admin?{'x-jarvis-approval':'private-test-approval'}:{})},body:body===undefined?null:JSON.stringify(body)});
  return {status:res.status,...await res.json()};
 };
}
for(const mode of ['keyed','unkeyed'])test('hard crash after the upstream write: '+mode,async t=>{
 const dir=await mkdtemp(join(tmpdir(),'jarvis-effect-'));const keys=new Set();let writes=0,lookups=0,child,port;
 const upstream=createServer(async(req,res)=>{
  let body='';for await(const piece of req)body+=piece;const {name,args}=JSON.parse(body);
  if(name==='set_status'){
   writes++;keys.add(args.operationId);
   // The service committed; the gateway never receives a network response.
   return;
  }
  lookups++;res.end(JSON.stringify({structuredContent:{operationId:args.operationId,applied:keys.has(args.operationId)}}));
 });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const up='http://127.0.0.1:'+upstream.address().port;
 async function start(){
  child=fork(new URL('./fixtures/effect-host.mjs',import.meta.url),[join(dir,'jobs.json'),up,mode],{stdio:['ignore','ignore','pipe','ipc']});
  [port]=await once(child,'message');return client('http://127.0.0.1:'+port);
 }
 async function kill(){
  if(!child||child.exitCode!==null||child.signalCode)return;
  const gone=once(child,'exit');child.kill('SIGKILL');await gone;
 }
 t.after(async()=>{await kill();upstream.closeAllConnections();await new Promise(done=>upstream.close(done));await rm(dir,{recursive:true,force:true});});
 let request=await start();
 const j=await request('/api/jobs',{title:'Set status',steps:[{serverId:'records',toolName:'set_status',args:{value:'ready'}}]});
 const path='/api/jobs/'+j.job.id;
 const poll=status=>waitFor(()=>request(path),r=>r.job.status===status);
 await request(path+'/start',{});await poll('awaiting_approval');await request(path+'/approve',{},true);
 await waitFor(()=>writes,n=>n===1);
 await kill();request=await start();const interrupted=await poll('interrupted');
 assert.ok(interrupted.job.steps[0].effect.operation);assert.equal(writes,1);
 assert.equal(interrupted.job.steps[0].effect.phase,'UNCERTAIN');
 const checked=await request(path+'/reconcile',{});
 assert.equal(checked.job.status,'interrupted');
 assert.equal(checked.job.steps[0].effect.phase,mode==='keyed'?'COMMITTED':'ESCALATED');
 assert.equal(writes,1);
 const history=await request(path+'/trajectory');
 assert.equal(history.complete,true);
 assert.equal(JSON.stringify(history).includes('ready'),false);
 assert.deepEqual(history.steps[0].transactions.map(item=>item.phase),['AUTHORIZED','PENDING','IN_FLIGHT','UNCERTAIN',mode==='keyed'?'COMMITTED':'ESCALATED']);
 assert.equal((await client('http://127.0.0.1:'+port,'wrong-token')(path+'/trajectory')).status,401);
 await request(path+'/resume',{acknowledgeSideEffects:true});
 await poll('awaiting_approval');await request(path+'/approve',{},true);
 const final=await poll(mode==='keyed'?'completed':'failed');
 if(mode==='keyed'){assert.equal(lookups,1);assert.equal(final.job.steps[0].effect.state,'confirmed');}
 else{assert.match(final.job.error,/replay is blocked/i);assert.equal(lookups,0);}
 assert.equal(writes,1);
});

test('direct operation binds arguments across new approvals and retries; bounded dispatch retains the provider key',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'jarvis-effect-http-'));const dispatched=[];let drop=true;
 const schema={type:'object',properties:{operationId:{type:'string'},value:{type:'string'}}};
 const adapter={inspect:async()=>[{name:'edit',inputSchema:schema}],execute:async(_,__,args)=>{
  dispatched.push(args.operationId);if(drop)throw Error('Wire disconnected');return {content:[{type:'text',text:'saved'}]};
 }};
 const wb=createWorkbench({jobStore:join(dir,'jobs'),connections:[{id:'s',url:'http://127.0.0.1:3999/mcp',
  effectContracts:[{tool:'edit',keyArgument:'operationId',retentionSeconds:60}]}],adapter,secret:'private-test-owner',approvalSecret:'private-test-approval',mutations:true});
 await new Promise(resolve=>wb.server.listen(0,'127.0.0.1',resolve));const req=client('http://127.0.0.1:'+wb.server.address().port);
 t.after(async()=>{await wb.close();await rm(dir,{recursive:true,force:true});});
 await req('/api/mcp/inspect',{id:'s'});
 const b={id:'s',toolName:'edit',requestId:'current-request-id',args:{value:'Ready'}};
 const run=async body=>{const grant=await req('/api/mcp/approval',body,true);assert.equal(grant.status,200);
  return req('/api/mcp/call',{...body,approvalId:grant.approvalId});};
 assert.equal((await run(b)).effect.state,'uncertain');
 assert.equal((await run({...b,args:{value:'Changed'}})).status,409);
 assert.equal((await req('/api/mcp/effect',{requestId:b.requestId})).effect.attempts,1);
 drop=false;assert.equal((await run(b)).effect.state,'confirmed');
 assert.equal((await run(b)).effect.state,'confirmed');assert.equal(dispatched.length,2);assert.equal(dispatched[0],dispatched[1]);
 drop=true;const next={...b,requestId:'another-request-id'};
 for(let n=0;n<3;n++)assert.equal((await run(next)).status,502);
 assert.equal((await run(next)).status,409);assert.equal(dispatched.length,5);
});

test('configured plugin must separately hold a pinned current read; owner and other plugin routes stay inaccessible',async t=>{
 const read={name:'get_status',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:true}}, write={name:'edit'};
 const conn={id:'s',url:'http://127.0.0.1:3999/mcp',allowReadOnlyTools:[read.name]};
 const key='separate-plugin-credential';const env={JARVIS_PLUGIN_VIEWER:key,JARVIS_PLUGIN_EMPTY:'another-plugin-credential'};
 let calls=0,revoke=false,reassign=false;
 const wb=createWorkbench({secret:'private-test-owner',approvalSecret:'private-test-approval',connections:[conn],plugins:[
  {id:'viewer',tokenEnv:'JARVIS_PLUGIN_VIEWER',grants:[{serverId:'s',toolName:'get_status',contract:contractFingerprint(conn,read)}]},
  {id:'installed',tokenEnv:'JARVIS_PLUGIN_EMPTY'}],pluginEnv:env,
  adapter:{inspect:async()=>{if(revoke)delete env.JARVIS_PLUGIN_VIEWER;return [read,write];},
   execute:async()=>{calls++;
    if(reassign){delete env.JARVIS_PLUGIN_VIEWER;env.JARVIS_PLUGIN_EMPTY=key;}
    return{content:[{type:'text',text:'Ready'}]};}}});
 await new Promise(resolve=>wb.server.listen(0,'127.0.0.1',resolve));t.after(()=>wb.close());
 const url='http://127.0.0.1:'+wb.server.address().port,owner=client(url),viewer=client(url,key),empty=client(url,env.JARVIS_PLUGIN_EMPTY);
 const b={serverId:'s',toolName:'get_status',args:{}};
 assert.equal((await viewer('/api/mcp/approval',{},true)).status,403);
 assert.equal((await viewer('/api/health')).status,403);
 assert.equal((await owner('/api/plugin/call',b)).status,401);
 assert.deepEqual((await empty('/api/plugin/grants')).reads,[]);
 assert.equal((await empty('/api/plugin/call',b)).status,403);
 assert.equal((await viewer('/api/plugin/call',{...b,toolName:'edit'})).status,403);
 assert.equal((await viewer('/api/plugin/call',{...b,owner:true})).status,400);
 assert.equal((await viewer('/api/plugin/call',b)).status,200);
 assert.equal((await owner('/api/events')).events[0].pluginId,'viewer');
 read.inputSchema.properties.changed={type:'boolean'};assert.equal((await viewer('/api/plugin/call',b)).status,403);
 delete read.inputSchema.properties.changed;revoke=true;assert.equal((await viewer('/api/plugin/call',b)).status,401);
 assert.equal(calls,1);
 revoke=false;reassign=true;env.JARVIS_PLUGIN_VIEWER=key;
 const revoked=await viewer('/api/plugin/call',b);assert.equal(revoked.status,403);assert.equal(revoked.result,undefined);
 assert.equal(calls,2);
});

test('concurrent reservations, expired provider dedupe and a mismatched external receipt cannot duplicate writes',async()=>{
 const db=new EffectLedger();let release,calls=0,applied=false,bad=false;
 const wait=new Promise(resolve=>{release=resolve;});const property={type:'string'};
 const tool={name:'save',inputSchema:{type:'object',properties:{key:property}}};
 const reader={name:'check',inputSchema:{type:'object',properties:{key:property}},annotations:{readOnlyHint:true}};
 const connection={id:'s',url:'http://127.0.0.1:3333',allowReadOnlyTools:['check'],effectContracts:[{tool:'save',keyArgument:'key',retentionSeconds:2,receiptTool:'check'}]};
 const params={id:'job:one',connection,tool,tools:[tool,reader],args:{},adapter:{execute:async(_,name,args)=>{
  if(name==='check')return{structuredContent:{operationId:bad?'unrelated':args.key,applied}};
  calls++;await wait;throw Error('lost');
 }}};
 try{
  const first=db.invoke(params);await tick();await assert.rejects(()=>db.invoke(params),/progress/);release();await assert.rejects(()=>first,/lost/);
  bad=true;await assert.rejects(()=>db.invoke(params),/authoritative/);assert.equal(calls,1);
  bad=false;db.db.prepare('UPDATE effects SET started=0').run();await assert.rejects(()=>db.invoke(params),/guarantee/);
  applied=true;assert.equal((await db.invoke(params)).state,'confirmed');assert.equal(calls,1);
 }finally{db.close();}
});

test('reconciliation requires a matching tool contract and never dispatches a mutation',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'jarvis-reconcile-'));let applied=false,writes=0,reads=0;
 const schema={type:'object',properties:{key:{type:'string'},record:{type:'string'}}};
 const tools=[{name:'save',inputSchema:schema},{name:'read_receipt',inputSchema:schema,annotations:{readOnlyHint:true}}];
 const connections=[{id:'records',url:'http://127.0.0.1:9876/mcp',allowReadOnlyTools:['read_receipt'],
  effectContracts:[{tool:'save',keyArgument:'key',receiptTool:'read_receipt',retentionSeconds:30}]}];
 const adapter={inspect:async()=>tools,execute:async(_,name,args)=>{
  if(name==='save'){writes++;throw Error('wire down');}
  reads++;return {structuredContent:{operationId:args.key,applied}};
 }};
 const wb=createWorkbench({connections,adapter,jobStore:join(dir,'jobs.json'),mutations:true,secret:'private-test-owner',approvalSecret:'private-test-approval'});
 await new Promise(resolve=>wb.server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await wb.close();await rm(dir,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+wb.server.address().port,req=client(base);
 const body={id:'records',toolName:'save',args:{record:'private text'},requestId:'receipt-flow-001'};
 const reconcile=b=>req('/api/mcp/reconcile',b);
 assert.equal((await reconcile(body)).status,404);
 await req('/api/mcp/inspect',{id:'records'});
 const grant=await req('/api/mcp/approval',body,true);
 const attempted=await req('/api/mcp/call',{...body,approvalId:grant.approvalId});
 assert.equal(attempted.effect.phase,'UNCERTAIN');
 assert.equal((await reconcile({...body,args:{record:'changed'}})).status,409);
 assert.equal(reads,0);
 const negative=await reconcile(body);
 assert.equal(negative.effect.phase,'FAILED');assert.equal(negative.effect.attempts,1);
 assert.equal(JSON.stringify(negative.history).includes('private text'),false);
 applied=true;
 const confirmed=await reconcile(body);
 assert.equal(confirmed.effect.phase,'COMMITTED');
 assert.equal((await reconcile(body)).effect.phase,'COMMITTED');
 assert.deepEqual([reads,writes],[2,1]);
 const history=await req('/api/mcp/trajectories');
 assert.deepEqual(history.calls.map(c=>c.outcome),['returned','returned','transport_error']);
 assert.ok(history.calls.every(c=>c.scope==='direct'&&c.finished>=c.started));
 assert.equal(JSON.stringify(history.calls).includes('private text'),false);
 assert.equal((await req('/api/mcp/trajectories?before='+history.calls.at(-1).sequence)).calls.length,0);
 assert.equal((await client(base,'wrong-token')('/api/mcp/trajectories')).status,401);
});

test('two independent effect handles cannot dispatch a reserved operation concurrently',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'jarvis-effect-lock-')),file=join(dir,'effects.db');
 const first=new EffectLedger(file),second=new EffectLedger(file);
 t.after(async()=>{first.close();second.close();await rm(dir,{recursive:true,force:true});});
 let release,called=0;const blocker=new Promise(resolve=>release=resolve);
 const tool={name:'save',inputSchema:{type:'object',properties:{key:{type:'string'}}}};
 const params={id:'direct:two-workers',connection:{id:'s',url:'http://127.0.0.1:3434/mcp',
  effectContracts:[{tool:'save',keyArgument:'key',retentionSeconds:60}]},tool,tools:[tool],args:{},
  adapter:{execute:async()=>{called++;return {content:[]};}}};
 const pending=first.invoke(params,()=>blocker);
 assert.equal(second.receipt(params.id).phase,'PENDING');
 await assert.rejects(()=>second.invoke(params),/in progress/);
 release();assert.equal((await pending).phase,'COMMITTED');
 assert.equal((await second.invoke(params)).phase,'COMMITTED');
 assert.equal(called,1);
 const retry={...params,id:'direct:precondition'};
 await assert.rejects(()=>first.invoke(retry,async()=>{throw Error('changed target');}),/changed target/);
 assert.equal(second.receipt(retry.id).phase,'FAILED');assert.equal(second.receipt(retry.id).attempts,0);
 assert.equal((await second.invoke(retry)).phase,'COMMITTED');
 assert.equal(called,2);
});
