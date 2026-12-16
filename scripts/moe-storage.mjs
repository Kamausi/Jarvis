// Optional process-local llama.cpp storage benchmark, used by compare-inference.mjs.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const modes=new Set(['mmap','dio','auto']);
const switches=new Set(['auto','off','on']);
const fields=new Set(['loadMode','cpuMoe','expertCacheMiB','expertDirectIO']);
const fail=message=>{throw Error(message);};
export function storageLaunch(settings){
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||Object.keys(settings).some(key=>!fields.has(key)))fail('Invalid storage settings.');
  const {loadMode='mmap',cpuMoe=true,expertCacheMiB=0,expertDirectIO='auto'}=settings;
  if(!modes.has(loadMode)||!switches.has(expertDirectIO)||typeof cpuMoe!=='boolean'||
      !Number.isSafeInteger(expertCacheMiB)||expertCacheMiB<0||expertCacheMiB>1048576)fail('Invalid llama.cpp storage profile.');
  if(expertDirectIO!=='auto'&&(loadMode!=='mmap'||!cpuMoe||expertCacheMiB===0))fail('Forced expert reads need mmap, CPU experts and a positive expert cache.');
  const args=['--load-mode',loadMode,'--moe-cache-mib',String(expertCacheMiB)];
  if(cpuMoe)args.push('--cpu-moe');
  return {args,switchValue:expertDirectIO==='auto'?null:expertDirectIO==='on'?'1':'0',requested:{loadMode,cpuMoe,expertCacheMiB,expertDirectIO}};
}
export function watchStorageLog(stream){
  const observed={expertDirectIO:null,sawDirectFile:false,conflictingModes:false};
  let tail='';
  const line=text=>{
    const mode=/\bdirect I\/O (on|off)\s*$/i.exec(text)?.[1]?.toLowerCase();
    if(mode){if(observed.expertDirectIO&&observed.expertDirectIO!==mode)observed.conflictingModes=true;observed.expertDirectIO=mode;}
    if(/opened with direct I\/O\b/i.test(text))observed.sawDirectFile=true;
  };
  stream.setEncoding('utf8');
  stream.on('data',chunk=>{
    const lines=(tail+chunk).split(/[\n\r]/);
    tail=lines.pop().slice(-2048);
    for(const item of lines)line(item);
  });
  stream.once('end',()=>line(tail));
  return observed;
}
async function processCounters(pid){
  if(!pid||process.platform!=='linux')return {readBytes:null,rssHighWaterKiB:null};
  const [io,status]=await Promise.all([readFile('/proc/'+pid+'/io','utf8').catch(()=>''),readFile('/proc/'+pid+'/status','utf8').catch(()=>'')]);
  const asNumber=value=>value===undefined||!Number.isSafeInteger(Number(value))?null:Number(value);
  return {readBytes:asNumber(/^read_bytes:\s*(\d+)$/m.exec(io)?.[1]),rssHighWaterKiB:asNumber(/^VmHWM:\s*(\d+)\s+kB$/m.exec(status)?.[1])};
}
const prompt=Array.from({length:32},(_,i)=>'Archive entry '+(i+1)+' identifies one local measurement.').join('\n')+
  '\nDescribe this archive in one short sentence.';
const rate=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0?value:null;
export async function measureStorage(origin,pid,phase) {
  const before=await processCounters(pid),start=performance.now();
  const response=await fetch(origin+'/completion',{method:'POST',redirect:'error',signal:AbortSignal.timeout(600000),
    headers:{'content-type':'application/json'},body:JSON.stringify({prompt,stream:true,cache_prompt:false,n_predict:64,seed:17,temperature:0})});
  if(!response.ok||!response.body){await response.body?.cancel();fail('The storage experiment requires the native llama.cpp /completion stream. HTTP '+response.status);}
  let buffer='',size=0,first=null,terminal=null;
  const decoder=new TextDecoder(),digest=createHash('sha256');
  function event(line){
    if(!line.startsWith('data:'))return;
    const data=line.slice(5).trim();if(!data||data==='[DONE]')return;
    const obj=JSON.parse(data);
    if(terminal)fail('Unexpected extra completion event.');
    if(obj.error)fail('The storage probe was rejected by llama.cpp.');
    if(typeof obj.content==='string'&&obj.content){if(first===null)first=performance.now();digest.update(obj.content);}
    if(obj.stop===true)terminal=obj;
  }
  for await(const chunk of response.body){
    size+=chunk.length;if(size>1048576)fail('Oversized storage timing response.');
    const lines=(buffer+decoder.decode(chunk,{stream:true})).split('\n');buffer=lines.pop();
    for(const line of lines)event(line);
  }
  event(buffer+decoder.decode());
  if(!terminal||first===null)fail('Incomplete storage probe.');
  const elapsedMs=performance.now()-start,after=await processCounters(pid),t=terminal.timings||{};
  const readBytes=before.readBytes!==null&&after.readBytes!==null&&after.readBytes>=before.readBytes?after.readBytes-before.readBytes:null;
  return {phase,promptBytes:Buffer.byteLength(prompt),promptSha256:createHash('sha256').update(prompt).digest('hex'),
    outputSha256:digest.digest('hex'),elapsedMs,firstTextMs:first-start,promptTokens:rate(t.prompt_n),
    promptMs:rate(t.prompt_ms),promptTokensPerSecond:rate(t.prompt_per_second),decodedTokens:rate(t.predicted_n),
    decodeMs:rate(t.predicted_ms),decodeTokensPerSecond:rate(t.predicted_per_second),
    cachedTokens:rate(t.cache_n),processStorageReadBytes:readBytes,
    processReadMiBPerSecond:readBytes===null?null:readBytes/1048576/(elapsedMs/1000),rssHighWaterKiB:after.rssHighWaterKiB};
}
