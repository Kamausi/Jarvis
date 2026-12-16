import test from 'node:test';
import assert from 'node:assert/strict';
import {createJarvisServer} from '../src/server.js';
import {thetaConfig,thetaRoute} from '../src/theta-api.mjs';
import {mkdtemp,writeFile,symlink,link,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';

async function fixture(t,options={}){
  const dir=await mkdtemp(path.join(tmpdir(),'theta-test-'));
  const input=path.join(dir,'in'),model=path.join(dir,'theta'),python=path.join(dir,'test-worker');
  await Promise.all([mkdir(input),mkdir(model)]);
  const file=path.join(input,'model.safetensors');
  await writeFile(file,'test checkpoint bytes');
  const env={JARVIS_THETA_INPUTS:input,JARVIS_THETA_MODEL:model,JARVIS_THETA_PYTHON:python};
  const server=createJarvisServer({env:options.env??env,config:{dataDir:dir,devToken:'local-theta-test',authMode:'development'}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});});
  const call=async(route='',data,authorized=true)=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/theta'+route,{method:data?'POST':'GET',
      headers:authorized?{'Authorization':'Bearer local-theta-test','Content-Type':'application/json'}:{},body:data?JSON.stringify(data):undefined});
    return {code:r.status,...await r.json()};
  };
  const wait=async id=>{
    for(let i=0;i<1200;i++){
      const r=await call('/job?id='+id);
      if(r.status!=='running')return r;
      await new Promise(r=>setTimeout(r,options.env?250:20));
    }
    throw Error('No terminal receipt');
  };
  const worker=source=>writeFile(python,'#!/usr/bin/env python3\n'+source,{mode:0o700});
  const start=async()=>call('/embed',{key:(await call()).files[0].key,confirmed:true});
  return {file,input,dir,call,worker,start,wait};
}

test('Theta limits browsing to the authenticated owner and a fixed folder',async t=>{
  const {file,input,dir,call}=await fixture(t);
  assert.equal((await call('',null,false)).code,401);
  const outside=path.join(dir,'other.safetensors');
  await writeFile(outside,'other checkpoint');await link(outside,path.join(input,'linked.safetensors'));
  await symlink(file,path.join(input,'sym.safetensors'));await writeFile(path.join(input,'model.pkl'),'no');
  const catalog=await call();assert.deepEqual(catalog.files.map(f=>f.name),['model.safetensors']);
  assert.ok(!JSON.stringify(catalog).includes(input));
  const key=catalog.files[0].key;
  assert.equal((await call('/embed',{key})).code,400);
  assert.equal((await call('/embed',{key,path:outside,confirmed:true})).code,400);
  await writeFile(file,'updated checkpoint of a different length');
  assert.equal((await call('/embed',{key,confirmed:true})).code,409);
  assert.equal(thetaConfig({JARVIS_THETA_INPUTS:'relative'}),null);
  await thetaRoute({method:'GET'},null,{pathname:'/api/theta'},{theta:{owner:'approved'}},{mode:'firebase',uid:'other'},
    (_,code,r)=>assert.deepEqual(r,{configured:false}));
});
test('No local worker or implicit remote fallback without configuration',async t=>{
  const {call}=await fixture(t,{env:{}});
  assert.equal((await call()).configured,false);
  assert.equal((await call('/embed',{key:'x',confirmed:true})).code,403);
});
test('The host validates the checkpoint digest, vector shape and child environment',async t=>{
  const {worker,start,wait,file}=await fixture(t);
  const code="import os,sys,json,hashlib\nassert 'JARVIS_DEV_TOKEN' not in os.environ and os.environ['HF_HUB_OFFLINE']=='1'\ndata=open(sys.argv[sys.argv.index('--input')+1],'rb').read()\nprint(json.dumps(dict(format='jarvis.theta.v1',encoderId='1'*64,checkpointId=hashlib.sha256(data).hexdigest(),seconds=1,tokens=5,windows=1,vector=[1]+[0]*127)))";
  await worker(code);
  const receipt=await wait((await start()).id);
  assert.equal(receipt.status,'completed');assert.equal(receipt.result.name,'model.safetensors');
  assert.equal(receipt.result.checkpointId,createHash('sha256').update(await readFile(file)).digest('hex'));
  for(const bad of [code.replace('*127','*126'),code.replace('sha256(data)','sha256(b"x")'),code.replace('[1]+','[2]+')]){
    await worker(bad);
    assert.equal((await wait((await start()).id)).error,'theta_output');
  }
});
test('Single host job, cancellation and redaction of unknown process errors',async t=>{
  const {worker,start,wait,call}=await fixture(t);
  await worker('import time\ntime.sleep(45)');
  const first=await start();assert.equal(first.code,202);
  assert.equal((await start()).code,409);
  assert.equal((await call('/cancel',{id:'wrong'})).code,409);
  assert.equal((await call('/cancel',{id:first.id})).code,202);
  assert.equal((await wait(first.id)).status,'cancelled');
  await worker('import sys\nsys.exit("secret in error")');
  assert.ok(!JSON.stringify(await wait((await start()).id)).includes('secret in error'));
});

