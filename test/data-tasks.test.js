import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {createJarvisServer} from '../src/server.js';
import {submitDataTask,getDataTask,cancelDataTask,closeDataTasks,resumeDataTasks} from '../src/data-tasks.mjs';
import {normalizeDataTask,verifyDataTask} from '../src/data-task-contract.mjs';
const python = process.env.JARVIS_DATA_TASK_PYTHON || 'python3';
const worker = fileURLToPath(new URL('../runtime/data-tasks/worker.py',import.meta.url));
const probe = spawnSync(python,['-I','-B',worker,'--probe'],{encoding:'utf8',timeout:3000});
const ready = probe.stdout?.trim()==='{"engine":"QuickJS"}';
const sleep = ms=>new Promise(r=>setTimeout(r,ms));
const sample = {operation:'sum',field:'count',rows:[{count:2},{count:3}]};
async function config(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(),'jarvis-data-'));
  const config={dataDir:dir,dataTaskPython:python,devToken:'test-tasks'};
  t.after(async()=>{closeDataTasks(config);await rm(dir,{recursive:true,force:true});});
  return config;
}
async function finish(read) {
  for(let attempt=0;attempt<300;attempt++) {const job=await read();if(!['queued','running'].includes(job.status))return job;await sleep(20);}
  assert.fail('Timed out waiting for a terminal receipt');
}
async function fixtureExecutable(dir,name,code) {
  const p=path.join(dir,name);
  await writeFile(p,`#!${process.execPath}\n${code}\n`,{mode:0o700});return p;
}

test('contract rejects executable fields, excessive inputs and coerced column names; independent SQL detects wrong answers',()=>{
  const canonical=normalizeDataTask(sample);
  assert.equal(verifyDataTask(canonical,{value:5}),true);assert.equal(verifyDataTask(canonical,{value:4}),false);
  for(const bad of [{...sample,code:'anything'},{...sample,field:['count']},{...sample,rows:Array(257).fill({count:0})},{...sample,rows:[{count:1.5}]},{...sample,rows:[{count:2,script:{}}]},{...sample,id:['test']},{...sample,operation:'shell'}]) assert.throws(()=>normalizeDataTask(bad));
  const filter=normalizeDataTask({operation:'filter',field:'v',value:0,rows:[{v:'0'},{v:false},{v:0},{v:null}]});
  assert.equal(verifyDataTask(filter,{indices:[2]}),true);
  assert.equal(verifyDataTask(filter,{indices:[1,2]}),false);
});

test('authenticated API executes all four operations inside the real QuickJS engine', {skip:ready?false:'Install runtime/data-tasks/requirements.txt to exercise QuickJS'}, async t=>{
  const cfg=await config(t), srv=createJarvisServer({config:cfg});
  srv.listen(0,'127.0.0.1');await once(srv,'listening');
  t.after(()=>new Promise(done=>{srv.close(done);srv.closeAllConnections();}));
  const base='http://127.0.0.1:'+srv.address().port+'/api/data-tasks';
  const call=async(method,p='',body,auth=true)=>{const res=await fetch(base+p,{method,headers:{...(auth?{authorization:'Bearer test-tasks'}:{}),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:res.status,body:await res.json()};};
  assert.equal((await call('GET','',null,false)).status,401);assert.equal((await call('GET')).body.available,true);
  const cases=[
    [sample,{value:5}],
    [{operation:'sort',field:'v',direction:'desc',rows:[{v:-4},{v:7},{v:7},{v:0}]},{indices:[1,2,3,0]}],
    [{operation:'filter',field:'v',rows:[{v:null},{v:'null'},{v:null}],value:null},{indices:[0,2]}],
    [{operation:'group-count',field:'v',rows:[{v:'π\u0000'},{v:false},{v:'π\u0000'},{v:0}]},{groups:[{key:'π\u0000',count:2},{key:false,count:1},{key:0,count:1}]}],
    [{operation:'sum',field:'v',rows:[]},{value:0}]
  ];
  for(const [i,[body,expected]] of cases.entries()){
    const id='real-task-'+i;const first=await call('POST','',{...body,id});assert.equal(first.status,202);
    const receipt=await finish(async()=>(await call('GET','/'+id)).body);assert.equal(receipt.status,'completed',JSON.stringify(receipt));assert.equal(receipt.verified,true);assert.deepEqual(receipt.result,expected);
    const duplicate=await call('POST','',{...body,id});assert.equal(duplicate.body.attempts,1);
  }
  assert.equal((await call('POST','',{...sample,id:'real-task-0',rows:[]})).status,409);
  assert.equal((await call('POST','',{...sample,script:'a'})).status,400);
  assert.equal((await call('GET')).body.tasks.length,cases.length);
});

test('rejects unverifiable output, scopes IDs by owner, cancels outstanding work and enforces wall time', async t=>{
  const cfg=await config(t);
  cfg.dataTaskPython=await fixtureExecutable(cfg.dataDir,'wrong',`process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({result:{value:123}})));`);
  submitDataTask(cfg,'alice',{...sample,id:'A'});
  const failed=await finish(()=>getDataTask(cfg,'alice','A'));assert.equal(failed.error,'verification_failed');assert.equal(failed.result,null);assert.equal(failed.verified,false);
  assert.throws(()=>getDataTask(cfg,'bob','A'),e=>e.status===404);assert.throws(()=>cancelDataTask(cfg,'bob','A'),e=>e.status===404);
  cfg.dataTaskPython=await fixtureExecutable(cfg.dataDir,'slow',`setTimeout(()=>process.exit(0),10000);`);
  submitDataTask(cfg,'bob',{...sample,id:'A'});assert.equal(cancelDataTask(cfg,'bob','A').status,'cancelled');
  assert.equal(getDataTask(cfg,'alice','A').status,'failed');
  submitDataTask(cfg,'bob',{...sample,id:'timeout'});
  const timeout=await finish(()=>getDataTask(cfg,'bob','timeout'));assert.equal(timeout.error,'deadline_exceeded');
  assert.equal(getDataTask(cfg,'bob','A').status,'cancelled');
  cfg.dataTaskPython=path.join(cfg.dataDir,'missing');submitDataTask(cfg,'bob',{...sample,id:'absent'});
  const unavailable=await finish(()=>getDataTask(cfg,'bob','absent'));assert.equal(unavailable.error,'engine_unavailable');assert.equal(unavailable.verified,false);
});

test('recovers after host SIGKILL and publishes one independently verified receipt', {skip:ready?false:'QuickJS required'}, async t=>{
 const cfg=await config(t);
 // Hold the first child briefly so the supervisor dies while its lease is live.
 const firstPython=await fixtureExecutable(cfg.dataDir,'blocked',`setTimeout(()=>process.exit(1),1200);`);
 const moduleUrl=new URL('../src/data-tasks.mjs',import.meta.url).href;
 const script=`import {submitDataTask} from ${JSON.stringify(moduleUrl)};
   process.send(submitDataTask({dataDir:process.argv[1],dataTaskPython:process.argv[2]},'alice',${JSON.stringify({...sample,id:'replay'})}));`;
 const first=spawn(process.execPath,['--input-type=module','-e',script,cfg.dataDir,firstPython],{stdio:['ignore','ignore','ignore','ipc']});
 t.after(()=>{if(first.exitCode===null&&first.signalCode===null)first.kill('SIGKILL');});
 const [running]=await once(first,'message');assert.equal(running.status,'running');
 const exited=once(first,'exit');first.kill('SIGKILL');await exited;
 resumeDataTasks(cfg);
 const job=await finish(()=>getDataTask(cfg,'alice','replay'));
 assert.equal(job.status,'completed');assert.equal(job.attempts,2);assert.equal(job.verified,true);assert.deepEqual(job.result,{value:5});
 const inspect=new DatabaseSync(path.join(cfg.dataDir,'data-tasks.sqlite'));assert.equal(inspect.prepare('SELECT payload FROM jobs WHERE id=?').get('replay').payload,null);inspect.close();
});
