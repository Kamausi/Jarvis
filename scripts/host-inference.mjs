// Operator-only local supervisor. The HTTP dashboard can inspect a summary,
// but cannot ask the supervisor to execute a command.
import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {access,chmod,lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {ancestry,checkResources,command,fingerprint,fixes,hostDirectory,hostInferenceStatus,inspectProfile,
  localBuild,matchesBuild,readPolicy,socketPath,unchanged,validName} from '../src/host-inference.mjs';

function args(p,port){
  const flags=['--model',p.model,'--alias',p.name,'--host','127.0.0.1','--port',String(port),
    '--ctx-size',String(p.context),'--parallel','1','--threads','2',
    '--n-gpu-layers',String(p.gpuLayers??0),'--sleep-idle-seconds',String(p.idleSeconds),
    '--offline','--no-mmproj','--no-ui','--no-slots','--no-chat-input-special'];
  if(p.gpuLayers)flags.push('--split-mode','none','--main-gpu','0');
  return flags;
}
function available(port){
  return new Promise((resolve,reject)=>{
    const server=net.createServer();
    server.once('error',()=>reject(Error('Inference address is already in use.')));
    server.listen({host:'127.0.0.1',port,exclusive:true},()=>server.close(resolve));
  });
}
function isTrusted(proof){
  return proof.security==='verified'&&proof.verifiedPatches===fixes.length&&proof.integrity==='verified';
}

async function launch(profile,proof,port,work,signal){
  const resources=await checkResources(profile);
  if(!resources.ok)throw Error('Insufficient remaining '+resources.problems.join(', ')+'.');
  await access(profile.binary,constants.X_OK);
  await available(port);
  if(!isTrusted(proof)||!await unchanged(profile,proof))throw Error('File verification failed.');
  const cwd=await mkdtemp(path.join(work,'job-'));
  let child,exited,done=false;
  const close=async()=>{
    if(child&&!done){
      child.kill('SIGTERM');
      const killer=setTimeout(()=>{if(!done)child.kill('SIGKILL');},5000);
      try{await exited;}finally{clearTimeout(killer);}
    }
    await rm(cwd,{recursive:true,force:true});
  };
  try{
    signal.throwIfAborted();
    // No inherited Node options, library preloads, proxy settings, API keys,
    // shell, cloud credentials or raw caller-specified server arguments.
    child=spawn(profile.binary,args(profile,port),{cwd,stdio:'ignore',shell:false,
      env:{PATH:'/usr/bin:/bin',HOME:cwd,TMPDIR:cwd,LANG:'C',LC_ALL:'C',HF_HUB_OFFLINE:'1'}});
    exited=new Promise(resolve=>{
      const finish=()=>{done=true;resolve();};
      child.once('exit',finish);child.once('error',finish);
    });
    const until=Date.now()+180000;
    const probe=()=>localBuild('http://127.0.0.1:'+port,900);
    while(!done&&Date.now()<until){
      signal.throwIfAborted();
      const report=await probe();
      if(report&&!done){
        if(!matchesBuild(report.build,profile.revision))throw Error('Launched build does not match the reviewed revision.');
        return {close,profile,proof,probe,alive:()=>!done};
      }
      await sleep(300,undefined,{signal});
    }
    throw Error('The local server exited or did not become ready.');
  }catch(error){await close();throw error;}
}

// Changes are serialized. Verify the candidate before releasing the current
// model, then re-check resource availability after RAM has been released.
export function supervisor(doc,work,{inspect=inspectProfile,start=launch}={}){
  let current,previous,active,busy=false,closing=false,lastFault=false;
  const file=path.join(work,'selection.json');
  const controller=new AbortController();
  const get=name=>{
    const p=doc.profiles.find(p=>p.name===name);
    if(!p)throw Error('Unknown profile.');
    return p;
  };
  async function prepare(p){
    const proof=await inspect(doc,p);
    if(!isTrusted(proof))throw Error('Required patches or file digests could not be verified.');
    return proof;
  }
  async function connect(p,proof){
    controller.signal.throwIfAborted();
    return start(p,proof,doc.port,work,controller.signal);
  }
  async function status(){
    const base={port:doc.port,state:busy?'switching':lastFault?'fault':'unloaded',security:'unverified',verifiedPatches:0,
      integrity:'unknown',profile:current??null,previous:previous??null,totalPatches:fixes.length};
    const live=active;
    if(busy||!live)return base;
    const [report,valid]=await Promise.all([live.probe(),unchanged(live.profile,live.proof)]);
    if(!live.alive()||!report||active!==live||busy)return {...base,state:'fault'};
    const match=matchesBuild(report.build,live.profile.revision);
    return {...base,state:match&&valid?(report.sleeping?'sleeping':'ready'):'fault',build:report.build,
      integrity:valid?'verified':'mismatch',security:match&&valid?'verified':'mismatch',verifiedPatches:match&&valid?fixes.length:0};
  }
  async function release(){
    const last=active;
    active=undefined;
    if(last)await last.close();
  }
  async function change(action,name){
    if(closing||busy)throw Error('A lifecycle change is already in progress.');
    busy=true;
    try{
      if(action==='unload'){await release();lastFault=false;return;}
      const target=action==='rollback'?previous:action==='reload'?current:action==='switch'?name:null;
      if(!target)throw Error('No such operation or previous profile.');
      const p=get(target);
      const proof=await prepare(p);
      const old=active?.alive()?active.profile:null;
      await release();
      try{
        active=await connect(p,proof);
        const next=target===current?previous:current;
        const head={current:target,previous:next};
        await writeFile(file+'.tmp',JSON.stringify(head),{mode:0o600});
        await rename(file+'.tmp',file);
        previous=next;current=target;lastFault=false;
      }catch(error){
        await release();lastFault=true;
        if(!closing&&old&&old.name!==target){
          active=await connect(old,await prepare(old));
          lastFault=false;
          throw Error('Candidate failed to start. Restored the previous verified model.');
        }
        throw error;
      }
    }finally{busy=false;}
  }
  async function init(){
    let selection={current:doc.default};
    try{selection=JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    current=get(selection.current).name;
    previous=selection.previous&&doc.profiles.some(p=>p.name===selection.previous)?selection.previous:undefined;
    await change('reload');
  }
  async function stop(){
    closing=true;controller.abort();
    while(busy)await sleep(40);
    await release();
  }
  return {status,change,init,stop};
}

export async function serve(doc,dir,overrides){
  if(process.platform==='win32')throw Error('The supervisor requires Unix domain sockets.');
  const socket=socketPath(dir),work=path.dirname(socket);
  await mkdir(work,{recursive:true,mode:0o700});
  const info=await lstat(work);
  if(!info.isDirectory()||info.uid!==process.getuid()||await realpath(work)!==work||Buffer.byteLength(socket)>100)
    throw Error('Use a short, canonical data directory owned by the supervisor account.');
  await chmod(work,0o700);
  const service=supervisor(doc,work,overrides);
  const server=http.createServer({requestTimeout:5000,headersTimeout:4000},async(req,res)=>{
    res.setHeader('content-type','application/json');
    try{
      const action=req.url.slice(1);
      if(req.method==='POST'&&['switch','reload','rollback','unload'].includes(action)){
        let body='';
        for await(const block of req){body+=block;if(body.length>48)throw Error();}
        if(action==='switch'?!validName(body):body.length)throw Error();
        await service.change(action,body);
      }else if(req.method!=='GET'||req.url!=='/status')throw Error();
      res.end(JSON.stringify(await service.status()));
    }catch{
      res.statusCode=409;
      res.end(JSON.stringify({error:'Operation declined. Inspect status and audit the profile.'}));
    }
  });
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(socket,resolve);
  });
  let stopped=false;
  async function stop(){
    if(stopped)return;
    stopped=true;
    process.off('SIGTERM',stop);process.off('SIGINT',stop);
    server.close();server.closeAllConnections();
    await service.stop();
  }
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  try{
    await service.init();
    if(!stopped)console.log(JSON.stringify(await service.status()));
    return stop;
  }catch(e){await stop();throw e;}
}

async function main([op,name,rev,...extra]){
  const dir=hostDirectory();
  if(op==='audit-revision'&&name&&rev&&!extra.length){
    const report=await ancestry(path.resolve(name),rev);
    console.log(JSON.stringify(report,null,2));if(report.security!=='verified')process.exitCode=1;
    return;
  }
  if(op==='digest'&&name&&!rev){console.log((await fingerprint(path.resolve(name))).digest);return;}
  if(op==='status'&&!name){
    const llamaUrl=(process.env.JARVIS_LLAMA_URL||'http://127.0.0.1:8080').replace(/\/$/,'');
    console.log(JSON.stringify(await hostInferenceStatus({dataDir:dir,llamaUrl}),null,2));
    return;
  }
  if(['switch','unload','rollback','reload','inspect'].includes(op)&&!rev&&(op==='switch'?validName(name):!name)){
    console.log(JSON.stringify(await command(dir,op==='inspect'?'status':op,name),null,2));
    return;
  }
  if(op==='serve'&&!name){await serve(await readPolicy(dir),dir);return;}
  if(op==='audit'&&!rev){
    const doc=await readPolicy(dir);
    const p=doc.profiles.find(p=>p.name===(name||doc.default));
    if(!p)throw Error('Unknown profile.');
    const report=await inspectProfile(doc,p);
    const {binaryStamp,modelStamp,...publicReport}=report;
    console.log(JSON.stringify(publicReport,null,2));
    if(!isTrusted(report)||!report.resources.ok)process.exitCode=1;
    return;
  }
  throw Error('Use status, audit [profile], audit-revision CHECKOUT SHA, digest FILE, serve, inspect, switch PROFILE, rollback, reload or unload.');
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href){
  main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
}
