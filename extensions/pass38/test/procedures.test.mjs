import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbench } from '../server.mjs';
import { compileWorkflow } from '../../../src/workflow-compiler.mjs';

const connections=[{id:'research',name:'Research library',url:'http://127.0.0.1:8999/mcp',allowReadOnlyTools:['lookup','summarize']}];
const definition=name=>({name,inputSchema:{type:'object',properties:{subject:{type:'string'}},required:['subject']},annotations:{readOnlyHint:true}});
const step=(id,toolName,args={},extra={})=>({id,serverId:'research',toolName,args,...extra});
const plan=subject=>({title:'Retrieve a source',steps:[step('read','lookup',{subject},{verify:{pointer:'/found',equals:true}})]});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function fixture(fn){
 const dir=await mkdtemp(join(tmpdir(),'jarvis-workflows-')),calls=[];
 const tools=[definition('lookup'),definition('summarize'),{...definition('edit'),annotations:{readOnlyHint:false}}];
 const adapter={inspect:async()=>tools,execute:async(_id,name,args)=>{
  calls.push({name,args});const found=args.subject!=='missing';
  return {structuredContent:{found,subject:args.subject},content:[{type:'text',text:found?String(args.subject):'no entry'}]};
 }};
 let wb,base;
 const start=async()=>{
  wb=createWorkbench({connections,adapter,secret:'test-private-token',jobStore:join(dir,'jobs.json')});
  await new Promise(r=>wb.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+wb.server.address().port;
 };
 const request=async(path,body,auth=true)=>{
  const response=await fetch(base+'/api/'+path,{method:body===undefined?'GET':'POST',headers:{...(auth?{Authorization:'Bearer test-private-token'}:{}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,data:await response.json()};
 };
 const done=async id=>{
  for(let i=0;i<200;i++){const {data}=await request('jobs/'+id);if(['completed','failed','blocked'].includes(data.job.status))return data.job;await delay(5);}
  throw Error('Job did not finish.');
 };
 const job=async spec=>{const {data}=await request('jobs',spec);await request('jobs/'+data.job.id+'/start',{});return done(data.job.id);};
 await start();
 try{await fn({request,job,done,calls,tools,adapter,restart:async()=>{await wb.close();await start();}});}finally{await wb.close();await rm(dir,{recursive:true,force:true});}
}

test('compiler orders forward dependencies and rejects cycles, unknown bindings and arbitrary executable fields',()=>{
 const spec={title:'Sources',steps:[step('summary','summarize',{subject:{$input:'query'}},{depends_on:['read']}),step('read','lookup',{subject:{$input:'query'}})]};
 assert.deepEqual(compileWorkflow(spec,{query:'ice'},connections).steps.map(s=>[s.id,s.args.subject]),[['read','ice'],['summary','ice']]);
 assert.throws(()=>compileWorkflow({...spec,steps:[{...spec.steps[0],depends_on:['no_step']}]},{query:'a'},connections),/unknown step/);
 assert.throws(()=>compileWorkflow({...spec,steps:[spec.steps[0],{...spec.steps[1],depends_on:['summary']}]},{query:'a'},connections),/cycle/);
 assert.throws(()=>compileWorkflow(spec,{},connections),/binding/);
 assert.throws(()=>compileWorkflow({...spec,steps:[{...spec.steps[1],script:'run untrusted command'}]},{query:'a'},connections),/Unsupported step/);
});

test('learn from a real failure, replay immutable cases, then promote and run with authorization, persistence and policy invalidation',async()=>fixture(async({request,job,done,calls,restart})=>{
 assert.equal((await request('procedures',undefined,false)).status,401);
 const bad=await job({title:'Retrieve a source',steps:[step('read','lookup',{subject:'missing'},{verify:{pointer:'/found',equals:true}})]});
 assert.equal(bad.status,'failed');assert.equal(bad.steps[0].observation.matched,false);assert.equal(bad.steps[0].status,'failed');
 const reference=await job(plan('ice'));assert.equal(reference.status,'completed');
 const created=await request('procedures',{project:'JARVIS',referenceJobId:reference.id,input:{query:'ice'},baselineJobId:bad.id});
 assert.equal(created.status,201);const id=created.data.procedure.id,route='procedures/'+id+'/';
 assert.equal((await request(route+'promote',{version:1})).status,409);
 const repair=await request(route+'propose',{});assert.equal(repair.status,201);assert.equal(repair.data.procedure.versions[1].diagnosis.jobId,bad.id);
 const before=calls.length;
 const evalResult=await request(route+'evaluate',{version:2});assert.equal(evalResult.data.candidate.passed,1);assert.equal(evalResult.data.baseline.passed,0);
 assert.equal(calls.length,before,'offline comparison may not call a live tool');
 assert.equal((await request(route+'promote',{version:2})).status,409,'synthesized candidate needs a distinct held-out job');
 const held=await job(plan('forest'));assert.equal((await request(route+'cases',{referenceJobId:held.id,input:{query:'forest'},role:'holdout'})).status,201);
 assert.equal((await request(route+'promote',{version:2})).status,200);
 const run=await request(route+'run',{input:{query:'maps'}});assert.equal(run.status,202);assert.equal((await done(run.data.jobId)).status,'completed');assert.equal(calls.at(-1).args.subject,'maps');
 const another=await job(plan('moon'));assert.equal((await request(route+'cases',{referenceJobId:another.id,input:{query:'moon'}})).status,201);
 assert.equal((await request(route+'run',{input:{query:'maps'}})).status,409);
 assert.equal((await request(route+'promote',{version:2})).status,200);
 assert.equal((await request(route+'propose',{spec:repair.data.procedure.versions[1].spec})).status,201);
 assert.equal((await request(route+'promote',{version:3})).status,409,'identical scores cannot count as improvement');
 await restart();const restored=(await request('procedures/'+id)).data;assert.equal(restored.procedure.activeVersion,2);assert.equal(restored.runs[0].status,'completed');
 const changed=await request('procedures/policy',{project:'JARVIS',expectedVersion:1});assert.equal(changed.status,200);
 assert.equal((await request(route+'run',{input:{query:'maps'}})).status,409);
 assert.equal((await request(route+'promote',{version:2})).status,409,'a pre-policy trace cannot revalidate itself');
 const fresh=await job(plan('rivers'));const next=(await request('procedures',{project:'JARVIS',referenceJobId:fresh.id})).data.procedure;
 assert.equal((await request('procedures/'+next.id+'/promote',{version:1})).status,200);
 assert.equal((await request('procedures/'+id)).data.procedure.cases.length,3,'archived evidence is retained');
}));

test('tool policy, state assertions and contract changes are enforced before invoking a procedure step',async()=>fixture(async({request,tools,job,calls})=>{
 const forbidden=await job({title:'Mutating observation',steps:[step('write','edit',{subject:'x'},{verify:{pointer:'/found',equals:true}})]});
 assert.equal(forbidden.status,'failed');assert.equal(calls.length,0);
 assert.equal((await request('procedures',{referenceJobId:forbidden.id})).status,409);
 const golden=await job(plan('one'));const rec=(await request('procedures',{referenceJobId:golden.id})).data.procedure;
 const route='procedures/'+rec.id+'/';assert.equal((await request(route+'promote',{version:1})).status,200);
 const count=calls.length;tools[0].inputSchema.required.push('scope');
 assert.equal((await request(route+'run',{})).status,409);assert.equal(calls.length,count);
 tools[0].inputSchema.required.pop();tools[0].annotations.readOnlyHint=false;
 assert.equal((await request(route+'run',{})).status,409);assert.equal(calls.length,count);
}));

test('changed policy during a live two-step run blocks the next call and preserves the first checkpoint',async()=>fixture(async({request,job,done,adapter,calls})=>{
 const spec={title:'Cross-check',steps:[step('one','lookup',{subject:'A'}),step('two','summarize',{subject:'B'})]};
 const reference=await job(spec);const p=(await request('procedures',{referenceJobId:reference.id})).data.procedure;
 const route='procedures/'+p.id+'/';await request(route+'promote',{version:1});
 const original=adapter.execute.bind(adapter);let release,signalStarted;const started=new Promise(r=>signalStarted=r);
 adapter.execute=async(...args)=>{if(args[1]==='lookup'){signalStarted();await new Promise(r=>release=r);}return original(...args);};
 const run=await request(route+'run',{});await started;await request('procedures/policy',{project:'General',expectedVersion:1});release();
 const failed=await done(run.data.jobId);assert.equal(failed.status,'failed');assert.equal(failed.steps[0].status,'completed');assert.equal(failed.steps[1].status,'failed');assert.equal(calls.length,3);
}));

test('holdout observations are excluded from synthesis and a failing holdout blocks activation',async()=>fixture(async({request,job})=>{
 const gold=await job(plan('Library'));const bad=await job(plan('missing'));
 const p=(await request('procedures',{referenceJobId:gold.id,baselineJobId:bad.id,input:{query:'Library'}})).data.procedure;
 const route='procedures/'+p.id+'/';const held=await job(plan('Gazette'));
 await request(route+'cases',{referenceJobId:held.id,role:'holdout',input:{query:'News'}});
 const {data}=await request(route+'propose',{});const v=data.procedure.versions[1];
 assert.deepEqual(v.sourceJobIds,[gold.id]);assert.deepEqual(v.spec.steps[0].args,{subject:{$input:'query'}});
 const result=(await request(route+'evaluate',{version:2})).data;
 assert.equal(result.candidate.passed,1);assert.equal(result.candidate.total,2);assert.equal(result.distinctHoldouts,1);assert.equal(result.eligible,false);
 assert.equal((await request(route+'promote',{version:2})).status,409);
}));

test('rollback restores prior behavior only for inputs that still have a passing frozen trace',async()=>fixture(async({request,job,done})=>{
 const original=await job(plan('A'));
 const p=(await request('procedures',{referenceJobId:original.id,input:{first:'A',second:'A'}})).data.procedure;
 const route='procedures/'+p.id+'/';assert.equal((await request(route+'promote',{version:1})).status,200);
 const added=await job(plan('B'));await request(route+'cases',{referenceJobId:added.id,role:'example',input:{first:'B',second:'Q'}});
 const held=await job(plan('C'));await request(route+'cases',{referenceJobId:held.id,role:'holdout',input:{first:'C',second:'R'}});
 assert.equal((await request(route+'propose',{})).status,201);assert.equal((await request(route+'promote',{version:2})).status,200);
 const roll=await request(route+'rollback',{version:1});assert.equal(roll.status,200);assert.deepEqual(roll.data.procedure.versions[0].validation.allowedCases,[original.id]);
 assert.equal((await request(route+'run',{input:{first:'B',second:'Q'}})).status,409);
 const accepted=await request(route+'run',{input:{first:'A',second:'A'}});assert.equal((await done(accepted.data.jobId)).status,'completed');
}));

test('branching revisions require independent held-out coverage of each path before activation',async()=>fixture(async({request,job,done,calls})=>{
 const full=(name,action,subject)=>({title:'Lookup or digest',steps:[step(name,action,{subject})]});
 const first=await job(full('read','lookup','spring'));
 const base=(await request('procedures',{referenceJobId:first.id,input:{mode:'read',query:'spring'}})).data.procedure;
 const path='procedures/'+base.id+'/';
 const alt=await job(full('digest','summarize','summer'));
 await request(path+'cases',{referenceJobId:alt.id,input:{mode:'summarize',query:'summer'},role:'holdout'});
 const spec={title:'Lookup or digest',decision:{input:'mode',branches:[
   {equals:'read',steps:['read']},{equals:'summarize',steps:['digest']}]},
   steps:[step('read','lookup',{subject:{$input:'query'}}),step('digest','summarize',{subject:{$input:'query'}})]};
 assert.equal((await request(path+'propose',{spec})).status,201);
 const checked=(await request(path+'evaluate',{version:2})).data;
 assert.equal(checked.eligible,false);assert.deepEqual(checked.branchCoverage.missingDistinctHoldouts,[0]);
 assert.equal((await request(path+'promote',{version:2})).status,409);
 const another=await job(full('read','lookup','autumn'));
 await request(path+'cases',{referenceJobId:another.id,input:{mode:'read',query:'autumn'},role:'holdout'});
 assert.equal((await request(path+'promote',{version:2})).status,200);
 const n=calls.length;
 assert.equal((await request(path+'run',{input:{mode:'unknown',query:'winter'}})).status,409);
 assert.equal(calls.length,n);
 const run=await request(path+'run',{input:{mode:'summarize',query:'winter'}});
 assert.equal((await done(run.data.jobId)).status,'completed');
 assert.deepEqual(calls.slice(n),[{name:'summarize',args:{subject:'winter'}}]);
 const trajectory=await request('jobs/'+run.data.jobId+'/trajectory');
 assert.equal(trajectory.data.procedure.branch,1);
 assert.equal(trajectory.data.complete,true);
 assert.equal(JSON.stringify(trajectory.data).includes('winter'),false);
}));

test('a branch cannot choose duplicate labels, omit a dependency or leave untested steps unreachable',()=>{
 const spec={title:'Choose',steps:[step('a','lookup'),step('b','summarize',{}, {depends_on:['a']})]};
 const compile=branches=>compileWorkflow({...spec,decision:{input:'flag',branches}},{flag:1},connections);
 assert.throws(()=>compile([{equals:1,steps:['a']},{equals:1,steps:['a','b']}]),/distinct/);
 assert.throws(()=>compile([{equals:1,steps:['a']},{equals:2,steps:['b']}]),/dependencies/);
 assert.throws(()=>compile([{equals:1,steps:['a']},{equals:2,steps:['a']}]),/Unreachable/);
 assert.throws(()=>compile([{equals:'1',steps:['a']},{equals:2,steps:['a','b']}]),/matches/);
});
