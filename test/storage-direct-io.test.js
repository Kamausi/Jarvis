import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,chmod,mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {benchmarkStorage} from '../scripts/benchmark-storage.mjs';
import {storageLaunch} from '../scripts/moe-storage.mjs';

test('storage profiles distinguish full-file dio from mmap expert streaming and reject unsupported combinations',()=>{
  assert.equal(storageLaunch({loadMode:'dio'}).switchValue,null);
  assert.throws(()=>storageLaunch({expertDirectIO:'on'}),/positive expert cache/);
  assert.throws(()=>storageLaunch({expertCacheMiB:4,loadMode:'dio',expertDirectIO:'off'}),/mmap/);
  assert.throws(()=>storageLaunch({env:{PATH:'other'}}),/Invalid/);
});

test('paired storage CLI launches alternating A/B processes and gates comparisons on runtime evidence',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'direct-io-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const binary=path.join(dir,'server.mjs');await copyFile(new URL('./fixtures/managed-model-server.mjs',import.meta.url),binary);await chmod(binary,0o700);
  const run=async(name,rounds)=>{
    const weights=path.join(dir,name);await writeFile(weights,'controlled fixture');
    return benchmarkStorage(['--binary',binary,'--weights',weights,'--model','fixture','--cache-mib','32','--gpu-layers','4','--runs','1','--rounds',rounds,'--ready-seconds','5']);
  };
  const result=await run('weights','2');
  assert.deepEqual(result.roundResults.map(r=>r.results.map(p=>p.id)),[['off','on'],['on','off']]);
  assert.equal(result.verifiedModes,true);assert.equal(result.identicalDecodedText,true);
  assert.equal(result.sameRuntimeAndWeightIdentity,true);
  assert.deepEqual(result.warmRateChangePercent,{prompt:0,decode:0});
  assert.equal(result.byRequestedMode.on.warm.promptTokensPerSecond,3100);
  assert.equal(result.roundResults[0].results[1].storage.observed.sawDirectFile,true);
  const unavailable=await run('silent','1');assert.equal(unavailable.verifiedModes,false);assert.equal(unavailable.warmRateChangePercent,null);
});
