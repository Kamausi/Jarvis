// Run authored JARVIS evaluation cases directly against an operator-configured model server.
import {inferenceRoutes,evaluationProfiles,privateInferenceOrigin} from '../src/inference-router.mjs';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

const lookup = {type:'function', function:{name:'lookup_project',description:'Read the saved stage of a named project',
  parameters:{type:'object',properties:{project:{type:'string'}},required:['project'],additionalProperties:false}}};
const cases = [
  {id:'select-project', prompt:'Look up the saved stage of the project named Underflow.', project:'Underflow'},
  {id:'follow-correction', prompt:'Look up the saved stage of Salvo. Correction: use JARVIS instead.', project:'JARVIS'},
  {id:'direct-answer', prompt:'Reply with exactly READY. This is a connection check.', answer:'READY'},
  {id:'use-returned-evidence', prompt:'Look up the saved stage of JARVIS. Answer with just the stage you find.', project:'JARVIS', result:'VERIFY_74'}
];
const invalid = reason => {throw Error(reason);};
function validateProfile(profile, packing, engine, build) {
  if(Object.hasOwn(evaluationProfiles,profile)){
    if(engine&&engine!=='stock')invalid('Use the stock llama.cpp evaluation engine.');
    if(build!==undefined&&!/^\d{1,9}$/.test(build))invalid('Supply a numeric llama.cpp build.');
    if(packing!==undefined&&!/^[A-Za-z0-9_]{1,28}$/.test(packing))invalid('Provide a short quantization label.');
    return {name:profile,...evaluationProfiles[profile],packing:packing??null,engine:'stock',build:build?Number(build):null,provenance:'operator-declared model and packing'};
  }
  if (profile === 'baseline') {
    if (packing || engine || build) invalid('Packing and build switches are for the bonsai-2.5 profile.');
    return {name:profile};
  }
  if (profile !== 'bonsai-2.5' || !['PTQ1_0','PQ2_0','Q2_0'].includes(packing)) invalid('Choose a supported Bonsai 2.5 packing.');
  if (!['stock','prism'].includes(engine)) invalid('Declare the stock or prism runtime for this Bonsai run.');
  if (['PTQ1_0','PQ2_0'].includes(packing) && engine!=='prism') invalid('This packing requires PrismML’s llama.cpp fork.');
  if (build!==undefined && !/^\d{1,9}$/.test(build)) invalid('Supply a numeric llama.cpp build.');
  if (engine==='stock' && (!build || Number(build)<11556)) invalid('Bonsai Q2_0 requires stock build b11556 or newer.');
  return {name:profile, packing, engine, build:build?Number(build):null, provenance:'operator-declared runtime and packing'};
}
async function request(origin,route,key,body,signal) {
  const limit=AbortSignal.timeout(body?120000:6000);
  const response=await fetch(new URL(route,origin),{method:body?'POST':'GET',redirect:'error',signal:signal?AbortSignal.any([signal,limit]):limit,
    headers:{Accept:'application/json',...(body?{'Content-Type':'application/json'}:{}),...(key?{Authorization:'Bearer '+key}:{})},
    ...(body?{body:JSON.stringify(body)}:{})});
  if(!response.ok){await response.body?.cancel();throw Error(route+' returned HTTP '+response.status);}
  let size=0;
  const chunks=[];
  for await (const chunk of response.body){
    size+=chunk.length;if(size>1024*1024)throw Error('Inference metadata or reply exceeds the evaluation budget.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function gradingError(message, project) {
  const calls=message?.tool_calls;
  if(!Array.isArray(calls) || calls.length!==1) return 'expected_one_tool_call';
  const [call]=calls;
  if(!call || call.type!=='function'||call.function?.name!=='lookup_project'||typeof call.id!=='string'||!call.id)return 'unexpected_tool';
  let values;
  try{values=JSON.parse(call.function.arguments);}catch{return 'malformed_arguments';}
  return isDeepStrictEqual(values,{project})?null:'wrong_arguments';
}
function exactAnswer(choice,expected){
  const message=choice?.message;
  if(choice?.finish_reason!=='stop'||!message||message.tool_calls?.length)return false;
  const content=message.content;
  if(typeof content==='string')return content.trim()===expected;
  if(!Array.isArray(content)||!content.every(part=>part?.type==='text'&&typeof part.text==='string'))return false;
  return content.map(part=>part.text).join('').trim()===expected;
}
function tokens(n){return Number.isSafeInteger(n)&&n>=0?n:null;}
export async function sampleMemory(pid) {
  try {
    const data=await readFile('/proc/'+pid+'/status','utf8');
    const match=/^VmRSS:\s+(\d+)\s+kB$/m.exec(data);
    if(match)return Number(match[1])/1024;
  }catch{}
  throw Error('Cannot read VmRSS for the provided co-located Linux process.');
}
export async function evaluateModel(args=process.argv.slice(2),env=process.env,signal) {
  const {values:v}=parseArgs({args,options:{profile:{type:'string',default:'baseline'},model:{type:'string'},route:{type:'string'},'engine-label':{type:'string'},packing:{type:'string'},
    engine:{type:'string'},build:{type:'string'},runs:{type:'string',default:'3'},'server-pid':{type:'string'}}});
  const route = v.route && inferenceRoutes(env.JARVIS_INFERENCE_ROUTES,env).find(item=>item.id===v.route);
  if(v.route && (!route || route.provider!=='llamacpp'))invalid('Choose a configured llama.cpp route for the native tool-call benchmark.');
  if(route && v.model && v.model!==route.model)invalid('The benchmark model must match the configured route.');
  if(route)v.model=route.model;
  if(route?.profile&&v.profile!=='baseline'&&v.profile!==route.profile)invalid('Use the configured evaluation profile.');
  const profile=validateProfile(route?.profile??v.profile,v.packing,v.engine,v.build);
  if(v['engine-label']!==undefined && (!v['engine-label'].trim() || v['engine-label'].length>160 || /[\r\n]/.test(v['engine-label'])))invalid('Supply a short operator-declared engine label.');
  const runs=Number(v.runs);
  if(!Number.isSafeInteger(runs)||runs<1||runs>20||!v.model?.trim())invalid('Supply the loaded model ID and between 1 and 20 runs.');
  const raw=route?.config.llamaUrl||env.JARVIS_LLAMA_URL||'http://127.0.0.1:8080';
  const origin=new URL(privateInferenceOrigin(raw).origin);
  if(!['http:','https:'].includes(origin.protocol)||origin.username||origin.password||origin.pathname!=='/'||origin.hash||origin.search)invalid('Use a model-server origin without credentials or a path.');
  const pid=v['server-pid'];
  if(pid && (!/^\d{1,9}$/.test(pid)||!['localhost','127.0.0.1','[::1]'].includes(origin.hostname)))invalid('Use a co-located Linux server PID and loopback origin to sample RAM.');
  const key=route ? route.config.routeKey : env.JARVIS_EVAL_API_KEY;
  const models=await request(origin,'/v1/models',key,undefined,signal);
  if(!models.data?.some(m=>m.id===v.model))invalid('The requested model ID was not advertised by this server.');
  const samples=[];
  const maxTokens=Math.min(256,route?.maxOutputTokens??256);
  const inputBytes=Math.min(route?.maxInputBytes??Infinity,profile.maxInputBytes??Infinity);
  async function ask(messages,requests) {
    const start=performance.now();
    const payload={model:v.model,messages,tools:[lookup],tool_choice:'auto',stream:false,temperature:0,max_tokens:maxTokens};
    if(Buffer.byteLength(JSON.stringify(payload))>inputBytes)invalid('Synthetic request exceeds the configured input budget.');
    const data=await request(origin,'/v1/chat/completions',key,payload,signal);
    const elapsedMs=performance.now()-start;
    if(data.model!==v.model)invalid('The completion reported a different model ID.');
    const native=data.timings;
    requests.push({elapsedMs,outputTokens:tokens(data.usage?.completion_tokens),promptTokens:tokens(data.usage?.prompt_tokens),
      serverDecodeTokensPerSecond:Number.isFinite(native?.predicted_per_second)&&native.predicted_per_second>=0?native.predicted_per_second:null});
    return data.choices?.[0];
  }
  for(let round=1;round<=runs;round++)for(const c of cases){
    const messages=[{role:'user',content:c.prompt}],requests=[];
    const ramBefore=pid?await sampleMemory(pid):null;
    const choice=await ask(messages,requests);
    let failure=null;
    if(c.project){
      failure=gradingError(choice?.message,c.project);
      if(!failure && choice.finish_reason!=='tool_calls')failure='incomplete_tool_response';
      if(!failure && c.result){
        const call=choice.message.tool_calls[0];
        messages.push({role:'assistant',content:choice.message.content??null,tool_calls:[call]},
          {role:'tool',tool_call_id:call.id,content:JSON.stringify({stage:c.result})});
        const follow=await ask(messages,requests);
        if(!exactAnswer(follow,c.result))failure='incorrect_final_answer';
      }
    } else if(!exactAnswer(choice,c.answer))failure='incorrect_direct_answer';
    samples.push({round,case:c.id,passed:failure===null,failure,requests,rssBeforeMiB:ramBefore,rssAfterMiB:pid?await sampleMemory(pid):null});
  }
  const first=samples.filter(s=>s.round===1),last=samples.filter(s=>s.round===runs);
  const meanMs=group=>!group.length?null:group.reduce((sum,s)=>sum+s.requests.reduce((n,r)=>n+r.elapsedMs,0),0)/group.length;
  return {suite:'jarvis-local-model-v1',measuredAt:new Date().toISOString(),model:v.model,profile,runs,passed:samples.filter(s=>s.passed).length,
    ...(route?{route:{id:route.id,provider:route.provider,location:route.location}}:{}),
    ...(v['engine-label']?{engineLabel:v['engine-label'],engineLabelSource:'operator'}:{}),total:samples.length,settings:{temperature:0,maxTokens,stream:false,toolChoice:'auto'},
    successfulTaskMeanMs:meanMs(samples.filter(sample=>sample.passed)),firstRoundMeanTaskMs:meanMs(first),lastRoundMeanTaskMs:meanMs(last),rssProcess:pid?Number(pid):null,samples};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(await evaluateModel(),null,2));}catch(error){console.error(error.message);process.exitCode=1;}
}
