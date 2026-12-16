import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JobOrchestrator, validatePlan} from '../orchestrator.mjs';

const connections=[{id:'local',url:'http://127.0.0.1:4205/mcp',allowReadOnlyTools:['get_info','get_time']}];
const tools=[{name:'get_info',annotations:{readOnlyHint:true},inputSchema:{type:'object'}},{name:'get_time',annotations:{readOnlyHint:true}},{name:'write_note',annotations:{readOnlyHint:false}}];
const plan=(names=['get_info','get_time'])=>({title:'Inspect environment',steps:names.map((toolName,i)=>({id:`step${i+1}`,serverId:'local',toolName,args:{input:i}}))});
const tick=()=>new Promise(resolve=>setTimeout(resolve,12));
async function until(run,pred){for(let i=0;i<100;i++){const value=await run();if(pred(value))return value;await tick();}throw Error('Timed out waiting for task transition');}
async function fixture(fn,{mutations=false}={}){
 const dir=await mkdtemp(join(tmpdir(),'jarvis38-'));const executed=[];
 const adapter={inspect:async()=>tools,execute:async(_id,name,args)=>{executed.push([name,args]);return {content:[{type:'text',text:`ran ${name}`}]};}};
 const options={file:join(dir,'jobs.json'),connections,adapter,mutations,approvalSecret:'a-long-test-passphrase'};
 try{await fn({dir,executed,options,adapter});}finally{await rm(dir,{recursive:true,force:true});}
}
test('rejects missing connections, duplicate ids, malformed args and oversized plans',()=>{
 assert.throws(()=>validatePlan(plan(['get_info']),[]),/configured/i);
 assert.throws(()=>validatePlan({...plan(),steps:[plan().steps[0],plan().steps[0]]},connections),/Duplicate/i);
 assert.throws(()=>validatePlan({...plan(),steps:[{id:'bad',serverId:'local',toolName:'get_info',args:[]}]},connections),/Arguments/i);
 assert.throws(()=>validatePlan({...plan(),steps:Array.from({length:13},(_,i)=>({id:`s${i}`,serverId:'local',toolName:'get_info',args:{}}))},connections),/12/i);
});
test('runs multi-step read-only plans serially and persists results',async()=>fixture(async({options,executed})=>{
 const o=new JobOrchestrator(options);const created=await o.create(plan());await o.start(created.id);
 const done=await until(()=>o.get(created.id),j=>j.status==='completed');
 assert.equal(done.steps.length,2);assert.deepEqual(executed.map(v=>v[0]),['get_info','get_time']);
 assert.ok(done.steps.every(s=>s.status==='completed'));
 const persisted=await until(async()=>JSON.parse(await readFile(options.file,'utf8')),s=>s.jobs[0].status==='completed');
 assert.equal(persisted.jobs[0].status,'completed');
 await o.close();
}));
test('unknown tools fail closed before invocation',async()=>fixture(async({options,executed})=>{
 const o=new JobOrchestrator(options);const j=await o.create(plan(['not_advertised']));await o.start(j.id);
 const failed=await until(()=>o.get(j.id),j=>j.status==='failed');assert.match(failed.error,/advertised/i);assert.equal(executed.length,0);await o.close();
}));
test('mutation steps wait for explicit passphrase approval, then run once',async()=>fixture(async({options,executed})=>{
 const o=new JobOrchestrator(options);const j=await o.create(plan(['get_info','write_note']));await o.start(j.id);
 const waiting=await until(()=>o.get(j.id),j=>j.status==='awaiting_approval');assert.equal(waiting.steps[1].status,'awaiting_approval');
 await assert.rejects(()=>o.approve(j.id,'incorrect'),/passphrase/i);
 assert.equal(executed.length,1);
 await o.approve(j.id,'a-long-test-passphrase');
 const done=await until(()=>o.get(j.id),j=>j.status==='completed');assert.equal(done.steps[1].status,'completed');assert.equal(executed.length,2);
 await assert.rejects(()=>o.approve(j.id,'a-long-test-passphrase'),/awaiting/i);await o.close();
},{mutations:true}));
test('mutation remains blocked when mutation policy is disabled',async()=>fixture(async({options,executed})=>{
 const o=new JobOrchestrator(options);const j=await o.create(plan(['write_note']));await o.start(j.id);
 const failed=await until(()=>o.get(j.id),j=>j.status==='blocked');assert.equal(executed.length,0);await assert.rejects(()=>o.approve(j.id,'a-long-test-passphrase'),/disabled|awaiting/i);await o.close();
}));
test('interrupted execution is not replayed automatically after restart',async()=>fixture(async({options})=>{
 const adapter={inspect:async()=>tools,execute:async()=>new Promise(()=>{})};
 const o=new JobOrchestrator({...options,adapter});const j=await o.create(plan(['get_info']));await o.start(j.id);
 await until(()=>o.get(j.id),j=>j.steps[0].status==='running');
 const copy=new JobOrchestrator({...options,adapter:{inspect:async()=>tools,execute:async()=>({content:[]})}});
 const restored=await copy.get(j.id);assert.equal(restored.status,'interrupted');assert.equal(restored.steps[0].status,'interrupted');
 assert.equal((await copy.get(j.id)).status,'interrupted');
 await copy.close(); // keep original unresolved call; do not await its close
}));
test('cancel prevents additional steps and restores cancelled state',async()=>fixture(async({options,executed})=>{
 const o=new JobOrchestrator(options);const j=await o.create(plan());await o.cancel(j.id);const result=await o.get(j.id);assert.equal(result.status,'cancelled');assert.equal(executed.length,0);await assert.rejects(()=>o.start(j.id),/cannot/i);await o.close();
}));
