// Operator-invoked paired local benchmark. The service receives only synthetic session histories.
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {launch} from './compare-inference.mjs';
import {sampleMemory} from './evaluate-local-model.mjs';
import {getInferenceStatus,streamAssistantReply} from '../src/inference.js';
import {evaluationProfiles,inferenceRoutes} from '../src/inference-router.mjs';

function integer(value,min,max,name){
  const number=Number(value);
  if(!Number.isSafeInteger(number)||number<min||number>max)throw Error(name+' must be '+min+'–'+max+'.');
  return number;
}
const hash=value=>createHash('sha256').update(value).digest('hex');

async function telemetry(origin){
  // The deployed llama.cpp version determines which gauges exist.
  const values={};
  try {
    const response=await fetch(origin+'/metrics',{redirect:'error',signal:AbortSignal.timeout(1250)});
    if(!response.ok){await response.body?.cancel();return null;}
    const chunks=[];let size=0;
    for await(const chunk of response.body){
      size+=chunk.length;
      if(size>256*1024)return null;
      chunks.push(chunk);
    }
    for(const line of Buffer.concat(chunks).toString().split('\n')){
      const match=line.match(/^llamacpp:(n_tokens_max|n_busy_slots_per_decode|requests_deferred|requests_processing|kv_cache_usage_ratio|kv_cache_tokens|prompt_tokens_total|n_decode_total)\s+(\S+)\s*$/);
      if(match&&Number.isFinite(Number(match[2])))values[match[1]]=Number(match[2]);
    }
  }catch{return null;}
  return Object.keys(values).length?values:null;
}

async function runArm(opts,mode,round){
  const {sessions,model,weights,binary,contextTokens,readySeconds}=opts;
  const runtime=await launch({model,launch:{binary,weights,metrics:true,options:{
    parallel:sessions,contextTokens:contextTokens*sessions,checkpoints:mode==='enabled'?8:0,checkpointStep:256
  }}});
  try {
    const config=inferenceRoutes([{id:'concurrency',model,origin:runtime.origin,provider:'llamacpp',profile:opts.profile,tasks:['any']}],{})[0].config;
    while(!(await getInferenceStatus(config)).available){
      if(!runtime.available())throw Error('llama-server exited. Check the GGUF, flags and installed build.');
      if(performance.now()-runtime.start>1000*readySeconds)throw Error('The model readiness deadline expired.');
      await pause(200);
    }
    const readyMs=performance.now()-runtime.start;
    const rss=async()=>process.platform==='linux'?sampleMemory(runtime.pid):null;
    const before=await rss(),samples=[];
    const start=performance.now();
    const histories=Array.from({length:sessions},(_,slot)=>({
      code:'ARCHIVE-'+(round*100+slot+21),messages:[]
    }));
    for(let phase=0;phase<3;phase++){
      // A shared prefix, distinct tails and then a correction exercise divergent histories in concurrent slots.
      const batch=await Promise.all(histories.map(async(history,slot)=>{
        const message=phase===0?'Project log. '+'A verified note records one sensor observation. '.repeat(50)+
          ' Session '+slot+'. Remember '+history.code+'. Reply only ACK.':phase===1?
          'Return just the archive code from the earlier turn.':'Review the original session note and return just its archive code again.';
        if(phase===2)history.messages=history.messages.slice(0,2);
        const result=await streamAssistantReply(config,{generate:true,messages:history.messages,message,maxTokens:32,temperature:0},
          {onDelta:()=>{},sessionCachePrompt:true});
        history.messages.push({role:'user',content:message},{role:'assistant',content:result.reply});
        const usage=result.usage;
        return {slot,phase:['prime','recall','branch'][phase],correct:result.reply.trim()===(phase===0?'ACK':history.code),
          outputSha256:hash(result.reply),firstTextMs:usage.firstTokenMs,elapsedMs:usage.elapsedMs,
          promptTokens:usage.promptTokens??null,cachedPromptTokens:usage.cachedPromptTokens??null,outputTokens:usage.tokenCount??null};
      }));
      samples.push(...batch);
    }
    const batchMs=performance.now()-start;
    return {round,mode,process:runtime.identity,readyMs,batchMs,rssBeforeMiB:before,rssAfterMiB:await rss(),
      providerMetrics:await telemetry(runtime.origin),exactReplies:samples.filter(s=>s.correct).length,samples};
  } finally {await runtime.close();}
}

export async function benchmarkConcurrency(args=process.argv.slice(2)){
  const {values}=parseArgs({args,options:Object.fromEntries(
    ['binary','weights','model','profile','sessions','rounds','ready-seconds','build'].map(name=>[name,{type:'string'}]))});
  if(!values.binary||!values.weights||!values.model||!Object.hasOwn(evaluationProfiles,values.profile))throw Error('Choose --binary, --weights, --model and --profile openfrognano-4b or qwen4-35b-a3b.');
  const sessions=integer(values.sessions??2,2,8,'sessions');
  const rounds=integer(values.rounds??2,1,6,'rounds');
  const readySeconds=integer(values['ready-seconds']??180,1,1800,'ready seconds');
  const options={...values,sessions,rounds,readySeconds,contextTokens:evaluationProfiles[values.profile].contextTokens};
  const runs=[];
  for(let i=0;i<rounds;i++){
    const order=i%2?['enabled','disabled']:['disabled','enabled'];
    for(const mode of order)runs.push(await runArm(options,mode,i+1));
  }
  const stableInputs=new Set(runs.map(r=>JSON.stringify([r.process.binary,r.process.weights]))).size===1;
  const equivalent=runs.every(r=>r.exactReplies===r.samples.length);
  const average=mode=>runs.filter(r=>r.mode===mode).reduce((sum,r)=>sum+r.batchMs,0)/rounds;
  const disabled=average('disabled'),enabled=average('enabled');
  return {suite:'llama-concurrent-forks-v1',platform:process.platform,arch:process.arch,
    model:values.model,profile:values.profile,operatorBuild:values.build??null,sessions,rounds,
    perSlotContextRequested:options.contextTokens,stableInputs,allAnswersCorrect:equivalent,
    averageBatchMs:{disabled,enabled},relativeElapsedChangePercent:stableInputs&&equivalent&&disabled>0?(enabled/disabled-1)*100:null,
    runs};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(await benchmarkConcurrency(),null,2));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
