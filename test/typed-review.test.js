import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {JobOrchestrator,validatePlan} from '../extensions/pass38/orchestrator.mjs';
import {compileWorkflow} from '../src/workflow-compiler.mjs';
import {runToolLoop} from '../src/chat-tool-loop.mjs';

const lookup={name:'lookup',annotations:{readOnlyHint:true},outputSchema:{type:'object',
  properties:{revision:{type:'integer',minimum:1}},required:['revision']}};
const read={name:'read',annotations:{readOnlyHint:true}};
const write={name:'change'};
const connections=[{id:'local',url:'http://127.0.0.1/mcp',allowReadOnlyTools:['lookup','read']}];
const step=(toolName,options={})=>({id:toolName,toolName,serverId:'local',args:{},...options});
const plan=(steps,budget)=>({title:'workflow',steps,budget});
async function fixture(t,execute,extra={}){
  const dir=await mkdtemp(join(tmpdir(),'typed-'));
  const tools=structuredClone([lookup,read,write]),calls=[];
  const opts={file:join(dir,'jobs.json'),connections:structuredClone(connections),mutations:true,approvalSecret:'secret',
    adapter:{inspect:async()=>tools,execute:async(_,name,args)=>{calls.push(name);return execute(name,args);}},...extra};
  let run=new JobOrchestrator(opts);
  t.after(async()=>{await run.close();await rm(dir,{recursive:true,force:true});});
  return {tools,calls,get run(){return run;},connections:opts.connections,
    async restart(){await run.close();run=new JobOrchestrator(opts);},
    async start(input){const job=await run.create(input);await run.start(job.id);return job.id;},
    async terminal(id){
      for(let i=0;i<250;i++){
        const j=await run.get(id);
        if(!['running','queued'].includes(j.status))return j;
        await wait(8);
      }
      throw Error('Job did not settle.');
    }};
}

test('incomplete reads escalate to an owner, block dependencies and preserve an exact verification on retry',async t=>{
  let partial=true;
  const host=await fixture(t,name=>name==='lookup'?{partial,structuredContent:{revision:2,private:'hidden'}}:{content:[]});
  const id=await host.start(plan([step('lookup',{verify:{pointer:'/revision',equals:2}}),step('read',{depends_on:['lookup']})]));
  const job=await host.terminal(id);
  assert.equal(job.status,'failed');
  assert.deepEqual(job.steps[0].review,{status:'escalated',reason:'incomplete'});
  assert.ok(job.events.some(e=>e.type==='owner_review_required'));
  assert.deepEqual(host.calls,['lookup']);
  await assert.rejects(host.run.resume(id),/Acknowledgment/);
  partial=false;
  await host.run.resume(id,{acknowledgeSideEffects:true});
  const done=await host.terminal(id);
  assert.equal(done.status,'completed');
  assert.equal(done.steps[0].review.status,'verified');
  assert.equal(done.steps[1].review.status,'observed');
  const trace=await host.run.trajectory(id);
  assert.equal(trace.actions.calls,3);
  assert.equal(trace.steps[0].review.reason,'exact_observation');
  assert.doesNotMatch(JSON.stringify(trace),/hidden/);
});

test('advertised inputs fail before dispatch and malformed or contradictory outputs never advance the plan',async t=>{
  let reply;
  const host=await fixture(t,()=>reply);
  host.tools[0].inputSchema={type:'object',properties:{id:{type:'integer'}},required:['id']};
  for(const args of [{},{id:'2'}]){
    const id=await host.start(plan([step('lookup',{args})]));
    assert.equal((await host.terminal(id)).status,'failed');
  }
  assert.equal(host.calls.length,0);
  for(reply of [null,{}, {content:[]},{structuredContent:{revision:'2'}},{structuredContent:{revision:0}},
      {status:'pending',structuredContent:{revision:2}}, {isError:'false',structuredContent:{revision:2}}]){
    const id=await host.start(plan([step('lookup',{args:{id:2}}),step('read')]));
    assert.equal((await host.terminal(id)).steps[0].review.status,'escalated');
  }
  assert.ok(!host.calls.includes('read'));
});

test('job and aggregate action budgets survive failed attempts, replacement jobs and a gateway restart',async t=>{
  const host=await fixture(t,()=>({isError:true,content:[]}),{sharedBudget:{calls:2}});
  const id=await host.start(plan([step('read')],{calls:1}));
  assert.equal((await host.terminal(id)).status,'failed');
  await host.restart();
  await host.run.resume(id,{acknowledgeSideEffects:true});
  assert.equal((await host.terminal(id)).steps[0].review.reason,'job_budget');
  const other=await host.start(plan([step('read')]));
  await host.terminal(other);
  await host.restart();
  const last=await host.start(plan([step('read')]));
  assert.equal((await host.terminal(last)).steps[0].review.reason,'shared_budget');
  assert.equal(host.calls.length,2);
  for(const invalid of [null,{calls:1.5},{calls:49},{writes:-1},{other:2}]){
    assert.throws(()=>validatePlan(plan([step('read')],invalid),connections),/budget/);
  }
  assert.deepEqual(compileWorkflow(plan([step('read')],{calls:2,writes:0}),{},connections).budget,{calls:2,writes:0});
});

test('a changed target consumes the one-use approval, and the retry requires a new grant',async t=>{
  let revision=1;
  const host=await fixture(t,name=>name==='lookup'?{structuredContent:{id:'n1',revision}}:{content:[]});
  const id=await host.start(plan([step('change',{args:{id:'n1',revision:1},intent:{lookup:'lookup',
    lookupArgument:'id',targetArgument:'id',targetPointer:'/id',revisionArgument:'revision',revisionPointer:'/revision'}})]));
  assert.equal((await host.terminal(id)).status,'awaiting_approval');
  revision=2;
  await host.run.approve(id,'secret');
  assert.equal((await host.terminal(id)).status,'failed');
  revision=1;
  await host.run.resume(id,{acknowledgeSideEffects:true});
  assert.equal((await host.terminal(id)).status,'awaiting_approval');
  assert.deepEqual(host.calls,['lookup','lookup','lookup']);
  await host.run.approve(id,'secret');
  assert.equal((await host.terminal(id)).status,'completed');
  assert.deepEqual((await host.run.trajectory(id)).actions,{limit:{calls:48,writes:12},calls:5,writes:1});
});

test('an approval cannot turn into an unreviewed read or exceed the write allowance',async t=>{
  const host=await fixture(t,()=>({content:[]}));
  const blocked=await host.start(plan([step('change')],{writes:0}));
  await host.terminal(blocked);
  await host.run.approve(blocked,'secret');
  assert.equal((await host.terminal(blocked)).steps[0].review.reason,'job_budget');
  const id=await host.start(plan([step('change')]));
  await host.terminal(id);
  host.connections[0].allowReadOnlyTools.push('change');
  host.tools[2].annotations={readOnlyHint:true};
  await host.run.approve(id,'secret');
  assert.match((await host.terminal(id)).error,/reclassified/);
  assert.deepEqual(host.calls,[]);
});

test('an ambiguous write stays uncertain and cannot automatically trigger another call',async t=>{
  const host=await fixture(t,()=>({structuredContent:{success:false}}));
  const id=await host.start(plan([step('change'),step('read')]));
  await host.terminal(id);await host.run.approve(id,'secret');
  const failed=await host.terminal(id);
  assert.equal(failed.steps[0].effect.phase,'UNCERTAIN');
  assert.equal(failed.steps[0].review.status,'escalated');
  assert.deepEqual(host.calls,['change']);
});

const intent={name:'check_calendar',args:{day:'today'},description:'Read the calendar'};
const fn={name:intent.name,arguments:JSON.stringify(intent.args)};
const request=()=>({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{id:'first',type:'function',function:{...fn}}]}}]});
async function simulate(responses,backend='llama.cpp'){
  let rounds=0,reads=0;
  const result=await runToolLoop({backend,payload:{messages:[{role:'user',content:'Calendar today?'}]},intents:[intent],
    complete:()=>responses[rounds++],execute:()=>{reads++;return 'Today is free.';}});
  assert.deepEqual(result,{reply:'Today is free.'});assert.equal(reads,1);assert.equal(rounds,responses.length);
}

test('unconfirmed, conflicting or truncated calls fall back to one router-authorized read without another round',async()=>{
  for(const mutate of [d=>delete d.choices[0].finish_reason,d=>d.choices[0].finish_reason='length',
    d=>d.choices[0].finish_reason='stop',d=>d.status='incomplete',d=>d.choices[0].delta={},
    d=>d.choices[0].message.tool_calls[0].partial=true,d=>d.incomplete_details={},d=>d.ambiguous=true,
    d=>d.choices[0].message.tool_calls[0].function.finish_reason='length',
    d=>d.choices[0].message.tool_calls[0].function.arguments='{"day":"other","day":"today"}']){
    const data=request();mutate(data);await simulate([data]);
  }
  for(const flags of [{},{done:false},{done:true,done_reason:'length'},{done:true,partial:true}]){
    await simulate([{...flags,message:{tool_calls:[{function:{name:intent.name,arguments:intent.args}}]}}],'ollama');
  }
});

test('an incomplete final answer cannot replace a valid observation',async()=>{
  for(const flags of [{},{finish_reason:'length'},{finish_reason:'stop',status:'incomplete'}]){
    await simulate([request(),{choices:[{...flags,message:{content:'Today has appointments.'}}]}]);
  }
});
