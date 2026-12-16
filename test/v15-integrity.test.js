import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,mkdir,rm,writeFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inventory,checkLock} from '../scripts/verify-dependencies.mjs';
import {rankApproved,routePolicy,fitsHost} from '../src/adaptive-routes.mjs';

test('npm lock check requires the reviewed origin, all SHA-512 pins and local paths',async()=>{
  const lock=JSON.parse(await readFile(new URL('../package-lock.json',import.meta.url)));
  assert.equal(checkLock(lock),Object.keys(lock.packages).length-1);
  const key='node_modules/firebase-admin',pin=lock.packages[key];
  for(const override of [{resolved:'https://registry.npmjs.org.example.com/test.tgz'},{integrity:'sha512-bad'},{link:true}]){
    assert.throws(()=>checkLock({...lock,packages:{'':{},[key]:{...pin,...override}}}));
  }
  assert.throws(()=>checkLock({...lock,packages:{'':{},'node_modules/../test':pin}}));
});
test('offline comparison spots replacement, addition, removal and an unexpected directory link',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dep-files-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'pkg'));
  const file=join(dir,'pkg','index.js');
  await writeFile(file,'safe');
  const before=await inventory(dir);
  await writeFile(file,'edit');
  assert.notDeepEqual(await inventory(dir),before);
  await writeFile(join(dir,'other'),'addition');
  assert.equal((await inventory(dir)).size,2);
  await rm(file);assert.equal((await inventory(dir)).size,1);
  if(process.platform!=='win32'){
    await symlink(dir,join(dir,'pkg','escape'));
    await assert.rejects(inventory(dir),/Unexpected link/);
  }
});
test('balanced allocation has a bounded latency preference and preserves task and location tiers',()=>{
  const routes=['lan','regular','fast','general'].map(id=>({id,location:id==='lan'?'lan':'host',provider:'llamacpp',tasks:[id==='general'?'any':'chat']}));
  const reports=new Map([['fast',{accuracy:.98,p95Ms:100}],['regular',{accuracy:1,p95Ms:15000}],['general',{accuracy:1,p95Ms:5}]]);
  const order=mode=>rankApproved(routes,mode,reports).map(r=>r.id);
  assert.deepEqual(order('quality'),['lan','regular','fast','general']);
  assert.deepEqual(order('balanced'),['lan','fast','regular','general']);
  reports.get('fast').accuracy=.90;
  assert.deepEqual(order('balanced'),order('off'));
  assert.throws(()=>routePolicy('balanced',{lan:{ramMiB:1}},routes));
  assert.throws(()=>routePolicy('off',{fast:{ramMiB:-1}},routes));
  assert.equal(fitsHost({vramMiB:50},{ramMiB:100,diskMiB:50}),false);
});
