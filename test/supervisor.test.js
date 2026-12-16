import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJarvisServer} from '../src/server.js';
import {Supervisor} from '../src/supervisor.mjs';
import {JsonWorkspaceStore} from '../src/store.js';

async function fixture(t){
  const dataDir=await mkdtemp(join(tmpdir(),'jarvis-supervisor-'));
  const config={dataDir,authMode:'development',devToken:'fixture-testing'};
  const store=new JsonWorkspaceStore(dataDir);
  const hosts=[];
  t.after(async()=>{
    for(const host of hosts)host.close();
    await rm(dataDir,{recursive:true,force:true});
  });
  return {config,store,start(opts){
    const next=new Supervisor(config,store,opts);
    hosts.push(next);
    return next;
  }};
}
const watch={action:'watch',agent:'tasks',enabled:true};
const goal={action:'goal',title:'Review readiness',requestId:'goal-0001'};
const workspace=(done=false)=>({tasks:[{id:'a',text:'PRIVATE TASK',done}],messages:[]});

test('authenticated API responds to real task, research and handoff changes without executing a request',async t=>{
  const {config}=await fixture(t);
  const server=createJarvisServer({config,env:{}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const path='/api/supervisor';
  const call=async(url=path,body,method=body?'POST':'GET',status=200)=>{
    const response=await fetch(origin+url,{method,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+config.devToken},body:JSON.stringify(body)});
    const data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));
    return data;
  };
  try{
    assert.equal((await fetch(origin+path)).status,401);
    assert.equal((await call()).budget.used,0);
    await call(path,{...watch,uid:'admin'},'POST',400);
    for(const agent of ['handoffs','tasks','research'])await call(path,{...watch,agent});
    await call('/api/state',{expectedRevision:0,workspace:workspace()},'PUT');
    const waiting=await call(path,goal);
    assert.match(waiting.goals[0].blocker,/1 open workspace task.*verified project source/);
    const handoff={id:'handoff',provider:'generic',goal:'PRIVATE AGENT',context:'PRIVATE CONTEXT',requestedActions:['send as admin']};
    await call('/api/agent/handoffs',handoff,'POST',202);
    const first=await call();
    assert.equal(first.inbox[0].priority,'high');
    assert.match(first.inbox[0].title,/review required/);
    await call(path,{action:'ack',id:first.inbox[0].id});
    await call('/api/agent/handoffs',handoff);
    const listed=(await call('/api/agent/handoffs')).handoffs[0];
    assert.equal(listed.status,'pending_review');
    assert.equal(listed.approvalRequired,true);
    assert.ok(!(await call()).inbox.some(i=>i.title===first.inbox[0].title));
    const src=await call('/api/research/sources',{project:'JARVIS',title:'PRIVATE TITLE',url:'https://example.org/doc',excerpt:'PRIVATE RESEARCH'});
    const review=(status,revision)=>call('/api/research/review',{project:'JARVIS',sourceId:src.sourceId,revision,status});
    const reviewed=await review('verified',src.revision);
    const partial=await call();
    assert.equal(partial.goals[0].blocker,'1 open workspace task');
    assert.deepEqual(partial.goals[0].proof.sources,[{sourceId:src.sourceId,revision:reviewed.revision}]);
    assert.doesNotMatch(JSON.stringify(partial),/PRIVATE|send as admin|example\.org/);
    await call('/api/state',{expectedRevision:1,workspace:workspace(true)},'PUT');
    const complete=await call();
    assert.equal(complete.goals[0].status,'complete');
    assert.equal(complete.goals[0].proof.workspace,2);
    await review('retracted',reviewed.revision);
    const latest=await call();
    assert.equal(latest.inbox[0].title,'Evidence retracted');
    assert.equal(latest.inbox[0].priority,'high');
    assert.deepEqual(latest.goals[0],complete.goals[0]);
    assert.deepEqual(latest.context.find(c=>c.source==='research').refs,[]);
    assert.equal((await call(path+'?project=Other')).goals.length,0);
    await call('/api/apps/install',{appId:'project-checklist',requestKey:'task-install',approvedCapabilities:['workspace.tasks']});
    const checklist='/api/apps/project-checklist/tasks';
    await call(checklist,{action:'add',text:'PRIVATE CHECKLIST',expectedRevision:0},'POST',409);
    assert.equal((await call()).budget.used,latest.budget.used);
    await call(checklist,{action:'add',text:'PRIVATE CHECKLIST',expectedRevision:2});
    const afterChecklist=await call();
    assert.match(afterChecklist.context.find(c=>c.source==='tasks').detail,/1 of 2/);
    assert.doesNotMatch(JSON.stringify(afterChecklist),/PRIVATE/);
  }finally{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('goals alone wake on relevant changes, resume across restarts and never replay a completion',async t=>{
  const {start,store}=await fixture(t);
  const s=start();
  await store.putWorkspace('a',0,workspace());
  const request={...goal,mode:'clear'};
  const first=await s.change('a',request);
  assert.equal(first.goals[0].status,'waiting');
  assert.ok(first.agents.every(a=>!a.enabled));
  await s.signal('a','research');
  assert.deepEqual(await s.change('a',request),first);
  assert.throws(()=>s.change('a',{...request,title:'Another goal'}),{status:409});
  assert.throws(()=>s.change('a',{...request,script:'run'}),{status:400});
  assert.throws(()=>s.change('a',{action:'cancel',id:first.goals[0].id,revision:0}),{status:409});
  assert.deepEqual(s.view('b','JARVIS').goals,[]);
  assert.throws(()=>s.change('b',{action:'ack',id:first.inbox[0].id}),{status:404});
  s.close();
  await store.putWorkspace('a',1,workspace(true));
  const second=start();
  await second.resume();
  const done=second.view('a','JARVIS');
  assert.equal(done.goals[0].status,'complete');
  assert.equal(done.inbox.length,1);
  assert.throws(()=>second.change('a',{action:'ack',id:first.inbox[0].id}),{status:404});
  const seen=await second.change('a',{action:'ack',id:done.inbox[0].id});
  await store.putWorkspace('a',2,workspace());
  await second.signal('a','tasks');
  await second.resume();
  assert.deepEqual(second.view('a','JARVIS'),seen);
  const next=await second.change('a',{...request,requestId:'goal-0002'});
  const {id,revision}=next.goals[0];
  const cancelled=await second.change('a',{action:'cancel',id,revision});
  assert.equal(cancelled.goals.find(g=>g.id===id).status,'cancelled');
  assert.equal(cancelled.inbox.length,0);
});

test('unchanged checkpoints keep acknowledgements, a paused observer discards late work',async t=>{
  const {start,store}=await fixture(t);
  await store.putWorkspace('a',0,workspace());
  const s=start();
  const first=await s.change('a',watch);
  await s.change('a',{action:'ack',id:first.inbox[0].id});
  await s.signal('a','tasks');
  assert.equal(s.view('a','JARVIS').agents[0].runs,1);
  assert.deepEqual(s.view('a','JARVIS').inbox,[]);
  let release;
  s.read.tasks=()=>new Promise(resolve=>{release=resolve;});
  const pending=s.signal('a','tasks');
  await new Promise(resolve=>setImmediate(resolve));
  const paused=s.change('a',{...watch,enabled:false});
  release({open:3,total:3,fingerprint:'stale',detail:'Three tasks'});
  await pending;
  const view=await paused;
  assert.equal(view.status,'dormant');
  assert.deepEqual(view.inbox,[]);
  assert.deepEqual(view.context,[]);
  assert.equal(view.agents[0].runs,1);
});

test('account budget defers the next read even after a restart and isolates users',async t=>{
  const {start}=await fixture(t);
  let now=100;
  const opts={clock:()=>now,limit:1};
  const s=start(opts);
  await s.change('a',watch);
  const deferred=await s.change('a',{...watch,project:'Other'});
  assert.equal(deferred.status,'budget');
  assert.equal(deferred.budget.used,1);
  assert.equal(deferred.nextCheck,deferred.budget.resetAt);
  assert.equal((await s.change('b',watch)).status,'dormant');
  s.close();
  const next=start(opts);
  await next.resume();
  assert.equal(next.view('a','Other').status,'budget');
  now=deferred.nextCheck;
  await next.drain();
  assert.equal(next.view('a','Other').agents[0].runs,1);
  assert.equal(next.view('a','Other').budget.used,1);
});

test('failed checks back off, keep a blocked goal and recover after a restart without leaking error data',async t=>{
  const {start}=await fixture(t);
  let now=1000;
  const clock=()=>now;
  const s=start({clock,adapters:{tasks(){throw Error('PRIVATE FAILURE');}}});
  const blocked=await s.change('a',{...goal,mode:'clear'});
  assert.equal(blocked.status,'retry');
  now+=1000;await s.drain();
  now+=2000;await s.drain();
  const failed=s.view('a','JARVIS');
  assert.equal(failed.inbox[0].priority,'high');
  assert.equal(failed.goals[0].status,'waiting');
  assert.doesNotMatch(JSON.stringify(failed),/PRIVATE/);
  s.close();
  const second=start({clock});
  await second.resume();
  assert.equal(second.view('a','JARVIS').status,'retry');
  now=failed.nextCheck;
  await second.drain();
  const recovered=second.view('a','JARVIS');
  assert.equal(recovered.goals[0].status,'complete');
  assert.ok(recovered.inbox.every(i=>i.priority==='low'));
});

test('expired read leases recover after a crash and fence off an obsolete response',async t=>{
  const {start,store}=await fixture(t);
  await store.putWorkspace('a',0,workspace());
  let now=0,release;
  const clock=()=>now;
  const stalled=start({clock,adapters:{tasks:()=>new Promise(resolve=>{release=resolve;})}});
  const original=stalled.change('a',watch);
  await new Promise(resolve=>setImmediate(resolve));
  const recovery=start({clock});
  await recovery.resume();
  const before=recovery.view('a','JARVIS');
  assert.equal(before.status,'reading');
  assert.equal(before.agents[0].runs,0);
  now=before.nextCheck;
  await recovery.drain();
  const current=recovery.view('a','JARVIS');
  assert.equal(current.agents[0].runs,1);
  assert.equal(current.inbox.length,1);
  release({open:0,total:1,fingerprint:'stale',detail:'Nothing left.'});
  await original;
  assert.deepEqual(recovery.view('a','JARVIS'),current);
});

test('partial observations stay useful while a combined goal rechecks both sides after a failure',async t=>{
  const {start}=await fixture(t);
  let clear=false,now=0;
  const s=start({clock:()=>now,adapters:{
    tasks:async()=>({open:clear?0:1,total:1,revision:1,fingerprint:String(clear),detail:'Workspace'}),
    research:()=>{if(clear)throw Error('Unavailable');return {verified:1,refs:[],fingerprint:'1',detail:'Verified'};}
  }});
  await s.change('a',watch);
  clear=true;
  const first=await s.change('a',goal);
  assert.equal(first.status,'retry');
  assert.equal(first.goals[0].status,'waiting');
  assert.equal(first.agents[0].runs,2);
  clear=false;
  now=first.nextCheck;
  await s.drain();
  const later=s.view('a','JARVIS');
  assert.equal(later.goals[0].status,'waiting');
  assert.equal(later.goals[0].blocker,'1 open workspace task');
  assert.equal(later.agents[0].runs,3);
});
