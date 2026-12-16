import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,chmod,mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {compareInference} from '../scripts/compare-inference.mjs';

test('managed pair really launches servers, times first and warm text, verifies actions, reloads history, and records only provided sensors',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'jarvis-hardware-compare-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const binary=path.join(directory,'test-server.mjs');
  await copyFile(new URL('fixtures/managed-model-server.mjs',import.meta.url),binary);await chmod(binary,0o700);
  const weights=path.join(directory,'dummy.fixture');await writeFile(weights,'test only');
  const sensor=path.join(directory,'temperature');await writeFile(sensor,'34500\n');
  const manifest=path.join(directory,'runs.json');
  const first={id:'baseline',experiment:'baseline fixture',model:'model-a',launch:{binary,weights}};
  const next={...first,id:'candidate',experiment:'MatMoE fixture',model:'model-b',sensors:{temperatureMilliC:sensor}};
  await writeFile(manifest,JSON.stringify([first,next]));
  const args=['--manifest',manifest,'--runs','1','--ready-seconds','5'];
  await assert.rejects(compareInference(args,{}),/launch-local/);
  const report=await compareInference([...args,'--launch-local'],{});
  assert.equal(report.results.length,2);assert.equal(report.comparisons[0].exactActionPassDelta,0);
  for(const r of report.results){
    assert.ok(r.launchToReadyMs>0 && r.firstAfterLaunchMs>=r.launchToReadyMs && r.warmMedianFirstTextMs>0);
    assert.equal(r.timing[0].phase,'first-after-launch');assert.equal(r.timing[1].phase,'warm-repeat');
    assert.equal(r.timing[0].cachedPromptTokens,3);
    assert.deepEqual([r.exactActions.passed,r.exactActions.total],[4,4]);
    assert.equal(r.crossTurn.passed,true);assert.equal(r.crossTurn.reloadedMessages,2);
    assert.ok(r.process.binary.sha256.length===64);assert.equal(r.process.weights.bytes,9);
    assert.equal(r.device.netBatteryDecreaseWh,null);
    if(process.platform==='linux')assert.ok(r.device.before.rssMiB>0);
  }
  assert.equal(report.results[0].device.before.temperatureC,undefined);
  assert.equal(report.results[1].device.after.temperatureC,34.5);
});
