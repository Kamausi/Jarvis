import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import '../public/weight-index.js';

const data=async name=>JSON.parse(await readFile(new URL('../runtime/theta/examples/'+name+'.json',import.meta.url)));
const index=globalThis.JarvisWeightIndex;
const [early,late,linear]=await Promise.all(['mlp-early','mlp-late','linear'].map(data));
const rows=[early,late,linear].map(index.record);
test('The original Theta-200M CPU measurements reproduce the nearest pair in both directions',()=>{
  const [one,two]=index.nearest(rows,early);
  assert.equal(one.record.checkpointId,late.checkpointId);
  assert.equal(one.score.toFixed(4),'0.9193');
  assert.equal(two.score.toFixed(4),'0.8613');
  assert.equal(index.nearest(rows,late)[0].record.checkpointId,early.checkpointId);
  const exported={format:'jarvis.weight-index.v1',records:rows};
  assert.deepEqual(index.parse(JSON.parse(JSON.stringify(exported))),rows);
  assert.deepEqual(index.parse(early),[rows[0]]);
});
test('Statistical, incompatible, duplicate and invalid embedding reports cannot distort a search',()=>{
  const stats=index.record({name:'tiny',format:'jarvis.stats.v1',sha256:early.checkpointId,structureHash:'1'.repeat(64),
    summaryVector:[1,...Array(64).fill(0)],bytes:160,parameters:2,tensors:1,floatParameters:2,blocks256:1,dtypes:{F32:1}});
  const other=index.record({...late,encoderId:'2'.repeat(64)});
  assert.deepEqual(index.nearest([other,early,early,stats],early),[]);
  assert.equal(index.nearest([stats,{...stats,sha256:'3'.repeat(64)},other],stats)[0].score,1);
  for(const bad of [{format:'unsupported'},{vector:[1,0]},{vector:Array(128).fill(0)},{vector:Array(128).fill(Infinity)},
    {name:'no\0name'},{tokens:-2},{encoderId:'abc'}])assert.throws(()=>index.parse({...early,...bad}));
  assert.throws(()=>index.parse({format:'jarvis.weight-index.v1',records:Array(129).fill(early)}));
});
test('All portable clients embed the same measured inputs and held-out experiment',async()=>{
  const base=new URL('../',import.meta.url);
  const [html,site,phone,scores,raw,refined,origin,trial]=await Promise.all([
    ...['index.html','dist/index.html','JARVIS_iPhone_Startup_Fix.html'].map(name=>readFile(new URL(name,base),'utf8')),
    ...['scores','evaluation-0','evaluation-10','refinement-0','refinement-10'].map(data)]);
  assert.ok(html===site&&site===phone);
  const bundle=JSON.parse(html.match(/<script id="jarvisThetaExamples" type="application\/json">([^<]+)<\/script>/)[1]);
  assert.deepEqual(index.parse(bundle),rows);
  assert.deepEqual(rows.map(r=>r.checkpointId),scores.map(s=>s.sha256));
  assert.equal(raw.sha256,origin.candidateId);assert.equal(refined.sha256,trial.candidateId);
  assert.equal(origin.checkpointId,late.checkpointId);assert.equal(trial.checkpointId,late.checkpointId);
  assert.ok(trial.candidateMSE<origin.candidateMSE);
  assert.deepEqual(bundle.experiment,{total:160,original:scores[1].correct,direct:raw.correct,refined:refined.correct,best:8});
});
