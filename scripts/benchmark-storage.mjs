// Run the same installed llama.cpp binary and GGUF with expert direct reads disabled/enabled.
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {compareInference} from './compare-inference.mjs';

const integer=(value,min,max,name)=>{
  const n=Number(value);
  if(!Number.isSafeInteger(n)||n<min||n>max)throw Error(name+' must be between '+min+' and '+max+'.');
  return n;
};
const median=values=>{
  const a=values.filter(Number.isFinite).sort((x,y)=>x-y),i=Math.floor(a.length/2);
  return !a.length?null:a.length%2?a[i]:(a[i-1]+a[i])/2;
};
export async function benchmarkStorage(args=process.argv.slice(2)) {
  const {values:v}=parseArgs({args,options:Object.fromEntries(
    ['binary','weights','model','cache-mib','gpu-layers','rounds','runs','ready-seconds'].map(name=>[name,{type:'string'}]))});
  if(!v.binary||!v.weights||!v.model||!path.isAbsolute(v.binary)||!path.isAbsolute(v.weights))throw Error('Supply --binary and --weights as absolute local paths, and --model as an alias.');
  const cache=integer(v['cache-mib'],1,1048576,'cache MiB'),layers=integer(v['gpu-layers'],1,1024,'GPU layers');
  const rounds=integer(v.rounds??2,1,6,'rounds'),runs=integer(v.runs??2,1,20,'warm repeats');
  const ready=integer(v['ready-seconds']??180,1,1800,'ready seconds');
  const dir=await mkdtemp(path.join(tmpdir(),'jarvis-storage-'));
  const manifest=path.join(dir,'profiles.json'),all=[];
  try{
    for(let i=0;i<rounds;i++){
      const order=i%2?['on','off']:['off','on'];
      const profiles=order.map(mode=>({id:mode,experiment:'expert direct I/O '+mode,model:v.model,
        launch:{binary:v.binary,weights:v.weights,options:{gpuLayers:layers,parallel:1},storage:{loadMode:'mmap',cpuMoe:true,expertCacheMiB:cache,expertDirectIO:mode}}}));
      await writeFile(manifest,JSON.stringify(profiles),{mode:0o600});
      const report=await compareInference(['--manifest',manifest,'--runs',String(runs),'--ready-seconds',String(ready),'--launch-local','--storage-only'],{});
      all.push({round:i+1,results:report.results});
    }
  } finally {await rm(dir,{force:true,recursive:true});}
  const rows=all.flatMap(r=>r.results),samples=rows.flatMap(r=>r.storage.samples);
  const sameOutput=new Set(samples.map(s=>s.outputSha256)).size===1;
  const verified=rows.every(r=>r.storage.modeConfirmed);
  const sameRuntime=new Set(rows.map(r=>JSON.stringify(r.process))).size===1;
  const summarize=mode=>{
    const cases=rows.filter(r=>r.id===mode),first=cases.map(r=>r.storage.samples[0]),warm=cases.flatMap(r=>r.storage.samples.slice(1));
    const stats=list=>Object.fromEntries(['firstTextMs','promptMs','promptTokensPerSecond','decodeTokensPerSecond','rssHighWaterKiB','processReadMiBPerSecond']
      .map(key=>[key,median(list.map(sample=>sample[key]))]));
    return {firstAfterProcessLaunch:stats(first),warm:stats(warm)};
  };
  const off=summarize('off'),on=summarize('on');
  const compare=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&a>0?(b/a-1)*100:null;
  return {suite:'jarvis-moe-direct-io-v1',rounds,warmRepeats:runs,osPageCache:'uncontrolled',verifiedModes:verified,
    sameRuntimeAndWeightIdentity:sameRuntime,identicalDecodedText:sameOutput,byRequestedMode:{off,on},
    warmRateChangePercent:verified&&sameOutput&&sameRuntime?{prompt:compare(off.warm.promptTokensPerSecond,on.warm.promptTokensPerSecond),
      decode:compare(off.warm.decodeTokensPerSecond,on.warm.decodeTokensPerSecond)}:null,roundResults:all};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(await benchmarkStorage(),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
}
