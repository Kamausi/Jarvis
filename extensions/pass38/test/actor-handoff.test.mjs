import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {handoffActor} from '../../../scripts/handoff-actor.mjs';

const childSource=`
  import {createWorkbench} from ${JSON.stringify(new URL('../server.mjs',import.meta.url).href)};
  const wb=createWorkbench({secret:process.env.TEST_ACTOR_TOKEN,jobStore:process.argv[1],connections:[{id:'demo',url:'http://localhost:9999/mcp',allowReadOnlyTools:['read']}],
    adapter:{inspect:async()=>[],execute:()=>{throw Error('Monitor attempted external action');}}});
  wb.server.listen(0,'127.0.0.1',()=>process.send(wb.server.address().port));
  process.on('message',async message=>{if(message==='stop'){await wb.close();process.exit(0);}});
`;
async function host(t,name){
  const dir=await mkdtemp(join(tmpdir(),'jarvis-handoff-'+name+'-')),token=randomBytes(24).toString('hex');
  let child,base;
  const start=async()=>{
    child=spawn(process.execPath,['--input-type=module','-e',childSource,join(dir,'jobs.json')],{stdio:['ignore','ignore','inherit','ipc'],env:{...process.env,TEST_ACTOR_TOKEN:token}});
    const [port]=await Promise.race([once(child,'message'),once(child,'exit').then(()=>{throw Error('Gateway stopped before listening.');})]);
    base='http://127.0.0.1:'+port+'/api';
  };
  const stop=async(kill=false)=>{
    if(!child||child.exitCode!==null||child.signalCode)return;
    const done=once(child,'exit');if(kill)child.kill('SIGKILL');else child.send('stop');await done;
  };
  const request=async(path,body)=>{
    const res=await fetch(base+'/'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:res.status,data:await res.json()};
  };
  await start();t.after(async()=>{await stop();await rm(dir,{recursive:true,force:true});});
  return {token,start,stop,request,get base(){return base;}};
}
const envFor=(a,b)=>({JARVIS_ACTOR_SOURCE_URL:a.base,JARVIS_ACTOR_SOURCE_TOKEN:a.token,JARVIS_ACTOR_TARGET_URL:b.base,JARVIS_ACTOR_TARGET_TOKEN:b.token});
const actor='job-monitor', path='actors/'+actor;
const step=(peer,action,body)=>peer.request(path+'/handoff-'+action,body);

test('two live gateway processes transfer ownership, recover after source loss and recompute target-local findings',async t=>{
  const a=await host(t,'source'),b=await host(t,'destination');
  await a.request('jobs',{title:'Only on source',steps:[{serverId:'demo',toolName:'read'}]});
  await a.request(path+'/resume',{});
  const old=(await a.request(path)).data.actor;
  assert.equal(old.snapshot.totalJobs,1);
  const stage=await handoffActor(['stage',actor],envFor(a,b)),id=stage.transfer;
  assert.equal((await handoffActor(['stage',actor],envFor(a,b))).transfer,id);
  assert.equal(stage.state,'staged');
  assert.equal((await a.request(path+'/resume',{})).status,409);
  assert.equal((await b.request(path+'/resume',{})).status,409);
  assert.equal((await b.request(path)).data.actor.snapshot,null);
  const target=(await b.request('actors/identity')).data.node;
  const {manifest}=(await step(a,'prepare',{target})).data;
  assert.equal(manifest.data.completed,old.completed);
  assert.equal(JSON.stringify(manifest).includes('Only on source'),false);
  assert.equal(JSON.stringify(manifest).includes('token'),false);
  const forged=structuredClone(manifest);forged.data.completed++;
  assert.equal((await step(b,'stage',{manifest:forged})).status,409);
  assert.equal((await step(a,'stage',{manifest})).status,409);
  const {receipt}=(await step(b,'stage',{manifest})).data;
  assert.equal((await step(b,'activate',{transfer:id,release:receipt})).status,409);
  const {release}=(await step(a,'release',{transfer:id,receipt})).data;
  assert.equal((await step(a,'cancel',{transfer:id})).status,409);
  await a.stop(true);await b.stop(true);await a.start();await b.start();
  assert.equal((await a.request(path)).data.actor.mode,'transferred');
  assert.equal((await b.request(path)).data.actor.mode,'staged');
  const active=await handoffActor(['activate',actor,id],envFor(a,b));
  assert.equal(active.state,'activated');
  const moved=(await b.request(path)).data.actor;
  assert.equal(moved.snapshot.totalJobs,0);
  assert.equal(moved.completed,old.completed+1);
  assert.equal((await handoffActor(['activate',actor,id],envFor(a,b))).state,'activated');
  assert.equal((await b.request(path)).data.actor.completed,moved.completed);
  const back=await handoffActor(['stage',actor],envFor(b,a));
  await handoffActor(['activate',actor,back.transfer],envFor(b,a));
  assert.equal((await b.request(path)).data.actor.mode,'transferred');
  assert.equal((await a.request(path)).data.actor.snapshot.totalJobs,1);
  assert.equal((await step(b,'activate',{transfer:id,release})).data.mode,'transferred','old activation cannot fork ownership after return');
});

test('stage rejects a used destination and pre-release cancellation restores the original modes',async t=>{
  const a=await host(t,'a'),b=await host(t,'b');
  const target=(await b.request('actors/identity')).data.node;
  const from=a.request.bind(a),to=b.request.bind(b);
  const p='actors/procedure-monitor';
  await to(path+'/resume',{});await to(path+'/pause',{});
  const {manifest}=(await step(a,'prepare',{target})).data;
  assert.equal((await step(b,'stage',{manifest})).status,409);
  await handoffActor(['cancel',actor,manifest.data.transfer],envFor(a,b));
  assert.equal((await from(path)).data.actor.mode,'paused');
  await from(p+'/resume',{});
  const {transfer}=await handoffActor(['stage','procedure-monitor'],envFor(a,b));
  await handoffActor(['cancel','procedure-monitor',transfer],envFor(a,b));
  assert.equal((await from(p)).data.actor.mode,'active');
  assert.equal((await to(p)).data.actor.mode,'paused');
  await handoffActor(['cancel','procedure-monitor',transfer],envFor(a,b));
  assert.equal((await handoffActor(['status','procedure-monitor'],envFor(a,b))).targetMode,'paused');
});
