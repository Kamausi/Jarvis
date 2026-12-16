// Host policy only. Requests cannot inject ratings, limits, or route IDs.
import {freemem} from 'node:os';
import {statfsSync} from 'node:fs';

export function routePolicy(mode,raw,routes=[]) {
  mode=mode||'off';
  if(!['off','balanced','quality'].includes(mode))throw Error('Unknown JARVIS_ADAPTIVE_ROUTES mode');
  const policy=typeof raw==='string'&&raw ? JSON.parse(raw) : raw||{};
  const valid=x=>Number.isSafeInteger(x)&&x>=0&&x<=2**30;
  if(!policy||typeof policy!=='object'||Array.isArray(policy))throw Error('Expected route resources object');
  const limits=new Map();
  for(const [id,obj] of Object.entries(policy)){
    if(!routes.some(r=>r.id===id&&r.location==='host')||!obj||typeof obj!=='object'||Array.isArray(obj)||
       Object.entries(obj).some(([key,v])=>!['ramMiB','freeVramMiB','vramMiB','diskMiB'].includes(key)||!valid(v)))
      throw Error('Invalid resource budget for local inference');
    limits.set(id,{...obj});
  }
  return {mode,limits};
}

export function resources(dir){
  let diskMiB=0;
  try{const {bsize,bavail}=statfsSync(dir);diskMiB=Math.floor(bsize*bavail/1048576);}catch{}
  return {ramMiB:Math.floor(Math.min(freemem(),process.availableMemory?.()??Infinity)/1048576),diskMiB};
}
export function fitsHost(limit,free){
  return !limit||((limit.ramMiB??0)<=free.ramMiB&&(limit.vramMiB??0)<=(limit.freeVramMiB??0)&&(limit.diskMiB??0)<=free.diskMiB);
}

// Keep the system instructions and the complete current turn. Drop only
// oldest complete pairs when the largest local context is close to capacity.
export function trimHistory(messages,capacity){
  const size=m=>Buffer.byteLength(m.content);
  let used=messages.reduce((n,m)=>n+size(m),0);
  let index=1;
  while(used>capacity*.9 && index+1<messages.length-1 && messages[index].role==='user'&&messages[index+1].role==='assistant'){
    used-=size(messages[index])+size(messages[index+1]);
    index+=2;
  }
  return index===1?messages:[messages[0],...messages.slice(index)];
}

// Prefer a replay-approved model. In balanced mode, allow a faster approved
// fallback within a 5 point quality margin. Unknown routes retain their order.
export function rankApproved(routes,mode,reports){
  const output=[...routes];
  if(mode==='off'||!reports?.size)return output;
  for(const generalist of [false,true]){
    const slots=[];
    routes.forEach((r,i)=>{
      if(r.location==='host'&&r.provider==='llamacpp'&&r.tasks.includes('any')===generalist)slots.push(i);
    });
    const score=r=>{
      const s=reports.get(r.id);
      return s ? s.accuracy-(mode==='balanced' ? .05*s.p95Ms/(s.p95Ms+1500) : 0) : -1;
    };
    const sorted=slots.map(i=>routes[i]).sort((a,b)=>score(b)-score(a)||
      (reports.get(a.id)?.p95Ms??Infinity)-(reports.get(b.id)?.p95Ms??Infinity));
    slots.forEach((slot,i)=>{output[slot]=sorted[i];});
  }
  return output;
}
