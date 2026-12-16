// A hardware comparison is an operator-invoked CLI. It is never called by model output.
import {measureStorage,storageLaunch,watchStorageLog} from './moe-storage.mjs';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdtemp,readFile,realpath,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {getInferenceStatus,streamAssistantReply} from '../src/inference.js';
import {inferenceRoutes} from '../src/inference-router.mjs';
import {JsonWorkspaceStore} from '../src/store.js';
import {readCounter} from './benchmark-millie.mjs';
import {evaluateModel,sampleMemory} from './evaluate-local-model.mjs';

const fail = message=>{throw Error(message);};
const readyPrompt='Reply with exactly JARVIS_READY.';
const rememberPrompt='The session checkpoint code is EMBER-74. Reply only with ACK.';
const recallPrompt='Return only the checkpoint code I gave in the earlier turn.';
const safeLabel=value=>typeof value==='string' && value.length>0 && value.length<=160 && !/[\r\n\t]/.test(value);
const median=values=>{
  const seq=[...values].sort((a,b)=>a-b);
  const half=Math.floor(seq.length/2);
  return seq.length%2 ? seq[half] : (seq[half-1]+seq[half])/2;
};
async function reservePort() {
  const helper=createServer();
  await new Promise((resolve,reject)=>{helper.once('error',reject);helper.listen(0,'127.0.0.1',resolve);});
  const port=helper.address().port;
  await new Promise((resolve,reject)=>helper.close(error=>error?reject(error):resolve()));
  return port;
}
async function fileIdentity(value,hash) {
  if(typeof value!=='string'||!path.isAbsolute(value))fail('Supply absolute paths to the operator-installed binary and weights.');
  const name=await realpath(value), info=await stat(name);
  if(!info.isFile())fail('Select regular model and executable files.');
  const identity={file:path.basename(name),bytes:info.size,modifiedAt:info.mtime.toISOString()};
  if(hash){
    const digest=createHash('sha256');
    for await(const chunk of createReadStream(name))digest.update(chunk);
    identity.sha256=digest.digest('hex');
  }
  return {name,identity};
}
export async function launch(profile) {
  const binary=await fileIdentity(profile.launch.binary,true),weights=await fileIdentity(profile.launch.weights,false);
  if(!safeLabel(profile.model))fail('Set a model alias for the launched runtime.');
  const options=profile.launch.options||{};
  if(!options || typeof options!=='object' || Array.isArray(options))fail('Invalid launch options.');
  const args=['--model',weights.name,'--alias',profile.model,'--host','127.0.0.1','--port',String(await reservePort())];
  const origin='http://127.0.0.1:'+args.at(-1);
  const flags={contextTokens:['--ctx-size',1,1048576],threads:['--threads',1,512],gpuLayers:['--gpu-layers',0,1024],parallel:['--parallel',1,32],checkpoints:['--ctx-checkpoints',0,256],checkpointStep:['--checkpoint-min-step',0,1048576]};
  for(const [setting,n] of Object.entries(options)){
    const f=flags[setting];if(!Object.hasOwn(flags,setting)||!Number.isInteger(n)||n<f[1]||n>f[2])fail('Invalid managed runtime setting.');
    args.push(f[0],String(n));
  }
  if(profile.launch.metrics===true)args.push('--metrics');
  const storage=profile.launch.storage===undefined?null:storageLaunch(profile.launch.storage);
  const childEnv={...process.env};
  // The local benchmark process should not inherit unrelated API, Git or workflow secrets.
  for(const name of Object.keys(childEnv))if(/^(JARVIS_|GIT_|FIREBASE_|OPENAI_|ANTHROPIC_|AWS_|HF_TOKEN|GOOGLE_APPLICATION_CREDENTIALS)/.test(name))delete childEnv[name];
  if(storage){
    args.push(...storage.args);delete childEnv.LLAMA_MOE_CACHE_DIRECT_IO;delete childEnv.LLAMA_ARG_CPU_MOE;
    if(storage.switchValue!==null)childEnv.LLAMA_MOE_CACHE_DIRECT_IO=storage.switchValue;
  }
  const start=performance.now();
  const child=spawn(binary.name,args,{env:childEnv,stdio:storage?['ignore','ignore','pipe']:'ignore'});
  const storageLog=storage?watchStorageLog(child.stderr):null;
  let exited=false,spawnError;
  const done=new Promise(resolve=>{
    child.once('error',e=>{spawnError=e;});
    child.once('close',()=>{exited=true;resolve();});
  });
  const interrupt=()=>child.kill('SIGTERM');
  process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);
  return {origin,pid:child.pid,start,storageLog,storage:storage?.requested,identity:{binary:binary.identity,weights:weights.identity,options},available:()=>!exited && !spawnError,
    close:async()=>{
      process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);
      if(!exited)child.kill('SIGTERM');
      const timer=setTimeout(()=>{if(!exited)child.kill('SIGKILL');},2000);
      try{await done;}finally{clearTimeout(timer);}
    }};
}
async function sensorSample(sensors={},pid) {
  const sample={at:new Date().toISOString()};
  if(pid)sample.rssMiB=await sampleMemory(pid);
  if(sensors.temperatureMilliC)sample.temperatureC=await readCounter(sensors.temperatureMilliC,'m°C')/1000;
  if(sensors.powerMicrowatts)sample.powerW=await readCounter(sensors.powerMicrowatts,'μW')/1e6;
  if(sensors.batteryMicroWh)sample.batteryWh=await readCounter(sensors.batteryMicroWh,'uWh')/1e6;
  return sample;
}
async function streamTurn(config,message,history=[]) {
  let first=null;
  const start=performance.now();
  const result=await streamAssistantReply(config,{message,messages:history,generate:true,temperature:0,maxTokens:64},
    {onDelta:async text=>{if(text && first===null)first=performance.now();}});
  return {reply:result.reply,firstTextMs:first===null?null:first-start,elapsedMs:performance.now()-start,firstAt:first,
    promptTokens:result.usage.promptTokens??null,cachedPromptTokens:result.usage.cachedPromptTokens??null,outputTokens:result.usage.tokenCount??null};
}
async function crossTurn(config) {
  const name=await mkdtemp(path.join(tmpdir(),'jarvis-compare-history-'));
  try{
    const store=new JsonWorkspaceStore(name),first=await streamTurn(config,rememberPrompt);
    await store.appendHistory('synthetic',{id:'turn-user',role:'user',text:rememberPrompt});
    // Only a bounded response can become test history.
    if(first.reply.length>4000)return {passed:false,reason:'first_turn_oversized'};
    await store.appendHistory('synthetic',{id:'turn-assistant',role:'assistant',text:first.reply});
    const restored=await new JsonWorkspaceStore(name).listHistory('synthetic');
    const history=restored.messages.map(entry=>({role:entry.role,content:entry.text}));
    const second=await streamTurn(config,recallPrompt,history);
    return {passed:first.reply.trim()==='ACK' && second.reply.trim()==='EMBER-74',reloadedMessages:history.length,
      firstTurnMs:first.elapsedMs,recalledTurnMs:second.elapsedMs,reportedCachedTokens:second.cachedPromptTokens};
  }finally{await rm(name,{recursive:true,force:true});}
}
function validateManifest(profiles,routes,allowLaunch) {
  if(!Array.isArray(profiles)||profiles.length<2||profiles.length>8)fail('Compare two to eight configurations, baseline first.');
  const ids=new Set();
  for(const p of profiles){
    if(!p||!safeLabel(p.id)||ids.has(p.id)||!safeLabel(p.experiment))fail('Provide unique profile IDs and an experiment label.');
    ids.add(p.id);
    if(Boolean(p.launch)===Boolean(p.route))fail('Use exactly one configured route or local launch per profile.');
    if(p.launch&&!allowLaunch)fail('To start a locally installed server from this manifest, pass --launch-local.');
    if(p.launch?.storage!==undefined)storageLaunch(p.launch.storage);
    if(p.launch && (!p.launch.binary||!p.launch.weights||!safeLabel(p.model)))fail('Specify binary, weights and model for launch.');
    const route=routes.find(r=>r.id===p.route);
    if(p.route && (!route||route.provider!=='llamacpp'))fail('Comparison routes must use a configured llama.cpp/OpenAI-compatible service.');
    if(p.sensors){
      if(!p.sensors||typeof p.sensors!=='object'||Array.isArray(p.sensors)||Object.entries(p.sensors).some(([k,v])=>!['temperatureMilliC','powerMicrowatts','batteryMicroWh'].includes(k)||typeof v!=='string'||!path.isAbsolute(v)))fail('Use explicit local temperature, power or battery counter paths.');
    }
    if(p.serverPid!==undefined && (!Number.isSafeInteger(p.serverPid)||p.serverPid<1||p.launch))fail('Supply a positive serverPid only for existing host services.');
    if((p.sensors||p.serverPid)&&route?.location==='lan')fail('Host sensor and process readings require a co-located inference endpoint.');
  }
}
async function measureProfile(p,routes,env,runs,waitMs,storageOnly){
  const managed=p.launch?await launch(p):null;
  try{
    const route=managed?inferenceRoutes([{id:'bench',provider:'llamacpp',model:p.model,origin:managed.origin}],{})[0]:routes.find(r=>r.id===p.route);
    const config=route.config;
    const waitStart=performance.now();
    for(;;){
      if(managed&&!managed.available())fail('The launched inference process exited before it was ready.');
      if((await getInferenceStatus(config)).available)break;
      if(performance.now()-waitStart>=waitMs)fail('Timed out waiting for the specified model.');
      await pause(125);
    }
    const readyAt=performance.now();
    const pid=managed && process.platform==='linux' ? managed.pid : p.serverPid;
    const before=await sensorSample(p.sensors,pid);
    const storageSamples=[];
    if(managed?.storage){
      for(let i=0;i<=runs;i++)storageSamples.push(await measureStorage(managed.origin,pid,i?'warm-repeat':'first-after-launch'));
    }
    const observed=managed?.storageLog;
    const storage=storageSamples.length?{requested:managed.storage,observed,samples:storageSamples,osPageCache:'uncontrolled',
      modeConfirmed:!observed.conflictingModes&&observed.expertDirectIO!==null&&
        (managed.storage.expertDirectIO==='auto'||managed.storage.expertDirectIO===observed.expertDirectIO)&&
        (observed.expertDirectIO==='off'||observed.sawDirectFile)}:null;
    if(storageOnly)return {id:p.id,experiment:p.experiment,observedModel:config.model,process:managed.identity,
      launchToReadyMs:readyAt-managed.start,storage,device:{before,after:await sensorSample(p.sensors,pid)}};
    const timing=[];
    for(let i=0;i<=runs;i++) {
      const turn=await streamTurn(config,readyPrompt);
      timing.push({phase:i?'warm-repeat':storageSamples.length?'after-storage-probe':managed?'first-after-launch':'first-observed',firstTextMs:turn.firstTextMs,requestMs:turn.elapsedMs,
        fromLaunchMs:managed && !i && turn.firstAt!==null?turn.firstAt-managed.start:null,exact:turn.reply.trim()==='JARVIS_READY',
        sampledAfter:await sensorSample(p.sensors,pid),promptTokens:turn.promptTokens,cachedPromptTokens:turn.cachedPromptTokens,outputTokens:turn.outputTokens});
    }
    const actions=await evaluateModel(['--model',config.model,'--runs',String(runs),'--engine-label',p.experiment],
      {JARVIS_LLAMA_URL:config.llamaUrl,JARVIS_EVAL_API_KEY:config.routeKey});
    const state=await crossTurn(config);
    const after=await sensorSample(p.sensors,pid);
    const warm=timing.slice(1);
    return {id:p.id,experiment:p.experiment,labelSource:'operator',observedModel:config.model,route:p.route||null,host:route.location,
      process:managed?managed.identity:null,launchToReadyMs:managed?readyAt-managed.start:null,firstAfterLaunchMs:storageSamples.length?null:managed?timing[0].fromLaunchMs:null,
      observedFirstTextMs:timing[0].firstTextMs,warmMedianFirstTextMs:median(warm.map(s=>s.firstTextMs)),timing,
      ...(storage?{storage}:{}),
      exactActions:{passed:actions.passed,total:actions.total,cases:actions.samples},crossTurn:state,
      device:{before,after,netBatteryDecreaseWh:before.batteryWh===undefined?null:before.batteryWh-after.batteryWh}};
  }finally{if(managed)await managed.close();}
}
export async function compareInference(args=process.argv.slice(2),env=process.env){
  const {values}=parseArgs({args,options:{manifest:{type:'string'},runs:{type:'string',default:'3'},'ready-seconds':{type:'string',default:'180'},'launch-local':{type:'boolean'},'storage-only':{type:'boolean'}}});
  const runs=Number(values.runs),readySeconds=Number(values['ready-seconds']);
  if(!values.manifest||!Number.isInteger(runs)||runs<1||runs>20||!Number.isInteger(readySeconds)||readySeconds<1||readySeconds>1800)fail('Supply a manifest, 1–20 warm repeats and a bounded ready timeout.');
  const info=await stat(values.manifest);if(!info.isFile()||info.size>65536)fail('Select a local manifest of at most 64 KiB.');
  const profiles=JSON.parse(await readFile(values.manifest,'utf8'));
  const routes=env.JARVIS_INFERENCE_ROUTES?inferenceRoutes(env.JARVIS_INFERENCE_ROUTES,env):[];
  validateManifest(profiles,routes,values['launch-local']);
  const storageOnly=Boolean(values['storage-only']);
  if(storageOnly&&profiles.some(p=>!p.launch?.storage))fail('Storage-only runs require local launch storage settings on every profile.');
  const results=[];
  for(const profile of profiles) results.push(await measureProfile(profile,routes,env,runs,readySeconds*1000,storageOnly));
  if(storageOnly)return {suite:'jarvis-native-storage-v1',measuredAt:new Date().toISOString(),runs,results};
  const base=results[0];
  return {suite:'jarvis-friday-runtime-comparison-v1',measuredAt:new Date().toISOString(),runs,baseline:base.id,
    settings:{textTemperature:0,textMaxTokens:64,actionsTemperature:0,actionsMaxTokens:256,readyPrompt,rememberPrompt,recallPrompt},
    results,comparisons:results.slice(1).map(r=>({id:r.id,warmFirstTextDeltaMs:r.warmMedianFirstTextMs-base.warmMedianFirstTextMs,
      exactActionPassDelta:r.exactActions.passed-base.exactActions.passed,crossTurnPassed:r.crossTurn.passed}))};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(await compareInference(),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
}
