import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {createWorkbench} from '../server.mjs';
import {JobOrchestrator,validatePlan} from '../orchestrator.mjs';
import {plannerConfig} from '../../../src/workflow-planner.mjs';
import {compileWorkflow,callRecord,inferProcedure,replay} from '../../../src/workflow-compiler.mjs';

const id='notes', token='local-workflow-test-auth';
const connections=[{id,url:'http://127.0.0.1:38001/mcp',allowReadOnlyTools:['search_notes','get_note','run_shell','list_tasks']}];
const schema=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const method=(name,input,output)=>({name,inputSchema:schema(input),...(output?{outputSchema:schema(output)}:{}),annotations:{readOnlyHint:true}});
const catalog=()=>[method('search_notes',{query:{type:'string',maxLength:32}},{id:{type:'integer'},found:{type:'boolean'}}),
  method('get_note',{id:{type:'integer',minimum:1,maximum:99}}),method('run_shell',{cmd:{type:'string'}}),
  {...method('list_tasks',{}),annotations:{readOnlyHint:false}}];
const ref=(step='search',pointer='/id')=>({$result:{step,pointer}});
function samplePlan(){
 return {title:'Read project status',steps:[
   {id:'read',toolName:'get_note',args:{id:ref()},depends_on:['search']},
   {id:'search',toolName:'search_notes',args:{query:'release'},verify:{pointer:'/found',equals:true}}
 ]};
}
const manual=()=>({...samplePlan(),steps:samplePlan().steps.map(s=>({...s,serverId:id}))});
async function fixture(fn){
 const dir=await mkdtemp(join(tmpdir(),'jarvis-dataflow-')),calls=[],prompts=[],tools=catalog();
 const state={reply:samplePlan(),result:{id:47,found:true,privateField:'do not retain'}};
 const model=createServer(async(req,res)=>{
   assert.equal(req.url,'/v1/chat/completions');const parts=[];for await(const part of req)parts.push(part);
   const body=JSON.parse(Buffer.concat(parts));prompts.push(body);res.setHeader('Content-Type','application/json');
   res.end(JSON.stringify({model:body.model,choices:[{message:{content:JSON.stringify(state.reply)}}]}));
 });
 const listen=server=>new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 await listen(model);
 const adapter={inspect:async()=>tools,execute:async(server,tool,args)=>{
  calls.push({server,tool,args});
  if(tool==='search_notes')return {structuredContent:state.result,content:[]};
  return {content:[{type:'text',text:'ready'}]};
 }};
 const wb=createWorkbench({connections,adapter,jobStore:join(dir,'jobs.json'),secret:token,
  plannerOptions:plannerConfig({JARVIS_WORKFLOW_PLANNER_URL:'http://127.0.0.1:'+model.address().port,JARVIS_WORKFLOW_PLANNER_MODEL:'fixture'})});
 await listen(wb.server);
 const request=async(route,body,auth=token)=>{
  const response=await fetch('http://127.0.0.1:'+wb.server.address().port+'/api/'+route,{method:body?'POST':'GET',headers:{'content-type':'application/json',authorization:'Bearer '+auth},...(body?{body:JSON.stringify(body)}:{})});
  return {code:response.status,...await response.json()};
 };
 async function run(plan){
  const {job}=await request('jobs',plan);await request('jobs/'+job.id+'/start',{});
  for(let i=0;i<250;i++){const {job:current}=await request('jobs/'+job.id);if(['completed','blocked','failed'].includes(current.status))return current;await pause(8);}
  throw Error('job did not finish');
 }
 const propose=()=>request('workflow-proposal',{goal:'Read the release note',serverId:id});
 try{await fn({wb,state,tools,calls,prompts,propose,request,run,dir});}
 finally{await wb.close();await new Promise(done=>model.close(done));await rm(dir,{recursive:true,force:true});}
}
test('authenticated local model drafts a reordered typed graph; only an explicit run executes, retaining selected fields',()=>fixture(async({propose,request,run,prompts,calls,dir})=>{
 assert.equal((await request('workflow-proposal',{goal:'g',serverId:id},'no')).code,401);
 const draft=await propose();assert.equal(draft.code,200);assert.deepEqual(draft.plan.steps.map(s=>s.id),['search','read']);
 assert.equal((await request('jobs')).items.length,0);assert.equal(calls.length,0);assert.equal(prompts.length,1);
 assert.deepEqual(JSON.parse(prompts[0].messages[1].content).tools.map(t=>t.name),['search_notes','get_note']);
 assert.ok(draft.plan.steps.every(s=>s.readContract.length===64));
 assert.deepEqual(draft.skillContext.skills,['read-scope@1','note-read@1']);
 assert.equal(draft.skillContext.reportedCachedPromptTokens,null);
 const repeated=await propose();assert.ok(repeated.skillContext.assembledFromCache);
 assert.equal(prompts[1].messages[0].content,prompts[0].messages[0].content);
 assert.match(prompts[0].messages[0].content,/note-read@1/);
 const job=await run(draft.plan);assert.equal(job.status,'completed',job.error);
 assert.deepEqual(calls.map(c=>c.args),[{query:'release'},{id:47}]);assert.deepEqual(job.steps[0].boundFields,{id:47});
 assert.deepEqual(job.steps[1].resolvedArgs,{id:47});assert.deepEqual(job.steps[1].args,{id:ref()});
 assert.ok(!(await readFile(join(dir,'jobs.json'),'utf8')).includes('do not retain'));
}));
test('planner fails closed on unadvertised or broad actions, invalid argument, unknown field, type mismatch and extra instructions',()=>fixture(async({state,propose,calls})=>{
 for(const mutate of [
  p=>p.steps[0].toolName='run_shell',p=>p.steps[0].toolName='list_tasks',p=>p.steps[0].program='return true',
  p=>p.steps[0].args={id:'47'},p=>p.steps[0].args={id:100},p=>p.steps[0].args={unknown:1},
  p=>p.steps[0].args={id:ref('search','/missing')},p=>p.steps[0].args={id:ref('search','/found')},
  p=>p.steps[1].verify={pointer:'/missing',equals:'x'},p=>p.steps[1].verify={pointer:'/found',equals:2}
 ]){
  state.reply=samplePlan();mutate(state.reply);assert.equal((await propose()).code,422);
 }
 assert.equal(calls.length,0);
}));
test('a missing source, failed assertion, value outside the sink constraint, or changed contract blocks the downstream operation',()=>fixture(async({state,tools,propose,run,calls})=>{
 const draft=await propose();
 for(const result of [{found:false,id:47},{found:true},{found:true,id:'47'},{found:true,id:105}]){
  state.result=result;calls.length=0;const job=await run(draft.plan);assert.equal(job.status,'failed');assert.deepEqual(calls.map(c=>c.tool),['search_notes']);
 }
 state.result={found:true,id:47};tools[1].inputSchema.properties.id.maximum=72;
 calls.length=0;const job=await run(draft.plan);assert.equal(job.status,'failed');assert.match(job.error,/contract changed/);assert.deepEqual(calls.map(c=>c.tool),['search_notes']);
}));
test('compiled procedures retain typed result references and frozen traces; rejects cross-server transfer, cycles, missing dependencies and nested references',()=>{
 const plan=manual();const graph=compileWorkflow(plan,{},connections);
 const cases=[{jobId:'test',input:{},calls:graph.steps.map(callRecord)}];
 assert.equal(replay(inferProcedure(plan.title,cases),cases,connections).passed,1);
 const others=[...connections,{...connections[0],id:'other'}];
 for(const mutate of [p=>p.steps[0].serverId='other',p=>p.steps[0].depends_on=[],p=>p.steps[1].depends_on=['read'],
  p=>p.steps[0].args.id=ref('search','/__proto__'),p=>p.steps[0].args.id={nested:ref()},p=>p.steps[0].args.id=ref('search','/a/b')]){
   const p=manual();mutate(p);assert.throws(()=>validatePlan(p,others));
 }
 assert.throws(()=>plannerConfig({JARVIS_WORKFLOW_PLANNER_URL:'https://external.invalid',JARVIS_WORKFLOW_PLANNER_MODEL:'x'}),/loopback/);
 assert.equal(plannerConfig({}),null);
});

test('restart after failed consumer can resume with the persisted scalar without rerunning the producer; revoked source permission blocks reuse',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'workflow-resume-')),file=join(dir,'jobs.json'),tools=catalog();
 let failed=true,reads=0;
 const adapter={inspect:async()=>tools,execute:async(server,tool,args)=>{
  if(tool==='search_notes'){reads++;return {structuredContent:{id:47,found:true}};}
  assert.deepEqual(args,{id:47});return {isError:failed,content:[]};
 }};
 let engine=new JobOrchestrator({file,connections,adapter});
 async function terminal(id){for(let i=0;i<250;i++){const job=await engine.get(id);if(['failed','completed'].includes(job.status))return job;await pause(8);}throw Error('timeout');}
 try{
  const {id}=await engine.create(manual());await engine.start(id);assert.equal((await terminal(id)).status,'failed');assert.equal(reads,1);
  await engine.close();engine=new JobOrchestrator({file,connections,adapter});failed=false;
  tools[0].annotations.readOnlyHint=false;await engine.resume(id,{acknowledgeSideEffects:true});
  assert.match((await terminal(id)).error,/Source tool permission/);assert.equal(reads,1);
  tools[0].annotations.readOnlyHint=true;await engine.resume(id,{acknowledgeSideEffects:true});
  assert.equal((await terminal(id)).status,'completed');assert.equal(reads,1);
 }finally{await engine.close();await rm(dir,{recursive:true,force:true});}
});

test('shipped demo MCP answers a proposed status check over real loopback HTTP',async()=>{
 const {createDemoMcp}=await import('../integration/demo-mcp-server.mjs');
 const {callMcp}=await import('../mcp-modern-wire.mjs');
 const {WorkflowPlanner}=await import('../../../src/workflow-planner.mjs');
 const mcp=createDemoMcp(),server=createServer(async(req,res)=>{for await(const _ of req){}res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({title:'Confirm service readiness',steps:[
  {id:'check',toolName:'get_info',args:{},verify:{pointer:'/ready',equals:true}}]})}}]}));});
 const listen=svc=>new Promise(ok=>svc.listen(0,'127.0.0.1',ok));
 await Promise.all([listen(mcp),listen(server)]);
 const local={id:'demo_local',url:'http://127.0.0.1:'+mcp.address().port+'/mcp',allowReadOnlyTools:['get_info']};
 const adapter={inspect:async()=>(await callMcp(local,'tools/list')).tools,execute:async(id,name,args)=>callMcp(local,'tools/call',{name,arguments:args})};
 const dir=await mkdtemp(join(tmpdir(),'workflow-wire-')),engine=new JobOrchestrator({file:join(dir,'jobs.json'),connections:[local],adapter});
 try{
  const planner=new WorkflowPlanner({origin:'http://127.0.0.1:'+server.address().port,model:'fixture'},[local],adapter);
  const {plan}=await planner.propose({goal:'Confirm local readiness',serverId:'demo_local'});
  const job=await engine.create(plan);await engine.start(job.id);
  let final;
  for(let i=0;i<250;i++){final=await engine.get(job.id);if(['completed','failed'].includes(final.status))break;await pause(8);}
  assert.equal(final.status,'completed');assert.equal(final.steps[0].observation.matched,true);
 }finally{await engine.close();await Promise.all([mcp,server].map(svc=>new Promise(ok=>svc.close(ok))));await rm(dir,{recursive:true,force:true});}
});
