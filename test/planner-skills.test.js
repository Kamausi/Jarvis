import test from 'node:test';
import assert from 'node:assert/strict';
import {PlannerSkills,readSkillRegistry} from '../src/planner-skills.mjs';

const allTools=['get_info','get_status','get_note','get_project','get_task','get_document','get_time'];
const request={goal:'Read the note',toolNames:allTools,model:'example'};
test('versioned skills select whole dependency groups, reuse model-specific text and skip unavailable tools',()=>{
  const loader=new PlannerSkills();
  const first=loader.resolve(request),next=loader.resolve({...request,goal:'Find my notes'});
  assert.deepEqual(first.receipt.skills,['read-scope@1','note-read@1']);
  assert.equal(next.text,first.text);assert.equal(next.receipt.assembledFromCache,true);
  assert.equal(loader.resolve({...request,model:'second'}).receipt.assembledFromCache,false);
  assert.notEqual(loader.resolve({...request,model:'second'}).receipt.digest,first.receipt.digest);
  assert.equal(loader.resolve({...request,toolNames:['get_time']}).text,'');
  assert.ok(loader.resolve({...request,mode:'full'}).receipt.bytes>first.receipt.bytes);
  assert.equal(loader.resolve({...request,mode:'off'}).receipt.bytes,0);
  const sameSetA=loader.resolve({...request,goal:'project projects note'});
  const sameSetB=loader.resolve({...request,goal:'notes note project'});
  assert.equal(sameSetA.text,sameSetB.text);assert.equal(sameSetB.receipt.assembledFromCache,true);
  const r=readSkillRegistry();r.skills[0].text+=' Edited guidance.';const revised=new PlannerSkills(r);
  assert.notEqual(first.receipt.digest,revised.resolve(request).receipt.digest);
});
test('missing revisions, cycles, conflicting revisions and over-budget dependency groups cannot leak partial guidance',()=>{
  const create=(id,requires=[],version=1)=>({id,version,requires,text:id,terms:['note'],tools:[]});
  for(const list of [[create('one',['missing@1'])],[create('one',['two@1']),create('two',['one@1'])]]){
    assert.throws(()=>new PlannerSkills({format:1,active:['one@1'],skills:list}),/missing or cyclic/);
  }
  const a=create('a',['base@1']),b=create('b',['base@2']),base=create('base'),base2=create('base',[],2);
  let loader=new PlannerSkills({format:1,active:['a@1','b@1'],skills:[a,b,base,base2]});
  assert.deepEqual(loader.resolve(request).receipt.skipped,['b@1']);
  a.text='x'.repeat(4096);base.text='y'.repeat(4096);
  loader=new PlannerSkills({format:1,active:['a@1'],skills:[a,base]});
  assert.equal(loader.resolve(request).text,'');
});

test('skill baseline compares the same six draft goals over actual loopback HTTP and preserves upstream cache evidence',async t=>{
  const {createServer}=await import('node:http');
  const {benchmarkPlannerSkills}=await import('../scripts/benchmark-planner-skills.mjs');
  const seen=new Set();
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));assert.equal(body.cache_prompt,true);
    const prefix=body.messages[0].content,goal=JSON.parse(body.messages[1].content).goal;
    const cached=seen.has(prefix)?25:0;seen.add(prefix);
    const project=goal.includes('project')?'get_project':goal.includes('document')?'get_document':goal.includes('task')?'get_task':
      goal.includes('readiness')?'get_status':goal.includes('time in')?'get_time':'get_note';
    const id=goal.match(/ID (\d+)/);
    const args=id?{id:Number(id[1])}:project==='get_time'?{zone:'America/Toronto'}:{};
    const plan={title:'Fixture',steps:[{id:'read',toolName:project,args}]};
    res.end(JSON.stringify({model:'fixture',choices:[{message:{content:JSON.stringify(plan)}}],
      usage:{prompt_tokens:100,prompt_tokens_details:{cached_tokens:cached}}}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const result=await benchmarkPlannerSkills([],{JARVIS_WORKFLOW_PLANNER_URL:'http://127.0.0.1:'+server.address().port,
    JARVIS_WORKFLOW_PLANNER_MODEL:'fixture',JARVIS_PLANNER_LLAMA_CACHE:'1'});
  assert.deepEqual(result.summary.map(row=>row.accepted),[6,6,6]);
  assert.ok(result.rows.some(row=>row.cachedPromptTokens===25));assert.ok(result.rows.some(row=>row.cachedPromptTokens===0));
  assert.ok(result.rows.every(row=>row.promptTokens===100));
  const offline=await benchmarkPlannerSkills(['--context-only'],{});assert.deepEqual(offline.summary.map(row=>row.accepted),[null,null,null]);
});
