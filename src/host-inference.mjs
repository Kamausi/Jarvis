// Local administrator policy. No model path, digest, revision or command is
// accepted from a browser. These pins are merged commits, not PR head refs.
import {createHash} from 'node:crypto';
import {open, realpath, readFile, stat, statfs, lstat} from 'node:fs/promises';
import {constants} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const run=promisify(execFile);
const MiB=1024**2;
const hash=/^[0-9a-f]{64}$/;
const revision=/^[0-9a-f]{40}$/;
const buildPattern=/^b\d{1,8}-([0-9a-f]{7,40})$/;
export const fixes=Object.freeze([
  [1079,131837,32133,'09452cdeddfff66d16b8ac81a6c66291215448b4'],
  [1078,131836,32132,'72f4603c7c46b43fcec6d6761aeb488c4f382a64'],
  [1077,131835,32131,'cfb9d4b754616ca47d165fa1ff8a7a80c30847e3'],
  [1076,131834,32130,'08f49598c189d7fbf42bcbdc62ca3b3bf1758771'],
  [1075,131833,26051,'298219f985b09d93df515ca708736665468ca827'],
  [1074,131832,24091,'e3ba22d6cc4dec84e59a909c7f96e1689c7384a9'],
  [1073,131831,29276,'73c941b11165cc0f7a36ba17380e79e8fe9797dc'],
  [1072,131830,27071,'6fed9f6ff7a603b124cb8c5864fca6ea879f9f99'],
  [1071,131828,31336,'cf24317bea431b807dc93319d74c61bed6e20aff']
].map(([zdi,cve,pr,commit])=>Object.freeze({zdi:'ZDI-26-'+zdi,cve:'CVE-2026-'+cve,pr,commit})));

const ensure=(condition,message)=>{if(!condition)throw Error(message);};
const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const known=(x,fields)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).every(k=>fields.includes(k));
export const validName=name=>typeof name==='string'&&/^[a-z0-9][a-z0-9._-]{0,47}$/.test(name);
export const hostDirectory=()=>path.resolve((process.env.JARVIS_DATA_DIR||path.join(os.homedir(),'jarvis','data','server')).replace(/^~(?=\/|$)/,os.homedir()));
export const socketPath=dir=>path.join(dir,'host-inference','control.sock');

export async function readPolicy(dir){
  const file=path.join(dir,'host-inference.json');
  const meta=await lstat(file);
  ensure(meta.isFile()&&[0,process.getuid?.()].includes(meta.uid)&&meta.size<65536&&!(meta.mode&0o022),'Keep the host policy private and below 64 KiB.');
  const doc=JSON.parse(await readFile(file,'utf8'));
  ensure(known(doc,['repo','port','default','profiles'])&&typeof doc.repo==='string'&&path.isAbsolute(doc.repo)&&
    integer(doc.port,1024,65535)&&validName(doc.default)&&Array.isArray(doc.profiles)&&integer(doc.profiles.length,1,24),
    'Invalid host policy. See docs/V15-HOST.md.');
  const names=new Set();
  for(const p of doc.profiles){
    ensure(known(p,['name','revision','binary','binarySha256','model','modelSha256','context','idleSeconds','ramMiB','gpuLayers','vramMiB','reserveMiB','diskReserveMiB'])&&
      validName(p.name)&&!names.has(p.name)&&revision.test(p.revision)&&typeof p.revision==='string'&&
      ['binary','model'].every(k=>typeof p[k]==='string'&&path.isAbsolute(p[k])&&typeof p[k+'Sha256']==='string'&&hash.test(p[k+'Sha256']))&&
      /\.gguf$/i.test(p.model)&&!/-\d+-of-\d+\.gguf$/i.test(p.model)&&
      integer(p.context,256,131072)&&integer(p.idleSeconds,15,86400)&&integer(p.ramMiB,128,1048576)&&
      integer(p.reserveMiB??512,128,1048576)&&integer(p.diskReserveMiB??256,0,1048576)&&
      integer(p.gpuLayers??0,0,999)&&integer(p.vramMiB??0,0,1048576)&&
      Boolean(p.gpuLayers)===Boolean(p.vramMiB),'Invalid or duplicate model profile. Use single-file GGUF models.');
    names.add(p.name);
  }
  ensure(names.has(doc.default),'The default profile is missing.');
  return doc;
}

// Conservative admission estimates. A cgroup or service manager should also
// enforce the actual memory ceiling. Unknown GPU headroom fails closed.
export function freeRam(){
  const limit=process.availableMemory?.();
  return Math.floor(Math.min(os.freemem(),Number.isFinite(limit)?limit:Infinity)/MiB);
}
export function admission(profile,{ramMiB=freeRam(),diskMiB,vramMiB}={}){
  const problems=[];
  if(!Number.isFinite(ramMiB)||ramMiB<profile.ramMiB+(profile.reserveMiB??512))problems.push('RAM');
  if(!Number.isFinite(diskMiB)||diskMiB<(profile.diskReserveMiB??256))problems.push('disk');
  if(profile.gpuLayers&&(!Number.isFinite(vramMiB)||vramMiB<profile.vramMiB+256))problems.push('VRAM');
  return {ok:!problems.length,problems,ramMiB,diskMiB,vramMiB:vramMiB??null};
}
const cleanEnv={PATH:'/usr/bin:/bin',LC_ALL:'C'};
export async function checkResources(profile){
  const disk=await statfs(profile.model);
  const diskMiB=Math.floor(disk.bavail*disk.bsize/MiB);
  let vramMiB;
  if(profile.gpuLayers){
    try{
      const {stdout}=await run('/usr/bin/nvidia-smi',['--query-gpu=memory.free','--format=csv,noheader,nounits','-i','0'],
        {env:cleanEnv,timeout:3000,maxBuffer:1024});
      if(/^\d+$/.test(stdout.trim()))vramMiB=Number(stdout.trim());
    }catch{}
  }
  return admission(profile,{diskMiB,vramMiB});
}

export async function ancestry(repo,rev,patches=fixes){
  ensure(typeof rev==='string'&&revision.test(rev)&&path.isAbsolute(repo),'Choose an absolute Git checkout and a full lowercase commit SHA.');
  const git=(...args)=>run('git',['--no-replace-objects','--no-lazy-fetch','-c','core.useReplaceRefs=false','-c','protocol.allow=never','-C',repo,...args],
    {timeout:20000,maxBuffer:8192,env:{...cleanEnv,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_GRAFT_FILE:'/dev/null'}});
  let complete=false;
  try{
    const resolved=await git('rev-parse','--verify',rev+'^{commit}');
    if(resolved.stdout.trim()===rev)complete=(await git('rev-parse','--is-shallow-repository')).stdout.trim()==='false';
  }catch{}
  const checks=[];
  for(const patch of patches){
    let verdict='unknown';
    if(complete&&revision.test(patch.commit)){
      try{await git('merge-base','--is-ancestor',patch.commit,rev);verdict='present';}
      catch(e){if(e.code===1)verdict='missing';}
    }
    checks.push({...patch,verdict});
  }
  const verifiedPatches=checks.filter(x=>x.verdict==='present').length;
  const security=checks.some(x=>x.verdict==='missing')?'missing':
    complete&&checks.length&&verifiedPatches===checks.length?'verified':'unverified';
  return {security,verifiedPatches,totalPatches:checks.length,checks};
}

// Hash opened files once per preflight. Revalidate inode, size and timestamps
// prior to launch, and again before describing an active build as verified.
export async function stamp(file){
  ensure((await realpath(file))===file,'Use canonical paths without symlinks.');
  const s=await stat(file,{bigint:true});
  ensure(s.isFile()&&s.size>0n&&!(s.mode&0o022n),'Binary and model files must be private, regular files.');
  return [s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join('.');
}
export async function fingerprint(file,gguf=false){
  const before=await stamp(file);
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const h=createHash('sha256');
    if(gguf){
      const header=Buffer.alloc(8);
      const {bytesRead}=await handle.read(header,0,8,0);
      ensure(bytesRead===8&&header.toString('latin1',0,4)==='GGUF'&&[2,3].includes(header.readUInt32LE(4)),
        'Expected a GGUF v2/v3 model.');
    }
    for await(const block of handle.createReadStream({autoClose:false,start:0}))h.update(block);
    ensure(before===await stamp(file),'File changed during verification.');
    return {digest:h.digest('hex'),stamp:before};
  }finally{await handle.close();}
}

export async function inspectProfile(doc,profile){
  const [proof,binary,model,resources]=await Promise.all([
    ancestry(doc.repo,profile.revision),fingerprint(profile.binary),fingerprint(profile.model,true),checkResources(profile)]);
  const integrity=binary.digest===profile.binarySha256&&model.digest===profile.modelSha256?'verified':'mismatch';
  return {...proof,integrity,resources,binaryStamp:binary.stamp,modelStamp:model.stamp};
}
export async function unchanged(profile,proof){
  try{
    const [bin,model]=await Promise.all([stamp(profile.binary),stamp(profile.model)]);
    return bin===proof.binaryStamp&&model===proof.modelStamp;
  }catch{return false;}
}

export async function localBuild(origin,timeout=1250){
  if(typeof origin!=='string'||!/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/?$/.test(origin))return null;
  try{
    const r=await fetch(new URL('/props',origin.replace('localhost','127.0.0.1')),{redirect:'error',signal:AbortSignal.timeout(timeout)});
    if(!r.ok){await r.body?.cancel();return null;}
    const chunks=[];let size=0;
    for await(const block of r.body){if((size+=block.length)>1024*1024)return null;chunks.push(block);}
    const props=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const b=props?.build_info;
    return {build:typeof b==='string'&&buildPattern.test(b)?b:null,sleeping:props?.is_sleeping===true};
  }catch{return null;}
}
export function matchesBuild(build,rev){
  const suffix=buildPattern.exec(build)?.[1];
  return !!suffix&&revision.test(rev)&&rev.startsWith(suffix);
}

export function command(dir,action='status',name){
  return new Promise((resolve,reject)=>{
    const req=http.request({socketPath:socketPath(dir),path:'/'+action,method:action==='status'?'GET':'POST',
      agent:false,signal:AbortSignal.timeout(action==='status'?2500:900000)},res=>{
      let data='';
      res.on('error',reject);
      res.on('data',chunk=>{data+=chunk;if(data.length>8192)req.destroy(Error('Oversized control response.'));});
      res.on('end',()=>{try{
        const result=JSON.parse(data);
        if(res.statusCode!==200)return reject(Error(result.error||'Command failed.'));
        resolve(result);
      }catch(e){reject(e);}});
    });
    req.on('error',reject);
    req.end(name);
  });
}

// Return a fixed public schema. Never relay raw /props or local control output.
export async function hostInferenceStatus(config={}){
  const origin=config.llamaUrl;
  const base={managed:false,state:'unavailable',build:null,security:'unverified',verifiedPatches:0,totalPatches:fixes.length,
    integrity:'unknown',ramFreeMiB:freeRam(),warning:'No verified local llama.cpp build detected.'};
  if(config.dataDir&&typeof origin==='string'){
    try{
      const s=await command(config.dataDir);
      if(integer(s.port,1024,65535)&&origin==='http://127.0.0.1:'+s.port&&['ready','sleeping','switching','unloaded','fault'].includes(s.state)){
        const verified=['ready','sleeping'].includes(s.state)&&s.security==='verified'&&s.integrity==='verified'&&
          s.verifiedPatches===fixes.length&&typeof s.build==='string'&&buildPattern.test(s.build);
        return {...base,managed:true,state:s.state,build:typeof s.build==='string'&&buildPattern.test(s.build)?s.build:null,
          security:verified?'verified':s.security==='mismatch'?'mismatch':s.security==='missing'?'missing':'unverified',
          verifiedPatches:verified?fixes.length:0,integrity:verified?'verified':s.integrity==='mismatch'?'mismatch':'unknown',
          warning:verified?null:s.state==='unloaded'?'Model unloaded.':'Managed model is not currently verified.'};
      }
    }catch{}
  }
  const running=await localBuild(origin);
  if(!running)return base;
  return {...base,state:running.sleeping?'sleeping':'ready',build:running.build,
    warning:'External process. The reported version alone cannot establish binary or patch provenance.'};
}
