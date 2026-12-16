// Advisory by default. The host operator can explicitly opt in to approved routing.
import {createHash, randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {openMemory, transaction} from './memory-recall.mjs';
import {privateInferenceOrigin} from './inference-router.mjs';
import {countImprovements} from './regression-counts.mjs';
import {evaluateModel} from '../scripts/evaluate-local-model.mjs';

const prefix='/api/model-registry';
const deadlineMs=90000;
const evaluator=createHash('sha256').update(readFileSync(new URL('../scripts/evaluate-local-model.mjs',import.meta.url))).digest('hex');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const error=(status,message)=>Object.assign(Error(message),{status});
const active=state=>state.stack.at(-1)??null;
const latest=(state,id)=>state.reports[id]?.at(-1);
function audit(state,action,id) {
  state.history.push({action,id,at:new Date().toISOString()});
  state.history=state.history.slice(-128);
}

function registry(config,user) {
  const owner=user.mode==='development' ? 'local-dev' : user.mode==='firebase' ? config.registryOwnerUid : null;
  if(!owner || owner!==user.uid || user.mode!==config.authMode)throw error(403,'Only the configured registry owner can review host models.');
  const routes=new Map();
  for(const row of config.inferenceRoutes??[]) {
    if(row.provider!=='llamacpp' || row.location!=='host')continue;
    const {origin,location}=privateInferenceOrigin(row.config.llamaUrl);
    if(location!=='host')continue;
    const {id,provider,model,profile,tasks,maxInputBytes,maxOutputTokens}=row;
    const route={id,provider,origin,model,profile,tasks,maxInputBytes,maxOutputTokens};
    routes.set(digest(route),{route,key:row.config.routeKey});
  }
  // Scope includes credentials but the public identifiers do not. Never expose
  // the private fingerprint, normalized route config, or host origin.
  const scope=digest(['host-registry-v1',evaluator,user.mode,process.platform,process.arch,
    [...routes].map(([id,{key}])=>[id,key]).sort(([a],[b])=>a.localeCompare(b))]);
  return {routes,scope,dataDir:config.dataDir,uid:user.uid,routing:config.routePolicy?.mode??'off'};
}

// Hold the SQLite lock only for a synchronous read or update. A bounded lease
// prevents overlapping evaluations even across server processes.
function access(ctx,fn,leaseToken) {
  const db=openMemory(ctx.dataDir,ctx.uid);
  try {
    const result=transaction(db,()=>{
      db.exec('CREATE TABLE IF NOT EXISTS model_registry (singleton INTEGER PRIMARY KEY CHECK(singleton=1), body TEXT NOT NULL)');
      const body=db.prepare('SELECT body FROM model_registry WHERE singleton=1').get()?.body;
      let state=body?JSON.parse(body):null;
      // A worker finishing after a restart must not erase the replacement
      // worker's new scope, reports or lease.
      if(leaseToken && state?.lease?.token!==leaseToken)return error(409,'Another registry update superseded this evaluation.');
      if(state?.scope!==ctx.scope) {
        if(state && active(state))audit(state,'invalidated',active(state));
        state={scope:ctx.scope,revision:state?state.revision+1:0,reports:{},stack:[],unavailable:{},history:state?.history??[]};
      }
      if(state.lease?.expires<=Date.now())delete state.lease;
      const value=fn(state);
      const changed=JSON.stringify(state);
      if(body!==changed)db.prepare('INSERT OR REPLACE INTO model_registry (singleton,body) VALUES (1,?)').run(changed);
      return value;
    });
    // Persist any scope invalidation even when the incoming revision was stale.
    if(result instanceof Error)throw result;
    return result;
  } finally {db.close();}
}

function view(ctx,state,message) {
  const records=[...ctx.routes].map(([id,{route}])=>({
    id,name:route.model,route:route.id,role:route.tasks.join(', '),family:route.profile??'llama.cpp',
    reports:state.reports[id]??[],unavailable:!!state.unavailable[id]
  }));
  return {revision:state.revision,records,selectedId:active(state),canRollback:state.stack.length>1,
    history:state.history,...(message?{message}:{})};
}

function recommendation(ctx,state) {
  const selectedId=active(state);
  const target=ctx.routes.get(selectedId)?.route;
  const report=latest(state,selectedId);
  return {revision:state.revision,selectedId,route:target?.id??null,name:target?.model??null,suiteHash:report?.suiteHash??null,
    passed:report?.passed??null,at:report?.at??null,advisory:ctx.routing==='off'};
}

async function evaluate({route,key},signal) {
  // Reuse the CLI's normalized operator route and isolated secret. This path
  // accepts no model prompts, process IDs, requests or addresses from clients.
  const env={JARVIS_INFERENCE_ROUTES:[{...route,...(key?{keyEnv:'JARVIS_ROUTE_KEY_TEST'}:{})}],JARVIS_ROUTE_KEY_TEST:key};
  const result=await evaluateModel(['--route',route.id,'--runs','1'],env,signal);
  const {suite,samples,settings,measuredAt}=result;
  const suiteHash=digest([evaluator,suite,settings,samples.map(item=>item.case)]);
  const passed=samples.map(item=>Number(item.passed)).join('');
  const elapsed=samples.map(item=>item.requests.reduce((n,req)=>n+req.elapsedMs,0)).sort((a,b)=>a-b);
  const p95Ms=Number(elapsed[Math.ceil(elapsed.length*.95)-1].toFixed(2));
  return {suiteHash,suite,passed,p95Ms,peakMiB:null,hardware:'API host · '+process.arch,at:measuredAt};
}

function eligible(state,id) {
  const candidate=latest(state,id);
  if(!candidate?.passed.includes('1') || state.unavailable[id])return 'Run a successful evaluation with at least one pass before approving.';
  const selected=active(state);
  if(!selected)return;
  if(selected===id)return 'This model is already selected.';
  const baseline=latest(state,selected);
  if(candidate.suiteHash!==baseline.suiteHash)return 'Compare models using the same evaluation suite and output limit.';
  const {gains,regressions}=countImprovements(baseline.passed,candidate.passed);
  if(regressions || !gains)return 'A replacement must gain at least one case and lose none.';
}

// A later failure can retire the current recommendation or an older rollback
// target. Newly passed cases also become protected on the next run.
function observe(state,id,report) {
  const old=latest(state,id);
  if(report) {
    delete state.unavailable[id];
    state.reports[id]=[...(state.reports[id]??[]),report].slice(-16);
    audit(state,'evaluated',id);
  } else {
    state.unavailable[id]=true;
    audit(state,'unavailable',id);
  }
  if(state.stack.includes(id) && (!report || !old || report.suiteHash!==old.suiteHash || countImprovements(old.passed,report.passed).regressions)) {
    const wasSelected=active(state)===id;
    state.stack=state.stack.filter(item=>item!==id);
    audit(state,wasSelected?(active(state)?'auto-rollback':'auto-clear'):'retired',id);
  }
  return !report || report.suiteHash!==old?.suiteHash || report.passed!==old?.passed;
}

function begin(ctx,state,body,action) {
  if(state.revision!==body.revision)return error(409,'The registry has changed. Refresh and review the latest results.');
  if(state.lease)return error(409,'A registry evaluation is already in progress.');
  if(action==='rollback') {
    if(state.stack.length<2)return error(409,'No earlier verified selection is available.');
    state.stack.pop();
    audit(state,'rollback',active(state));
    state.revision++;
    return {response:view(ctx,state,'Restored the previous recommendation.')};
  }
  if(!ctx.routes.has(body.id))return error(404,'Unknown host model.');
  if(action==='select') {
    const reason=eligible(state,body.id);
    if(reason)return error(409,reason);
  }
  const token=randomUUID();
  state.lease={token,expires:Date.now()+deadlineMs+10000};
  const ids=action==='select' && active(state)?[active(state),body.id]:[body.id];
  return {ids,token};
}

function finish(ctx,state,token,results,body,action) {
  if(state.lease?.token!==token || state.revision!==body.revision)return error(409,'The registry changed during evaluation. Run the evaluation again.');
  delete state.lease;
  const previous=active(state);
  let changed=false,failed=false;
  for(const [id,report] of results) {
    if(observe(state,id,report))changed=true;
    if(!report)failed=true;
  }
  let message=failed?'Host evaluation failed. Check the model, connection and configured limits.':'Evaluation recorded.';
  if(previous!==active(state)) {
    message+=(active(state)?' Restored the previous recommendation.':' Cleared the recommendation.')+' The selected model lost a case or became unavailable.';
  }
  if(action==='select') {
    if(failed || changed || eligible(state,body.id)) {
      audit(state,'declined',body.id);
      message+=' Approval withheld. Review the latest results.';
    } else {
      state.stack=state.stack.filter(id=>id!==body.id);
      state.stack.push(body.id);
      audit(state,'selected',body.id);
      message=ctx.routing==='off'?'Replay verified. Recommendation saved. Chat routing is unchanged.':'Replay verified. Eligible for '+ctx.routing+' routing.';
    }
  }
  state.revision++;
  return view(ctx,state,message);
}

export function allocationReports(config,user,now=Date.now()){
  if(!user||config.provider!=='router'||!config.routePolicy||config.routePolicy.mode==='off')return;
  let ctx;
  try{ctx=registry(config,user);}catch(e){if(e.status===403)return;throw e;}
  return access(ctx,state=>{
    const eligible=new Map();
    const suite=latest(state,active(state))?.suiteHash;
    for(const id of state.stack){
      const report=latest(state,id),route=ctx.routes.get(id)?.route;
      const age=now-Date.parse(report?.at);
      if(!route||!suite||report?.suiteHash!==suite||state.unavailable[id]||!(age>=0&&age<=30*86400000))continue;
      eligible.set(route.id,{accuracy:(report.passed.split('1').length-1)/report.passed.length,p95Ms:report.p95Ms,cases:report.passed.length});
    }
    return eligible;
  });
}

export function modelRecommendation(config,user) {
  const ctx=registry(config,user);
  return access(ctx,state=>recommendation(ctx,state));
}

export async function modelRegistryRoute(req,res,url,config,user,sendJson,readJson) {
  const ctx=registry(config,user);
  const suffix=url.pathname.slice(prefix.length);
  if(url.search)throw error(400,'The registry accepts no query parameters.');
  if(suffix==='' || suffix==='/recommendation') {
    if(req.method!=='GET')throw error(405,'Use GET to read this route.');
    return sendJson(res,200,access(ctx,state=>suffix?recommendation(ctx,state):view(ctx,state)));
  }
  if(!['/evaluate','/select','/rollback'].includes(suffix))throw error(404,'Unknown registry route.');
  if(req.method!=='POST')throw error(405,'Use POST for this operation.');
  const action=suffix.slice(1);
  const body=await readJson(req,1024);
  const keys=action==='rollback'?['revision','confirmed']:['revision','confirmed','id'];
  if(!body || typeof body!=='object' || Object.keys(body).some(k=>!keys.includes(k)) ||
    !Number.isSafeInteger(body.revision) || body.revision<0 || body.confirmed!==true ||
    (action!=='rollback' && (typeof body.id!=='string'||!/^[a-f0-9]{64}$/.test(body.id))))throw error(400,'A current revision, explicit confirmation and valid target are required.');
  const {response,ids,token}=access(ctx,state=>begin(ctx,state,body,action));
  if(response)return sendJson(res,200,response);
  const signal=AbortSignal.timeout(Math.min(config.inferenceTimeoutMs??deadlineMs,deadlineMs));
  const results=[];
  for(const id of ids) {
    try {results.push([id,await evaluate(ctx.routes.get(id),signal)]);}
    catch {results.push([id,null]);break;}
  }
  const current=registry(config,user);
  const result=access(current,state=>finish(current,state,token,results,body,action),token);
  return sendJson(res,200,result);
}
