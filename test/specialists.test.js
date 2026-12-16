import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJarvisServer} from '../src/server.js';
import {captureNote,openMemory} from '../src/memory-recall.mjs';
import {evaluateSpecialistPolicy,readSpecialistPolicy} from '../src/specialist-policy.mjs';

async function host(t){
  const dir=await mkdtemp(join(tmpdir(),'specialist-'));
  const config={dataDir:dir,authMode:'development',devToken:'fleet-key'};
  const server=createJarvisServer({config});await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(async()=>{await new Promise(ok=>server.close(ok));await rm(dir,{recursive:true,force:true});});
  const request=(path,body,token=true)=>fetch('http://127.0.0.1:'+server.address().port+'/api/specialists'+path,{method:body?'POST':'GET',
    headers:{'content-type':'application/json',...(token?{authorization:'Bearer fleet-key'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {dir,config,request};
}

test('specialist gateway authenticates, preserves the goal and limits the tool surface',async t=>{
  const {request}=await host(t);
  assert.equal((await request('',null,false)).status,401);
  assert.equal((await (await request('')).json()).capabilities.length,5);
  const body={capability:'auto',instruction:'  Diagnose my workspace  ',input:{}};
  const response=await request('/run',body);
  assert.equal(response.status,200);const out=await response.json();
  assert.equal(out.originalInstruction,body.instruction);assert.equal(out.result.tasks,0);assert.equal(out.trace[0].operation,'workspace.counts');
  assert.equal(out.mode,'direct');assert.equal(out.policyVersion,0);
  for(const changed of [{input:{uid:'another'}},{capability:'shell'},{instruction:'sum this and investigate it'}])assert.ok((await request('/run',{...body,...changed})).status>=400);
  assert.equal((await request('/run',{...body,capability:'android.execute_task',input:{frame:{}}})).status,503);
});

test('research delegates to live evidence retrieval, deduplicates and observes owner scope',async t=>{
  const {dir,request}=await host(t);
  const db=openMemory(dir,'local-dev');const seed=captureNote(db,{project:'Orbit',text:'The first projector was amber.'});
  const next=captureNote(db,{project:'Orbit',text:'Second projector verified.'});db.close();
  const body={capability:'research.investigate',instruction:'Investigate projector measurements',input:{project:'Orbit',episodeIds:[seed.node_id,next.node_id]}};
  const result=await (await request('/run',body)).json();
  assert.equal(result.mode,'delegated');assert.equal(result.verification,'source_records');assert.equal(result.usage.toolCalls,4);
  assert.deepEqual(result.result.sources.map(s=>s.text),['The first projector was amber.','Second projector verified.']);
  assert.ok(result.result.sources.every(s=>s.sourceId));
  assert.equal((await request('/run',{...body,input:{...body.input,project:'Elsewhere'}})).status,404);
  assert.equal((await request('/run',{...body,input:{...body.input,episodeIds:Array(4).fill(seed.node_id)}})).status,400);
});

test('interleaved evaluator rejects flat or regressing revisions and consumes a verified route in the normal API',async t=>{
  const {request,config}=await host(t);
  const score=async aliases=>(await (await request('/policy/evaluate',{aliases,expectedVersion:0})).json());
  assert.equal((await score({})).verdict,'rejected');
  assert.equal((await score({'system.diagnose':['workspace health','sum']})).verdict,'rejected');
  assert.equal((await request('/policy/evaluate',{aliases:{},expectedVersion:0,heldout:[true]})).status,400);
  const promoted=await score({'system.diagnose':['workspace health']});
  assert.equal(promoted.verdict,'promoted');assert.equal(promoted.version,1);
  assert.equal(promoted.heldout.afterCorrect,promoted.heldout.cases);
  assert.equal((await (await request('/policy/receipts/'+promoted.id+'/replay')).json()).matched,true);
  assert.equal((await request('/policy/evaluate',{aliases:{},expectedVersion:0})).status,409);
  const out=await (await request('/run',{capability:'auto',instruction:'check workspace health',input:{}})).json();
  assert.equal(out.policyVersion,1);assert.equal(out.verification,'workspace_snapshot');
  assert.equal(readSpecialistPolicy(config,'second-user').version,0);
});

test('an independent audit change rolls a promoted policy back before use, with a durable receipt',async t=>{
  const {dir,config}=await host(t);
  config.specialistEvaluationFile=join(dir,'operator-suite.json');
  const suite=JSON.parse(await readFile(new URL('../runtime/specialists/verification-cases.json',import.meta.url)));
  await writeFile(config.specialistEvaluationFile,JSON.stringify(suite));
  const candidate={'system.diagnose':['workspace health','rare question']};
  assert.equal(evaluateSpecialistPolicy(config,'A',{aliases:candidate,expectedVersion:0}).verdict,'promoted');
  suite.audit.push(['this is a rare question',null]);suite.version++;
  await writeFile(config.specialistEvaluationFile,JSON.stringify(suite));
  const audited=readSpecialistPolicy(config,'A');assert.equal(audited.version,0);assert.equal(audited.recent[0].verdict,'rolled_back');
  assert.equal(audited.recent[0].report.reason,'audit cases');
});
