import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ActorRuntime,workbenchObservers} from '../../../src/actor-runtime.mjs';

const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(t,observers,options={}) {
  const dir=await mkdtemp(join(tmpdir(),'jarvis-actors-'));
  const file=join(dir,'watch.sqlite');
  let now=10_000;
  const config={clock:()=>now,autoStart:false,cadence:60_000,retry:100,lease:10_000,...options};
  const opened=[];
  const start=()=>{const actor=new ActorRuntime(file,observers,config);opened.push(actor);return actor;};
  t.after(async()=>{for (const actor of opened) if (!actor.closed) await actor.close();await rm(dir,{recursive:true,force:true});});
  return {start,file,advance:ms=>{now+=ms;},config};
}
const readers=()=>workbenchObservers({list:async()=>[{id:'job-a',status:'awaiting_approval'},{id:'job-b',status:'running'}]},{
  list:()=>[{id:'proc-a',project:'Sample',policyVersion:3,requiresReview:true}],
});

test('monitors report real queue/policy state, coalesce changes and deduplicate operator retries after restart',async t=>{
  const {start}=await fixture(t,readers());
  let actor=start();
  assert.ok(actor.list().every(row=>row.mode==='paused'));
  assert.throws(()=>actor.observe('job-monitor','request-123'),/Resume/);
  actor.setMode('job-monitor','resume');await nextTurn();
  actor.setMode('procedure-monitor','resume');await nextTurn();
  assert.deepEqual(actor.inspect('job-monitor').snapshot,{totalJobs:2,running:1,needsAttention:[{id:'job-a',status:'awaiting_approval'}]});
  assert.deepEqual(actor.inspect('procedure-monitor').snapshot.reviewRequired,[{id:'proc-a',project:'Sample',policyVersion:3}]);
  const event=actor.observe('job-monitor','request-123');
  assert.equal(actor.observe('job-monitor','request-123').eventId,event.eventId);
  await nextTurn();
  for(let i=0;i<12;i++)actor.signal('jobs.changed');
  await nextTurn();actor.tick();await nextTurn();
  assert.equal(actor.inspect('job-monitor').events.filter(e=>e.source==='jobs.changed').length,2);
  const rows=actor.inspect('job-monitor');
  await actor.close();actor=start();
  assert.equal(actor.observe('job-monitor','request-123').eventId,event.eventId);
  assert.equal(actor.inspect('job-monitor').completed,rows.completed);
  actor.setMode('job-monitor','pause');
  actor.signal('jobs.changed');
  assert.equal(actor.inspect('job-monitor').events.length,rows.events.length);
});

test('failed reads retry with exponential delays, suspend only their actor and can recover on explicit resume',async t=>{
  const observers=readers();let failing=true;
  observers['job-monitor']=()=>{if(failing)throw Error('private runtime data');return {ok:true};};
  const {start,advance}=await fixture(t,observers);
  const actor=start();
  actor.setMode('job-monitor','resume');
  actor.setMode('procedure-monitor','resume');await nextTurn();
  assert.equal(actor.inspect('job-monitor').events[0].attempts,1);
  actor.tick();await nextTurn();
  assert.equal(actor.inspect('job-monitor').events[0].attempts,1);
  advance(100);actor.tick();await nextTurn();
  assert.equal(actor.inspect('job-monitor').events[0].attempts,2);
  advance(200);actor.tick();await nextTurn();
  assert.equal(actor.inspect('job-monitor').mode,'faulted');
  assert.equal(actor.inspect('job-monitor').events[0].status,'failed');
  assert.equal(actor.inspect('procedure-monitor').mode,'active');
  assert.equal(actor.inspect('procedure-monitor').completed,1);
  assert.doesNotMatch(JSON.stringify(actor.inspect('job-monitor')),/private runtime data/);
  failing=false;actor.setMode('job-monitor','resume');await nextTurn();
  assert.deepEqual(actor.inspect('job-monitor').snapshot,{ok:true});
});

test('late completion cannot overwrite a second worker or advance a paused checkpoint',async t=>{
  let release;
  const observers=readers();
  observers['job-monitor']=()=>new Promise(resolve=>{release=resolve;});
  const {start,advance}=await fixture(t,observers);
  const a=start(), b=start();
  a.setMode('job-monitor','resume');
  b.setMode('job-monitor','pause');
  release({stale:'while paused'});await nextTurn();
  assert.equal(a.inspect('job-monitor').completed,0);
  a.setMode('job-monitor','resume');
  const stale=release;
  observers['job-monitor']=()=>({observed:'newer worker'});
  advance(10_001);b.tick();await nextTurn();
  stale({stale:'late return'});await nextTurn();
  assert.deepEqual(a.inspect('job-monitor').snapshot,{observed:'newer worker'});
  assert.equal(a.inspect('job-monitor').completed,1);
});

test('actual process termination leaves a durable message for read-only lease recovery',async t=>{
  const {start,file,advance}=await fixture(t,readers());
  const module=new URL('../../../src/actor-runtime.mjs',import.meta.url);
  const program=`
    import {ActorRuntime} from ${JSON.stringify(module.href)};
    const monitor=new ActorRuntime(process.argv[1], {'job-monitor':async()=>new Promise(()=>{})},
      {clock:()=>10_000,autoStart:false,lease:10000});
    monitor.setMode('job-monitor','resume');
    process.send('claimed');
    setInterval(()=>{},1000);
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',program,file],{stdio:['ignore','ignore','pipe','ipc']});
  t.after(()=>{if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL');});
  await Promise.race([once(child,'message'),once(child,'exit').then(()=>{throw Error('Worker exited before claiming');})]);
  const stopped=once(child,'exit');child.kill('SIGKILL');await stopped;
  const restarted=start();
  assert.equal(restarted.inspect('job-monitor').events[0].status,'running');
  restarted.tick();await nextTurn();assert.equal(restarted.inspect('job-monitor').completed,0);
  advance(10_001);restarted.tick();await nextTurn();
  const item=restarted.inspect('job-monitor');
  assert.equal(item.completed,1);assert.equal(item.events[0].attempts,2);
  assert.equal(item.snapshot.needsAttention[0].id,'job-a');
});

test('authenticated workbench reads both monitors and records a real job transition through its normal entry point',async t=>{
  const {createWorkbench}=await import('../server.mjs');
  const dir=await mkdtemp(join(tmpdir(),'jarvis-monitor-api-'));
  const wb=createWorkbench({
    secret:'test-local-secret',jobStore:join(dir,'jobs.json'),
    connections:[{id:'demo',url:'http://127.0.0.1:8999/mcp',allowReadOnlyTools:['read']}],
    adapter:{inspect:async()=>[],execute:async()=>{throw Error('Monitor must not execute tools');}},
  });
  await new Promise(resolve=>wb.server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await wb.close();await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+wb.server.address().port;
  async function request(path,body) {
    const res=await fetch(base+'/api/'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer test-local-secret','Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:res.status,body:await res.json()};
  }
  assert.equal((await fetch(base+'/api/actors')).status,401);
  assert.equal((await request('actors')).body.items.length,2);
  assert.equal((await request('actors/job-monitor/resume',{script:'run'})).status,400);
  assert.equal((await request('actors/job-monitor/resume',{})).status,200);
  assert.equal((await request('jobs',{title:'Check local state',steps:[{serverId:'demo',toolName:'read'}]})).status,201);
  const status=(await request('actors/job-monitor')).body.actor;
  assert.equal(status.snapshot.totalJobs,1);assert.ok(status.events.some(e=>e.source==='jobs.changed'));
  assert.deepEqual(status.snapshot.needsAttention,[]);
});
