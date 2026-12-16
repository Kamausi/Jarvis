// One explicitly configured host, one owner, one bounded read-only embedding job.
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {opendir,open,lstat,realpath,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {workerEnvironment} from './worker-environment.mjs';

const script=fileURLToPath(new URL('../runtime/theta/engine.py',import.meta.url));
const jobs=new WeakMap();
const cap=256*1024*1024, lifetime=15*60*1000;
const hex=/^[0-9a-f]{64}$/;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const problem=(status,code,message)=>Object.assign(Error(message),{status,code});
const changed=()=>problem(409,'theta_changed','Checkpoint changed. Refresh the approved folder and choose again.');
const messages={
  theta_lape:'No exact layer match. Use the CLI with a matching local LAPE folder.',
  theta_unavailable:'Install the optional Theta runtime in the configured Python environment.',
  theta_model:'Check the local Theta model directory and its preprocessing files.',
  theta_device:'The selected device is unavailable. Check the host configuration.',
  theta_resource:'Insufficient host resources. Try a smaller checkpoint.',
  theta_input:'Unsupported checkpoint. Use a valid single SafeTensors file with floating weights.',
  theta_invalid:'Theta could not produce a valid embedding for this file.',
  theta_budget:'This network exceeds the host token or memory budget.',
  theta_timeout:'The ten-minute embedding deadline elapsed.',
  theta_output:'The encoder returned an invalid result.',
  theta_changed:changed().message,
  theta_cancelled:'Embedding cancelled.'
};
export function thetaConfig(env) {
  const inputs=env.JARVIS_THETA_INPUTS,model=env.JARVIS_THETA_MODEL;
  if(!inputs&&!model)return null;
  const device=env.JARVIS_THETA_DEVICE||'cpu';
  const python=env.JARVIS_THETA_PYTHON;
  if(![inputs,model,python].every(p=>typeof p==='string'&&path.isAbsolute(p))||
      !['cpu','cuda'].includes(device)||path.resolve(inputs)===path.resolve(model))return null;
  return {inputs,model,python,device,owner:env.JARVIS_THETA_OWNER_UID||''};
}

function descriptor(name,s) {
  if(!s.isFile()||s.nlink!==1n||s.size<12n||s.size>BigInt(cap))return null;
  const key=hash(JSON.stringify([name,...[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].map(String)]));
  return {key,name,bytes:Number(s.size)};
}

async function catalog(c) {
  const dir=await realpath(c.inputs);
  if(dir===path.parse(dir).root||dir===await realpath(c.model))throw changed();
  const files=[];
  let seen=0;
  for await(const entry of await opendir(dir)){
    if(++seen>1024)throw problem(413,'theta_folder','Choose a dedicated folder containing at most 1,024 entries.');
    if(!entry.isFile()||!entry.name.endsWith('.safetensors')||entry.name.startsWith('.')||
        entry.name.length>180||/[\u0000-\u001f\u007f\\/\u202a-\u202e\u2066-\u2069]/u.test(entry.name))continue;
    const s=await lstat(path.join(dir,entry.name),{bigint:true});
    const item=descriptor(entry.name,s);
    if(item)files.push(item);
  }
  files.sort((a,b)=>a.name.localeCompare(b.name));
  return {dir,files};
}

// The worker gets a private snapshot. Never accept a filesystem path or executable in JSON.
async function snapshot(src,item,dst,signal){
  const input=await open(src,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const current=async()=>descriptor(item.name,await input.stat({bigint:true}))?.key===item.key;
    if(!await current())throw changed();
    const h=createHash('sha256');
    const output=await open(dst,'wx',0o600);
    try {
      const buf=Buffer.allocUnsafe(1024*1024);
      let size=0;
      while(size<item.bytes){
        signal.throwIfAborted();
        const {bytesRead}=await input.read(buf,0,Math.min(item.bytes-size,buf.length),null);
        if(!bytesRead)throw changed();
        const data=buf.subarray(0,bytesRead);
        h.update(data);await output.writeFile(data);size+=bytesRead;
      }
    } finally {await output.close();}
    if(!await current())throw changed();
    return h.digest('hex');
  } finally {await input.close();}
}
function encode(c,copy,signal){
  signal.throwIfAborted();
  const child=spawn(c.python,['-I','-B',script,'embed','--model',c.model,'--input',copy,'--device',c.device],{
    shell:false,windowsHide:true,cwd:path.dirname(copy),stdio:['ignore','pipe','pipe'],
    env:workerEnvironment({HOME:path.dirname(copy),HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',
      OMP_NUM_THREADS:'2',MKL_NUM_THREADS:'2',TOKENIZERS_PARALLELISM:'false'})
  });
  return new Promise((resolve,reject)=>{
    let out='',err='',bad=false;
    const kill=()=>child.kill('SIGKILL');
    signal.addEventListener('abort',kill,{once:true});
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',part=>{if(out.length+part.length>32768){bad=true;kill();}else out+=part;});
    child.stderr.on('data',part=>{err=(err+part).slice(-512);});
    child.on('error',()=>{err='theta_unavailable';});
    child.on('close',code=>{
      signal.removeEventListener('abort',kill);
      if(signal.aborted)return reject(signal.reason);
      const last=err.trim().split(/\s+/).pop();
      if(code||bad)return reject({code:!bad&&Object.hasOwn(messages,last)?last:'theta_output'});
      try {resolve(JSON.parse(out));}catch{reject({code:'theta_output'});}
    });
  });
}
function verify(r,id,item){
  if(r?.format!=='jarvis.theta.v1'||r.checkpointId!==id||!hex.test(r.encoderId)||typeof r.encoderId!=='string'||
    !Array.isArray(r.vector)||r.vector.length!==128||!r.vector.every(Number.isFinite)||Math.abs(Math.hypot(...r.vector)-1)>0.0001||
    !Number.isFinite(r.seconds)||r.seconds<0||![r.tokens,r.windows].every(n=>Number.isSafeInteger(n)&&n>=1))throw {code:'theta_output'};
  return {format:r.format,name:item.name,checkpointId:id,encoderId:r.encoderId,vector:r.vector,seconds:r.seconds,tokens:r.tokens,windows:r.windows};
}
async function work(job,c,dir,item){
  const timer=setTimeout(()=>job.controller.abort({code:'theta_timeout'}),600000);
  timer.unref();
  const signal=job.controller.signal;
  let folder;
  try{
    folder=await mkdtemp(path.join(tmpdir(),'jarvis-theta-'));
    const copy=path.join(folder,'input.safetensors');
    const id=await snapshot(path.join(dir,item.name),item,copy,signal);
    const output=await encode(c,copy,signal);
    signal.throwIfAborted();
    job.result=verify(output,id,item);
    job.status='completed';
  }catch(e){
    const code=signal.aborted?signal.reason.code:e.code;
    job.status=code==='theta_cancelled'?'cancelled':'failed';
    job.error=Object.hasOwn(messages,code)?code:'theta_input';
  }finally{
    clearTimeout(timer);
    if(folder)await rm(folder,{recursive:true,force:true}).catch(()=>{});
    job.expires=Date.now()+lifetime;
  }
}
function describe(j) {
  return {id:j.id,name:j.name,status:j.status,...(j.error?{error:j.error,message:messages[j.error]}:{}),...(j.result?{result:j.result}:{})};
}
export function closeTheta(config){jobs.get(config)?.controller.abort({code:'theta_cancelled'});jobs.delete(config);}
export async function thetaRoute(req,res,url,config,user,send,read){
  const c=config.theta;
  const action=url.pathname;
  const available=c&&(user.mode==='development'?user.uid==='local-dev':!!c.owner&&user.uid===c.owner);
  if(!available){
    if(req.method==='GET'&&action==='/api/theta')return send(res,200,{configured:false});
    throw problem(403,'theta_disabled','Only a configured host owner can run Theta.');
  }
  let j=jobs.get(config);
  if(j?.expires<Date.now()){jobs.delete(config);j=null;}
  if(req.method==='GET'&&action==='/api/theta/job'){
    if(!j||j.id!==url.searchParams.get('id'))throw problem(404,'theta_missing','No matching job. Refresh the host.');
    return send(res,200,describe(j));
  }
  if(req.method==='POST'&&action==='/api/theta/cancel'){
    const body=await read(req,512);
    if(!j||body?.id!==j.id||j.status!=='running')throw problem(409,'theta_idle','No matching running job.');
    j.controller.abort({code:'theta_cancelled'});
    return send(res,202,{status:'cancelling'});
  }
  const start=req.method==='POST'&&action==='/api/theta/embed';
  if(!start&&(req.method!=='GET'||action!=='/api/theta'))throw problem(404,'theta_route','Unsupported Theta operation.');
  let listing;
  try{listing=await catalog(c);}catch(e){
    if(e.status===413)throw e;
    throw problem(409,'theta_config','Check the configured inputs and model folders on the API host.');
  }
  if(!start)return send(res,200,{configured:true,device:c.device,files:listing.files,job:j?describe(j):null});
  const b=await read(req,1024);
  if(!b||b.confirmed!==true||typeof b.key!=='string'||!hex.test(b.key)||Object.keys(b).some(k=>!['key','confirmed'].includes(k)))
    throw problem(400,'theta_selection','Confirm a checkpoint from the current list.');
  const item=listing.files.find(f=>f.key===b.key);
  if(!item)throw changed();
  if(jobs.get(config)?.status==='running')throw problem(409,'theta_busy','The encoder is busy. Refresh to inspect the running job.');
  const job={id:randomUUID(),name:item.name,controller:new AbortController(),status:'running'};
  jobs.set(config,job);
  void work(job,c,listing.dir,item);
  return send(res,202,describe(job));
}
