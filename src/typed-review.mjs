// Runtime checks are local, bounded and side-effect free. Only the job owner can
// request another attempt. No result or tool text can grant that authority.
import {scalarFields,extractFields,checkArguments} from './workflow-dataflow.mjs';

const object=v=>v!==null && typeof v==='object' && !Array.isArray(v);
const ceilings=Object.freeze({calls:48,writes:12});
const globalCeilings=Object.freeze({calls:120,writes:24});

export function actionBudget(raw={},shared=false) {
  const max=shared?globalCeilings:ceilings;
  if(!object(raw)||Object.keys(raw).some(k=>!Object.hasOwn(max,k)))throw Error('Invalid workflow budget.');
  const budget={...max,...raw};
  for(const [key,n] of Object.entries(budget)){
    if(!Number.isSafeInteger(n)||n<0||n>max[key])throw Error('Invalid workflow budget for '+key+'.');
  }
  budget.writes=Math.min(budget.writes,budget.calls);
  return budget;
}

export function usage(job) {
  const entries=job.charges??[];
  return {limit:actionBudget(job.budget),calls:entries.length,writes:entries.filter(row=>row.write).length};
}

const decisions=new WeakMap();
export function reviewFailure(error,step) {
  return decisions.get(error)??(step.effect?.state==='uncertain'?
    {status:'escalated',reason:'uncertain_effect'}:{status:'rejected',reason:'check_failed'});
}
function stop(status,reason,message) {
  const error=Error(message);
  decisions.set(error,{status,reason});
  throw error;
}

// The orchestrator reserves synchronously and persists the reservation before I/O.
// Counting reservations, including unsuccessful attempts, prevents retry loops.
export function reserve(job,step,jobs,shared,write,now=Date.now()) {
  const totals=usage(job);
  if(totals.calls>=totals.limit.calls || (write&&totals.writes>=totals.limit.writes))
    stop('rejected','job_budget','Workflow action budget exhausted. Inspect prior effects before creating a new plan.');
  let calls=0,writes=0;
  for(const other of jobs)for(const row of other.charges??[]){
    if(row.at<=now-60_000)continue;
    calls++;if(row.write)writes++;
  }
  if(calls>=shared.calls || (write&&writes>=shared.writes))
    stop('rejected','shared_budget','Shared workflow action budget exhausted. Review the job after the one-minute window.');
  (job.charges??=[]).push({at:now,stepId:step.id,write});
}

const escalate=reason=>stop('escalated',reason,'Owner review required. The tool returned '+({
  incomplete:'an incomplete outcome',ambiguous:'an ambiguous outcome',shape:'a malformed result',
  missing:'no required structured evidence',contract:'a value outside its advertised contract'
})[reason]+'. Inspect the result and any effects before resuming.');

// Ordinary jobs can use complex MCP contracts. Check the same scalar subset
// as reviewed proposals while preserving tools that allow extra arguments.
export function checkStepInput(tool,args,operationKey) {
  const schema=tool.inputSchema;
  if(!schema)return;
  if(operationKey&&Object.hasOwn(args,operationKey))throw Error('The gateway owns the operation key.');
  const required=schema.required??[];
  if(!Array.isArray(required)||required.some(k=>k!==operationKey&&!Object.hasOwn(args,k)))
    throw Error('Workflow is missing a required tool argument.');
  let fields;
  try{fields=scalarFields(schema);}catch{return;}
  const known=Object.fromEntries(Object.entries(args).filter(([k])=>Object.hasOwn(fields,k)));
  checkArguments(schema.additionalProperties===false?args:known,
    {...schema,required:required.filter(k=>k!==operationKey)});
}

// Only classify protocol-level flags. A domain field such as structuredContent.ok
// can legitimately be false. Its meaning belongs to the plan's typed assertion.
export function reviewResult(tool,raw,write=false) {
  if(!object(raw) || (raw.isError!==undefined&&typeof raw.isError!=='boolean') ||
     (raw.content!==undefined&&!Array.isArray(raw.content)) ||
     (raw.structuredContent!==undefined&&!object(raw.structuredContent)))escalate('shape');
  if(raw.isError)return {status:'rejected',reason:'tool_error'};
  if(raw.truncated || raw.incomplete || raw.partial || raw.done===false || raw.incomplete_details!=null)
    escalate('incomplete');
  if(raw.error!=null || raw.ambiguous || raw.uncertain ||
     (raw.status!==undefined&&!['ok','success','completed'].includes(raw.status)))escalate('ambiguous');
  if(write&&(raw.structuredContent?.success===false||raw.structuredContent?.applied===false||
     raw.structuredContent?.ok===false||['pending','uncertain','failed','partial'].includes(raw.structuredContent?.status)))
    escalate('ambiguous');
  if(!raw.structuredContent&&!raw.content)escalate('missing');
  if(raw.content?.some(part=>!object(part)||typeof part.type!=='string'||
       (part.type==='text'&&typeof part.text!=='string')))escalate('shape');
  if(!tool.outputSchema)return {status:'observed',reason:'transport'};
  const output=raw.structuredContent;
  if(!output)escalate('missing');
  // Preserve compatibility with full JSON Schema tools. Only claim field
  // checking for the same bounded scalar subset used by workflow dataflow.
  const required=tool.outputSchema.required??[];
  if(!Array.isArray(required)||required.some(key=>typeof key!=='string'||!Object.hasOwn(output,key)))escalate('missing');
  let fields;
  try{fields=scalarFields(tool.outputSchema);}
  catch{return {status:'observed',reason:'structured_only'};}
  const known=Object.keys(fields).filter(key=>Object.hasOwn(output,key));
  try{extractFields(known,tool,raw);}
  catch{escalate('contract');}
  return {status:'observed',reason:known.length?'typed_fields':'structured_only'};
}
