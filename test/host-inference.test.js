import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmod,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {admission,ancestry,fingerprint,fixes,hostInferenceStatus,inspectProfile,localBuild,matchesBuild,readPolicy} from '../src/host-inference.mjs';
import {supervisor} from '../scripts/host-inference.mjs';

async function temp(t){
  const dir=await mkdtemp('/tmp/host-test-');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
async function listen(s){
  return new Promise((resolve,reject)=>{
    s.once('error',reject);
    s.listen(0,'127.0.0.1',()=>resolve(s.address().port));
  });
}
function close(s){return new Promise(resolve=>{s.close(resolve);s.closeAllConnections();});}
const revision='a'.repeat(40);
const header=Buffer.from('4747554603000000','hex');
const makeProfile=(dir,name='primary')=>({name,revision,binary:path.join(dir,'server'),binarySha256:'f'.repeat(64),
  model:path.join(dir,name+'.gguf'),modelSha256:'0'.repeat(64),context:512,idleSeconds:20,ramMiB:128,reserveMiB:128,diskReserveMiB:0});
const doc=(dir,profiles,port=8123)=>({repo:dir,port,default:'primary',profiles});

test('nine pinned advisory commits require actual ancestry, not a version comparison',async t=>{
  assert.equal(fixes.length,9);
  for(const key of ['cve','zdi','commit','pr'])assert.equal(new Set(fixes.map(x=>x[key])).size,9);
  const dir=await temp(t);
  const git=(...a)=>execFileSync('git',['-C',dir,'-c','user.name=Test','-c','user.email=test@localhost',...a],{encoding:'utf8'}).trim();
  git('init','--quiet');
  git('commit','--allow-empty','-qm','one');
  const a=git('rev-parse','HEAD');
  git('commit','--allow-empty','-qm','two');
  const b=git('rev-parse','HEAD');
  const pins=[{commit:a},{commit:b}];
  assert.equal((await ancestry(dir,b,pins)).security,'verified');
  assert.equal((await ancestry(dir,a,pins)).security,'missing');
  assert.equal((await ancestry(dir,b)).security,'unverified');
  await assert.rejects(ancestry(dir,'HEAD'));
  git('replace','-f',a,b);
  assert.equal((await ancestry(dir,a,pins)).security,'missing');
  await writeFile(dir+'/.git/shallow',b+'\n');
  assert.equal((await ancestry(dir,b,pins)).security,'unverified');
});
test('admission reserves RAM, model disk space and GPU headroom',()=>{
  const p={ramMiB:500,gpuLayers:12,vramMiB:512};
  assert.deepEqual(admission(p,{ramMiB:512,diskMiB:10}).problems,['RAM','disk','VRAM']);
  assert.ok(admission(p,{ramMiB:1012,diskMiB:256,vramMiB:768}).ok);
  assert.equal(admission(p,{ramMiB:1012,diskMiB:256,vramMiB:767}).ok,false);
});
test('policy rejects free-form arguments and duplicate profiles, audit checks both files',async t=>{
  const dir=await temp(t),p=makeProfile(dir);
  const save=async(profiles)=>{await writeFile(dir+'/host-inference.json',JSON.stringify(doc(dir,profiles)),{mode:0o600});return readPolicy(dir);};
  await assert.rejects(save([{...p,args:['--host','0.0.0.0']}]));
  await assert.rejects(save([p,p]));
  await assert.rejects(save([{...p,gpuLayers:2}]));
  await assert.rejects(save([{...p,model:dir+'/model-00001-of-00002.gguf'}]));
  await writeFile(p.binary,'test',{mode:0o700});
  await writeFile(p.model,header,{mode:0o600});
  p.binarySha256=(await fingerprint(p.binary)).digest;
  p.modelSha256=(await fingerprint(p.model,true)).digest;
  const cfg=await save([p]);
  const report=await inspectProfile(cfg,p);
  assert.equal(report.integrity,'verified');
  assert.equal(report.security,'unverified');
  await assert.rejects(supervisor(cfg,dir).init(),/patches/);
  await writeFile(p.binary,'altered');
  assert.equal((await inspectProfile(cfg,p)).integrity,'mismatch');
  await writeFile(p.binary,'test');
  await writeFile(p.model,Buffer.concat([header,header]));
  assert.equal((await inspectProfile(cfg,p)).integrity,'mismatch');
  await writeFile(p.model,'not gguf');
  await assert.rejects(fingerprint(p.model,true));
  await chmod(p.model,0o666);
  await assert.rejects(fingerprint(p.model));
  await symlink(p.binary,dir+'/link');
  await assert.rejects(fingerprint(dir+'/link'));
});
test('external status is read-only, loopback only and cannot promote a reported version',async t=>{
  let mode='ordinary',hits=0;
  const server=http.createServer((req,res)=>{
    hits++;
    assert.equal(req.url,'/props');
    assert.equal(req.method,'GET');
    if(mode==='redirect'){res.writeHead(302,{location:'/private'});return res.end();}
    res.end(JSON.stringify({build_info:mode==='ordinary'?'b123-abcdef12':'secret',is_sleeping:true,model_path:'secret'}));
  });
  const port=await listen(server);
  t.after(()=>close(server));
  const llamaUrl='http://127.0.0.1:'+port;
  assert.equal(await localBuild('https://example.org:443'),null);
  assert.equal(await localBuild(llamaUrl+'@example.org'),null);
  assert.equal(hits,0);
  const s=await hostInferenceStatus({llamaUrl});
  assert.equal(s.build,'b123-abcdef12');
  assert.equal(s.state,'sleeping');
  assert.equal(s.security,'unverified');
  assert.equal(s.managed,false);
  assert.ok(!JSON.stringify(s).includes('secret'));
  assert.equal(matchesBuild(s.build,revision),false);
  mode='redirect';
  assert.equal(await localBuild(llamaUrl),null);
  assert.equal(hits,2);
  mode='malformed';
  assert.equal((await localBuild(llamaUrl)).build,null);
  // Simulate a private socket response to verify that only the public
  // fields can cross the owner status boundary.
  let managed={port,state:'ready',security:'verified',integrity:'verified',build:'b123-abcdef12',
    verifiedPatches:9,previous:'secret',profile:'secret',repo:'/secret'};
  t.mock.method(http,'request',(options,invoke)=>{
    assert.equal(options.socketPath,'/operator/host-inference/control.sock');
    assert.equal(options.method,'GET');
    assert.equal(options.path,'/status');
    return Object.assign(new EventEmitter(),{end(){
      invoke(Object.assign(Readable.from([Buffer.from(JSON.stringify(managed))]),{statusCode:200}));
    }});
  });
  const check=()=>hostInferenceStatus({dataDir:'/operator',llamaUrl});
  const pub=await check();
  assert.equal(pub.managed,true);
  assert.equal(pub.security,'verified');
  assert.ok(!JSON.stringify(pub).includes('secret'));
  managed.verifiedPatches=8;
  assert.equal((await check()).security,'unverified');
  managed.verifiedPatches=9;
  managed.build=['b123-abcdef12'];
  assert.equal((await check()).security,'unverified');
  managed.integrity='mismatch';
  assert.equal((await check()).integrity,'mismatch');
});

test('supervisor drives a real child fixture through failure, restore, sleep, rollback and unload',async t=>{
  const dir=await temp(t);
  const profiles=['primary','bad','cold'].map(name=>makeProfile(dir,name));
  const file=profiles[0].binary;
  await writeFile(file,'#!'+process.execPath+'\n'+`
    const argv=process.argv;
    const flag=key=>argv[argv.indexOf(key)+1];
    const alias=flag('--alias');
    if(process.env.NODE_OPTIONS||process.env.JARVIS_DATA_DIR||flag('--host')!=='127.0.0.1'||
      flag('--sleep-idle-seconds')!=='20'||!argv.includes('--offline')||!argv.includes('--no-chat-input-special'))process.exit(1);
    require('node:http').createServer((req,res)=>res.end(JSON.stringify({
      build_info:alias==='bad'?'b123-eeeeeeee':'b123-aaaaaaaa',is_sleeping:alias==='cold',private:'secret'
    }))).listen(Number(flag('--port')),flag('--host'));
  `,{mode:0o700});
  for(const p of profiles){
    await writeFile(p.model,header,{mode:0o600});
    p.binarySha256=(await fingerprint(file)).digest;
    p.modelSha256=(await fingerprint(p.model,true)).digest;
  }
  const server=http.createServer();
  const port=await listen(server);
  await close(server);
  const cfg=doc(dir,profiles,port);
  // Substitute only source ancestry, since the upstream history is not a test dependency.
  const inspect=async(d,p)=>({...await inspectProfile(d,p),security:'verified',verifiedPatches:9});
  const service=supervisor(cfg,dir,{inspect});
  const run=async(action,name)=>{if(action)await service.change(action,name);return service.status();};
  try{
    await service.init();
    const s=await service.status();
    assert.equal(s.security,'verified');
    await assert.rejects(run('switch','unknown'));
    await assert.rejects(run('switch','bad'),/Restored/);
    assert.equal((await run()).profile,'primary');
    assert.equal((await run('switch','cold')).state,'sleeping');
    assert.equal((await run('rollback')).profile,'primary');
    assert.equal((await run('unload')).state,'unloaded');
    assert.equal((await run('reload')).state,'ready');
    await writeFile(profiles[0].model,Buffer.concat([header,header]));
    assert.equal((await run()).integrity,'mismatch');
    await assert.rejects(run('reload'));
  }finally{await service.stop();}
});
