/** Pass 38 durable, permission-gated, deterministic MCP workflow executor.
 * Every job starts from an explicitly submitted structured plan.
 * Unknown tool outcomes after interruption are never replayed automatically.
 */
import {EffectLedger} from './effect-ledger.mjs';
import {normalizeIntent,checkIntent} from '../../src/job-intent.mjs';
import {schedulingView} from '../../src/job-scheduler.mjs';
import {migrateJournal,recordEvent,readDelivery,acknowledgeDelivery,publicJob,submission} from '../../src/job-delivery.mjs';
import {randomUUID} from 'node:crypto';
import {normalizeObservation,verifyObservation} from './observation.mjs';
import {binding, checkArguments, extractFields, orderSteps, referencedFields, resolveArgs} from '../../src/workflow-dataflow.mjs';
import {contractFingerprint,digest} from '../../src/workflow-contract.mjs';
import {actionBudget,checkStepInput,reserve,reviewFailure,reviewResult,usage} from '../../src/typed-review.mjs';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {constantTimeEqual, policyForTool, sanitizeToolResult, validateArgs} from './gateway-core.mjs';

const validId=/^[a-zA-Z][\w-]{0,55}$/;
const toolId=/^[a-zA-Z][A-Za-z0-9_.:/-]{0,119}$/;
const snapshot=x=>structuredClone(x);
const now=()=>new Date().toISOString();
export function validatePlan(input,connections){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('A workflow object is required');
 const title=String(input.title||'').trim();
 if(!title||title.length>100)throw Error('Workflow title must be 1–100 characters');
 if(!Array.isArray(input.steps)||!input.steps.length||input.steps.length>12)throw Error('Workflow must have 1–12 steps');
 const ids=new Set(), known=new Set(connections.map(c=>c.id));
 const steps=input.steps.map((s,i)=>{
  if(!s||typeof s!=='object'||Array.isArray(s))throw Error('Invalid workflow step');
  const id=s.id??`step${i+1}`;
  if(typeof id!=='string'||!validId.test(id))throw Error('Invalid step id');
  if(ids.has(id))throw Error('Duplicate step id');ids.add(id);
  if(typeof s.serverId!=='string'||!known.has(s.serverId))throw Error('Step uses a server that is not configured');
  if(typeof s.toolName!=='string'||!toolId.test(s.toolName))throw Error('Invalid tool name');
  const args=validateArgs(s.args??{});
  // Reject prototype-polluting keys and embedded template/interpolation syntax.
  const walk=(x,depth=0)=>{if(!x||typeof x!=='object')return;for(const [k,v] of Object.entries(x)){
    if(['__proto__','prototype','constructor'].includes(k))throw Error('Unsafe argument key');
    if(k==='$result' && depth!==1)throw Error('Result bindings must occupy a complete top-level argument.');
    walk(v,depth+1);
  }};walk(args);
  const verify=normalizeObservation(s.verify);
  const intent=normalizeIntent(s.intent,args);
  if(s.readContract !== undefined && (typeof s.readContract !== 'string' || !/^[0-9a-f]{64}$/.test(s.readContract)))throw Error('Invalid reviewed tool contract.');
  return {id,...(intent?{intent}:{}),...(s.readContract ? {readContract:s.readContract} : {}),...(s.depends_on !== undefined ? {depends_on:snapshot(s.depends_on)} : {}),serverId:s.serverId,toolName:s.toolName,args:snapshot(args),...(verify?{verify}:{}),status:'pending',result:null,startedAt:null,finishedAt:null};
 });
 return {title,steps:orderSteps(steps),...(input.budget!==undefined?{budget:actionBudget(input.budget)}:{})};
}
export class JobOrchestrator{
 #jobs=new Map();#tokens=new Map();#worker=null;#writes=Promise.resolve();#ready;#closed=false;
 constructor({file,connections,adapter,mutations=false,approvalSecret=null,onEvent=()=>{},authorizeProcedure=null,schedulingPolicy='fifo',effects=null,sharedBudget}){
  if(!file||!path.isAbsolute(file))throw Error('Job storage must use an absolute path');
  if(!['fifo','tool-aware'].includes(schedulingPolicy))throw Error('Unknown job queue policy');
  this.schedulingPolicy=schedulingPolicy;
  this.sharedBudget=Object.freeze(actionBudget(sharedBudget,true));
  this.ownsEffects=!effects;this.effects=effects??new EffectLedger(file+'.effects.sqlite');
  this.file=file;this.connections=connections;this.adapter=adapter;this.mutations=mutations;
  this.approvalSecret=approvalSecret;this.onEvent=onEvent;this.authorizeProcedure=authorizeProcedure;this.#ready=this.#load();
 }
 async #load(){
  let content;try{content=JSON.parse(await readFile(this.file,'utf8'));}catch(e){if(e.code==='ENOENT')return;throw e;}
  if(!Array.isArray(content.jobs))throw Error('Invalid task state file');
  let recovered=false;
  for(const job of content.jobs){
   migrateJournal(job);
   if(job.status==='running'||job.status==='queued'){
    job.status='interrupted';job.error='Interrupted at gateway restart; review and resume explicitly.';
    for(const step of job.steps)if(step.status==='running')step.status='interrupted';
    this.#record(job,'interrupted');recovered=true;
   }
   for(const step of job.steps){const receipt=this.effects.receipt('job:'+job.id+':'+step.id);if(receipt){const {result,...metadata}=receipt;step.effect=metadata;}}
   if(job.status==='awaiting_approval')job.error='Approval not retained across restarts; approve explicitly.';
   this.#jobs.set(job.id,job);
  }
  if(recovered)await this.#save();
  // Do not automatically execute restored jobs, even previously queued ones.
 }
 async #save(){
  const data=JSON.stringify({version:1,jobs:[...this.#jobs.values()]});
  const filename=this.file;
  this.#writes=this.#writes.catch(()=>{}).then(async()=>{
   await mkdir(path.dirname(filename),{recursive:true,mode:0o700});
   const tmp=filename+'.'+randomUUID()+'.tmp';
   await writeFile(tmp,data,{mode:0o600,flag:'wx'});
   await rename(tmp,filename);
  });
  return this.#writes;
 }
 #record(job,type,stepId=null){
  const item={at:now(),type,stepId};job.events.unshift(item);job.events.length=Math.min(job.events.length,50);job.updatedAt=item.at;recordEvent(job,item);
  try{this.onEvent({time:item.at,type,serverId:job.steps.find(x=>x.id===stepId)?.serverId||null,toolName:job.steps.find(x=>x.id===stepId)?.toolName||null,jobId:job.id});}catch{}
 }
 async schedule(){await this.#ready;return schedulingView(this.#jobs.values(),this.schedulingPolicy);}
 async list(){await this.#ready;const result=[...this.#jobs.values()].map(j=>({id:j.id,title:j.title,status:j.status,...(j.procedure?{procedureId:j.procedure.id,version:j.procedure.version}:{}),updatedAt:j.updatedAt,progress:j.steps.filter(s=>s.status==='completed').length,total:j.steps.length})).reverse();await this.#writes;return result;}
 async get(id){
  await this.#ready;const job=this.#jobs.get(id);if(!job)throw Error('Job not found');
  const result=publicJob(job);
  for(const step of result.steps){
   if(step.policy!=='approval')continue;
   const receipt=this.effects.receipt('job:'+id+':'+step.id);
   if(receipt){const {result:payload,...publicReceipt}=receipt;step.effect=publicReceipt;}
  }
  await this.#writes;return result;
 }
 // Evaluation export deliberately excludes prompts, job titles, parameter values, replies and approval material.
 async trajectory(id){
  await this.#ready;
  const job=this.#jobs.get(id);if(!job)throw Error('Job not found');
  await this.#writes;
  const journal=job.delivery;
  const trace={version:1,jobId:id,status:job.status,createdAt:job.createdAt,updatedAt:job.updatedAt,
   complete:journal.origin==='creation'&&journal.events.length===journal.seq,
   eventCount:journal.seq,events:snapshot(journal.events),actions:usage(job),
   steps:job.steps.map(step=>({
    id:step.id,server:step.serverId,tool:step.toolName,status:step.status,policy:step.policy??null,
    contract:step.contract??null,argsHash:digest(step.resolvedArgs??step.args),review:snapshot(step.review??null),
    resultHash:step.result?digest(step.result):null,verified:step.observation?.matched??null,
    startedAt:step.startedAt,finishedAt:step.finishedAt,
    transactions:this.effects.history('job:'+id+':'+step.id)
   }))};
  if(job.procedure){
   const {id,version,policyVersion,branch}=job.procedure;
   trace.procedure={id,version,policyVersion,...(branch!==undefined?{branch}:{})};
  }
  return {...trace,traceHash:digest(trace)};
 }
 async reconcile(id){
  await this.#ready;
  const job=this.#jobs.get(id);if(!job)throw Error('Job not found');
  if(!['failed','interrupted','cancelled'].includes(job.status))throw Error('Inspect a stopped job before reconciling its write.');
  const step=job.steps[job.cursor];
  if(!step || step.policy!=='approval'||!step.effect)throw Error('This step has no prior operation to reconcile.');
  const conn=this.connections.find(c=>c.id===step.serverId);
  if(!conn)throw Error('MCP server no longer configured');
  const tools=await this.adapter.inspect(conn.id),tool=tools.find(t=>t.name===step.toolName);
  if(!tool||contractFingerprint(conn,tool)!==step.contract)throw Error('Reviewed tool contract changed.');
  if(job.steps[job.cursor]!==step||!['failed','interrupted','cancelled'].includes(job.status))throw Error('Job changed during reconciliation.');
  const key='job:'+id+':'+step.id;
  try{
   const adapter=this.#checkedAdapter(job,step,conn,tools,null,true);
   await this.effects.reconcile({id:key,connection:conn,tool,tools,args:step.args,adapter});
  }finally{
   const {result,...receipt}=this.effects.receipt(key);
   step.effect=receipt;
   this.#record(job,'receipt_checked',step.id);
   await this.#save();
  }
  return publicJob(job);
 }
 async replay(id,client,after,limit){await this.#ready;const job=this.#jobs.get(id);if(!job)throw Error('Job not found');
  const response=readDelivery(job,client,after,limit);await this.#save();return response;
 }
 async acknowledge(id,client,through){await this.#ready;const job=this.#jobs.get(id);if(!job)throw Error('Job not found');
  const response=acknowledgeDelivery(job,client,through);await this.#save();return response;
 }
 async create(input,procedure=null){await this.#ready;
  const plan=validatePlan(input,this.connections),key=submission(input,{plan,procedure});
  if(key){
   const existing=[...this.#jobs.values()].find(j=>j.submissionKey===key.submissionKey);
   if(existing){if(existing.submissionDigest!==key.submissionDigest)throw Object.assign(Error('Request ID already used for another workflow.'),{status:409});await this.#save();return publicJob(existing);}
  }
  if(this.#jobs.size>=60)throw Error('Workflow storage is full (60 jobs)');
  const id=randomUUID(),at=now();
  const job={id,effectVersion:1,title:plan.title,budget:actionBudget(plan.budget),charges:[],...(procedure?{procedure:snapshot(procedure)}:{}),status:'draft',cursor:0,steps:plan.steps,events:[],createdAt:at,updatedAt:at,error:null,cancelRequested:false};
  Object.assign(job,key);migrateJournal(job);this.#jobs.set(id,job);this.#record(job,'created');await this.#save();return publicJob(job);
 }
 async start(id){await this.#ready;const j=this.#jobs.get(id);if(!j)throw Error('Job not found');
  if(j.status!=='draft')throw Error('Job cannot be started in this state');
  j.startedAt??=now();j.status='queued';j.queuedAt=now();this.#record(j,'queued');await this.#save();this.#kick();return publicJob(j);
 }
 async resume(id,{acknowledgeSideEffects=false}={}){
  await this.#ready;const j=this.#jobs.get(id);if(!j)throw Error('Job not found');
  if(!['interrupted','failed'].includes(j.status))throw Error('Job cannot be resumed in this state');
  const s=j.steps.find(x=>['interrupted','failed','running'].includes(x.status));
  // Never assume a partially executed tool was harmless: require manual acknowledgment.
  if(s && !j.effectVersion && s.policy==='approval')throw Error('Legacy mutation has no effect receipt. Reconcile its external result before submitting a new workflow.');
  if(s&&acknowledgeSideEffects!==true)throw Error('Acknowledgment required: interrupted or failed tool may already have executed');
  if(s){
   this.#tokens.delete(j.id+'/'+s.id);
   if(s.review?.status==='escalated')this.#record(j,'review_acknowledged',s.id);
   s.status='pending';s.result=null;s.startedAt=null;s.finishedAt=null;
   delete s.observation;delete s.review;delete s.boundFields;
  }
  j.error=null;j.status='queued';j.queuedAt=now();this.#record(j,'resumed');await this.#save();this.#kick();return publicJob(j);
 }
 async approve(id,passphrase){
  await this.#ready;const j=this.#jobs.get(id);if(!j)throw Error('Job not found');
  if(j.status!=='awaiting_approval')throw Error('Job is not awaiting approval');
  if(!this.mutations||!this.approvalSecret)throw Error('Tool approvals are disabled');
  if(!constantTimeEqual(passphrase??'',this.approvalSecret))throw Error('Administrator approval passphrase required');
  const step=j.steps[j.cursor];if(!step||step.status!=='awaiting_approval')throw Error('No step awaiting approval');
  this.#tokens.set(`${j.id}/${step.id}`,{expires:Date.now()+60_000,serverId:step.serverId,toolName:step.toolName,contract:step.contract,args:JSON.stringify(step.args)});
  step.status='pending';j.status='queued';j.queuedAt=now();this.#record(j,'approved',step.id);await this.#save();this.#kick();return publicJob(j);
 }
 async cancel(id){await this.#ready;const j=this.#jobs.get(id);if(!j)throw Error('Job not found');
  if(['completed','cancelled'].includes(j.status))return publicJob(j);
  j.cancelRequested=true;
  this.#tokens.delete(j.id+'/'+j.steps[j.cursor]?.id);
  if(j.status!=='running'){j.status='cancelled';this.#record(j,'cancelled');}
  else this.#record(j,'cancel_requested');
  await this.#save();return publicJob(j);
 }
 #kick(){if(this.#worker||this.#closed)return;this.#worker=this.#drain().catch(()=>{}).finally(()=>{this.#worker=null;if([...this.#jobs.values()].some(j=>j.status==='queued'))this.#kick();});}
 async #drain(){while(!this.#closed){const view=schedulingView(this.#jobs.values(),this.schedulingPolicy);
   const queue=this.schedulingPolicy==='fifo'?view.fifo:view.toolAware;
   const j=queue.length?this.#jobs.get(queue[0].id):null;if(!j)return;
   j.status='running';this.#record(j,'running');await this.#save();
   try{await this.#run(j);}catch(e){const step=j.steps[j.cursor];if(step?.status==='running'){
     this.#tokens.delete(j.id+'/'+step.id);
     step.status='failed';step.finishedAt=now();
     step.review=reviewFailure(e,step);
     if(step.review.status==='escalated')this.#record(j,'owner_review_required',step.id);
    }
     j.error=String(e?.message||e).slice(0,240);j.status='failed';this.#record(j,'failed',step?.id??null);await this.#save();}
  }}
 // Route primary calls, target checks and receipt reads through the same
 // reservation path. Write reservations happen before the ledger goes IN_FLIGHT.
 #checkedAdapter(job,step,conn,tools,token,reconcile=false){
  const check=()=>{
   if(!reconcile&&(job.cancelRequested||job.status!=='running'))throw Error('Cancelled before tool dispatch.');
   if(reconcile&&(!['failed','interrupted','cancelled'].includes(job.status)||job.steps[job.cursor]!==step))throw Error('Job changed during reconciliation.');
   if(job.procedure){
    if(!this.authorizeProcedure)throw Error('Procedure authorization is unavailable.');
    this.authorizeProcedure(job.procedure);
   }
  };
  const grant=()=>{
   if(!this.mutations||!this.approvalSecret||!token||token.expires<=Date.now()||
      token.serverId!==step.serverId||token.toolName!==step.toolName||token.contract!==step.contract||
      token.args!==JSON.stringify(step.args))throw Error('Approval expired or changed. Request fresh approval.');
  };
  let reserved=false;
  return {
   reserveWrite:async()=>{
    check();grant();reserve(job,step,this.#jobs.values(),this.sharedBudget,true);
    await this.#save();check();grant();reserved=true;
   },
   execute:async(serverId,name,args)=>{
    check();
    const main=name===step.toolName;
    const write=main&&step.policy==='approval';
    const tool=tools.find(t=>t.name===name);
    if(!tool||serverId!==conn.id)throw Error('Unknown workflow dispatch.');
    const contract=contractFingerprint(conn,tool);
    if(write){
     grant();if(!reserved||reconcile)throw Error('Write has no action reservation.');
     reserved=false;
    }else{
     reserve(job,step,this.#jobs.values(),this.sharedBudget,false);
     await this.#save();check();
    }
    if(contractFingerprint(conn,tool)!==contract||(main&&contract!==step.contract)||
       policyForTool(tool,conn.allowReadOnlyTools)!==(write?'approval':'read'))throw Error('Tool authorization changed before dispatch.');
    const result=await this.adapter.execute(serverId,name,args);
    if(main&&!write)step.result=sanitizeToolResult(result);
    const review=reviewResult(tool,result,write);
    if(main)step.review=review;
    return result;
   }
  };
 }
 async #run(j){
  while(j.cursor<j.steps.length){
   if(j.cancelRequested){j.status='cancelled';this.#record(j,'cancelled');await this.#save();return;}
   const step=j.steps[j.cursor];if(step.status==='completed'){j.cursor++;continue;}
   step.status='running';step.startedAt=now();this.#record(j,'step_started',step.id);await this.#save();
   const conn=this.connections.find(x=>x.id===step.serverId);
   if(!conn)throw Error('MCP server no longer configured');
   const tools=await this.adapter.inspect(step.serverId);
   if(new Set(tools.map(t=>t.name)).size!==tools.length)throw Error('Ambiguous tool inventory.');
   const tool=tools.find(t=>t.name===step.toolName);
   if(!tool)throw Error(`Tool ${step.toolName} is not advertised by this server`);
   const policy=policyForTool(tool,conn.allowReadOnlyTools);
   const effectId='job:'+j.id+':'+step.id;
   const previousEffect=this.effects.receipt(effectId);
   if((previousEffect||step.policy==='approval') && policy==='read')throw Error('A prior mutation cannot be reclassified as a read.');
   if(step.policy==='read'&&step.contract!==contractFingerprint(conn,tool))throw Error('Read tool contract changed. Review a new workflow.');
   step.policy=policy;
   step.contract=contractFingerprint(conn,tool);
   const exports=referencedFields(j.steps,step.id);
   const hasResult=Object.values(step.args).some(value=>binding(value));
   const restricted=Boolean(step.readContract || hasResult || exports.size);
   if(restricted && policy!=='read')throw Error('Workflow bindings and reviewed proposals require allowlisted read-only tools.');
   if(step.readContract && step.readContract!==step.contract)throw Error('Reviewed tool contract changed; request a new proposal.');
   if(hasResult){
    for(const value of Object.values(step.args)){
     const ref=binding(value);if(!ref)continue;
     const source=j.steps.find(item=>item.id===ref.step);
     const sourceTool=tools.find(item=>item.name===source.toolName);
     if(!sourceTool || policyForTool(sourceTool,conn.allowReadOnlyTools)!=='read' || contractFingerprint(conn,sourceTool)!==source.contract)throw Error('Source tool permission or contract changed before result reuse.');
    }
   }
   const args=hasResult ? resolveArgs(step,j.steps) : step.args;
   if(restricted)checkArguments(args,tool.inputSchema);
   else checkStepInput(tool,args,policy==='read'?undefined:conn.effectContracts?.find(r=>r.tool===step.toolName)?.keyArgument);
   if(hasResult)step.resolvedArgs=args;
   if(step.verify && policy!=='read')throw Error('Verify the resulting state in a separate approved read step.');
   if(j.procedure && (policy!=='read'||j.procedure.contracts[step.serverId+'/'+step.toolName]!==step.contract))throw Error('Procedure tool contract changed or lacks read permission.');
   if(step.intent&&policy==='read')throw Error('Target intents apply to mutating steps only.');
   const key=j.id+'/'+step.id,token=this.#tokens.get(key);this.#tokens.delete(key);
   const adapter=this.#checkedAdapter(j,step,conn,tools,token);
   if(policy!=='read'){
    if(!this.mutations||!this.approvalSecret){step.status='blocked';j.status='blocked';this.#record(j,'blocked',step.id);await this.#save();return;}
    if(step.intent && !previousEffect){
     step.intentReceipt=await checkIntent(step,conn,tools,adapter);
     this.#record(j,'target_verified',step.id);
     if(j.cancelRequested){j.status='cancelled';this.#record(j,'cancelled');await this.#save();return;}
    }
    const valid=token&&token.expires>Date.now()&&token.serverId===step.serverId&&token.toolName===step.toolName&&token.contract===step.contract&&token.args===JSON.stringify(step.args);
    if(!valid){step.status='awaiting_approval';j.status='awaiting_approval';this.#record(j,'approval_required',step.id);await this.#save();return;}
   }
   this.#record(j,'invoking_tool',step.id);
   // Persist *before* invocation; a process crash makes the outcome uncertain and blocks replay.
   await this.#save();
   if(j.cancelRequested){j.status='cancelled';this.#record(j,'cancelled');await this.#save();return;}
   let result;
   if(policy==='read'){
    result=await adapter.execute(step.serverId,step.toolName,args);
   }else{
    try{
     const effect=await this.effects.invoke({id:effectId,connection:conn,tool,tools,args,adapter},async()=>{
      if(previousEffect && step.intent)step.intentReceipt=await checkIntent(step,conn,tools,adapter);
      await adapter.reserveWrite();
     });
     step.result=effect.result;
     step.review={status:'observed',reason:'effect_receipt'};
    }finally{
     const receipt=this.effects.receipt(effectId);
     if(receipt){const {result:storedResult,...metadata}=receipt;step.effect=metadata;}
    }
   }
   step.finishedAt=now();
   if(step.result.isError){step.status='failed';j.status='failed';j.error=`Tool ${step.toolName} returned an error`;this.#record(j,'step_failed',step.id);await this.#save();return;}
   if(step.verify){
    step.observation=verifyObservation(step.verify,result,policy);
    step.review=step.observation?.matched?{status:'verified',reason:'exact_observation'}:{status:'rejected',reason:'observation_mismatch'};
    if(!step.observation?.matched){step.status='failed';j.status='failed';j.error=`Observation did not match at step ${step.id}`;this.#record(j,'observation_failed',step.id);await this.#save();return;}
   }
   if(exports.size)step.boundFields=extractFields(exports,tool,result);
   step.status='completed';j.cursor++;this.#record(j,'step_completed',step.id);await this.#save();
  }
  j.status=j.cancelRequested?'cancelled':'completed';this.#record(j,j.status);await this.#save();
 }
 async close(){this.#closed=true;await this.#ready;await this.#writes.catch(()=>{});if(this.ownsEffects)this.effects.close();}
}
