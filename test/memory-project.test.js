import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {activeProfile,captureNote,initializeMemory,memoryNode,recallNotes,recordSummary,redactNote} from '../src/memory-recall.mjs';
import {evaluateCases,freezeCases,promoteCases,rollbackCases} from '../src/memory-project-evaluation.mjs';

function scenario() {
  const db=new DatabaseSync(':memory:');initializeMemory(db);
  const project='Test', note=(text,supersedes)=>captureNote(db,{project,text,supersedes}).node_id;
  const left=note('Verbatim cedar 471 token.'),right=note('Verbatim quartz 580 token.');
  const summaryA=recordSummary(db,{project,text:'Workspace launch checkpoint',sources:[left]});
  const summaryB=recordSummary(db,{project,text:'Archive replay milestone',sources:[right]});
  // Distractors match the broad topic but have no verified connection to the target.
  const distractA=note('Workspace other 111 long irrelevant '+'.'.repeat(150)),distractB=note('Archive other 222 long irrelevant '+'.'.repeat(150));
  const spec={title:'Real notes selected by owner',sources:[left,right,distractA,distractB],summaries:[summaryA.id,summaryB.id],
    cases:[{id:'dev',split:'development',query:'Workspace launch checkpoint',required:[left],exclude:[distractA]},
      {id:'held',split:'holdout',query:'Archive replay milestone',required:[right],exclude:[distractB]}]};
  return {db,project,note,left,right,spec};
}

test('opt-in cited summaries resolve verbatim evidence, promote only the selected project, and lose access on redaction',()=>{
  const {db,project,note,left,spec}=scenario();
  try {
    assert.throws(()=>freezeCases(db,'Other',spec),/unavailable/);
    const {hash}=freezeCases(db,project,spec);
    const r=evaluateCases(db,project,hash);
    assert.equal(r.eligible,true); assert.equal(r.candidate,'structured-v1');
    assert.deepEqual(r.holdout['structured-v1'].cases[0].sourceIds,[spec.sources[1]]);
    assert.equal(r.development['full-current-context'].count,1);
    assert.equal(JSON.stringify(r).includes('Verbatim cedar'),false);
    assert.equal(promoteCases(db,project,hash).changed,true);
    assert.equal(activeProfile(db,project).profile,'structured-v1');assert.equal(activeProfile(db,'Foreign').profile,'recent-v1');
    assert.equal(recallNotes(db,{project,query:'launch'})[0].text,'Verbatim cedar 471 token.');
    assert.equal(rollbackCases(db,project).changed,true);
    assert.equal(activeProfile(db,project).profile,'recent-v1');
    note('New source for cedar 472',left);
    assert.equal(evaluateCases(db,project,hash).stale,true);
    assert.equal(promoteCases(db,project,hash).changed,false);
    assert.deepEqual(recallNotes(db,{project,query:'launch'},'structured-v1'),[]);
    assert.throws(()=>redactNote(db,{project:'Elsewhere',source:left}),/not found/);
    const redacted=redactNote(db,{project,source:left});
    assert.equal(redacted.summariesRemoved,1); assert.equal(redacted.casebooksRemoved,1);
    assert.throws(()=>evaluateCases(db,project,hash),/unavailable/);
    assert.equal(memoryNode(db,left).redacted,true);assert.equal(memoryNode(db,left).text,'');
    assert.ok(memoryNode(db,left).superseded_by);
    assert.equal(redactNote(db,{project,source:left}).redacted,false);
  } finally {db.close();}
});

test('historical case sees exactly the chosen source prefix and cannot use later summary text; persisted hash changes with labels',()=>{
  const {db,project,note,left,right,spec}=scenario();
  try {
    const correction=note('Revised cedar 472 token.',left);
    assert.throws(()=>freezeCases(db,project,spec),/correction/);
    spec.sources.push(correction);
    spec.cases=[{id:'old',split:'development',query:'cedar',required:[left],asOfNote:left},
      {id:'new',split:'holdout',query:'Revised cedar',required:[correction],exclude:[left]},
      {id:'future-summary',split:'development',query:'launch',asOfNote:right,required:[]}];
    const {hash}=freezeCases(db,project,spec);
    const scores=evaluateCases(db,project,hash);
    assert.equal(scores.development['ranked-three-v1'].cases.find(c=>c.id==='old').pass,true);
    assert.equal(scores.development['structured-v1'].cases.find(c=>c.id==='future-summary').pass,true);
    assert.equal(scores.holdout['recent-v1'].cases[0].pass,true);
    const noBudget=structuredClone(spec);
    noBudget.cases[0].maxBytes=2;
    const second=freezeCases(db,project,noBudget);
    assert.notEqual(second.hash,hash);
    const r=evaluateCases(db,project,second.hash);
    assert.equal(r.development['ranked-three-v1'].cases.find(c=>c.id==='old').overBudget,true);
    assert.equal(r.eligible,false);
    spec.cases[1].query='CEDAR';
    assert.throws(()=>freezeCases(db,project,spec),/both sides/);
  }finally{db.close();}
});

import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createJarvisServer} from '../src/server.js';

test('real authenticated HTTP isolates app-scoped preferences and unfinished work, preserves timed history and serves CLI-frozen cases',async t=>{
  const folder=await mkdtemp(path.join(tmpdir(),'jarvis-project-eval-'));
  const root=path.resolve(import.meta.dirname,'..'),token='local-test-only';
  const app=createJarvisServer({config:{rootDir:root,dataDir:folder,authMode:'development',devToken:token}});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{ app.closeAllConnections();await new Promise(resolve=>app.close(resolve));await rm(folder,{recursive:true,force:true}); });
  async function api(action,body,auth=true) {
    const r=await fetch('http://127.0.0.1:'+app.address().port+'/api/memory/'+action,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
    return {status:r.status,body:await r.json()};
  }
  const project='Atlas',scope={project,app:'Dashboard',scope:'visuals'},query={...scope,kind:'preference'};
  assert.equal((await api('context/query',query,false)).status,401);
  const old=(await api('capture',{project,text:'Use emerald on this dashboard.'})).body.node_id;
  const pref={...query,slot:'accent',confidence:1,state:'active',source:old};
  const seed=await api('context/bind',pref);assert.equal(seed.status,201);
  assert.equal((await api('context/bind',pref)).status,409);
  assert.deepEqual((await api('context/query',{...query,scope:'audio'})).body.items,[]);
  assert.deepEqual((await api('context/query',{...query,app:'Other'})).body.items,[]);
  const first=(await api('context/query',query)).body.items[0];assert.equal(first.source,old);assert.equal(first.confidence,1);
  const newer=(await api('capture',{project,text:'Use teal on this dashboard.',supersedes:old})).body.node_id;
  assert.deepEqual((await api('context/query',query)).body.items,[]);
  const fix=await api('context/bind',{...pref,source:newer,previousRevision:seed.body.revision});
  assert.equal(fix.status,201);
  const task={...scope,kind:'task',slot:'fix-view',source:newer,state:'open'};
  const open=await api('context/bind',task);assert.equal(open.status,201);
  assert.equal((await api('context/query',{...scope,kind:'task'})).body.items.length,1);
  await api('context/bind',{...task,state:'done',previousRevision:open.body.revision});
  assert.deepEqual((await api('context/query',{...scope,kind:'task'})).body.items,[]);
  const history=(await api('context/history',{...scope,limit:2})).body;
  assert.equal(history.events.length,2);assert.ok(history.next);
  assert.deepEqual((await api('context/history',{...scope,after:history.next})).body.events.map(e=>e.state),['open','done']);
  const file=path.join(folder,'spec.json');
  await writeFile(file,JSON.stringify({title:'Atlas values',sources:[old,newer],cases:[
    {id:'dev',split:'development',query:'emerald dashboard',required:[old],asOfNote:old},
    {id:'held',split:'holdout',query:'teal dashboard',required:[newer]}]}));
  const cli=(command,...args)=>JSON.parse(execFileSync(process.execPath,[path.join(root,'scripts/memory-project.mjs'),command,'--project',project,'--data-dir',folder,...args],{encoding:'utf8'}));
  const book=cli('freeze','--file',file);assert.equal(book.selected,2);
  assert.equal(cli('evaluate','--hash',book.hash).holdout['recent-v1'].passed,1);
  assert.equal((await api('redact',{project,source:newer})).body.casebooksRemoved,1);
  assert.deepEqual((await api('context/query',query)).body.items,[]);
  assert.equal(cli('list').suites.length,0);
  assert.equal((await api('context/history',scope)).body.events.find(e=>e.source===newer).redacted,true);
});

import http from 'node:http';
import {indexNote,forgetVector,searchVectors} from '../src/memory-vectors.mjs';
import {transaction} from '../src/memory-recall.mjs';
test('opted-in vectors use the private companion and exact revision; forget during encoding rejects a late vector',async t=>{
  const db=new DatabaseSync(':memory:'); initializeMemory(db);
  const requests=[]; let intercept,revision='a'.repeat(40);
  const controller=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);
    const text=Buffer.concat(chunks).toString();requests.push({text,role:req.headers['x-jarvis-embedding-role']});
    if(intercept) {const one=intercept;intercept=null;await one();}
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({model:'test/encoder',revision,dimensions:2,embedding:/reef|ocean|tide/.test(text)?[1,0]:[0,1]}));
  });
  await new Promise(resolve=>controller.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{db.close();controller.closeAllConnections();await new Promise(resolve=>controller.close(resolve));});
  const config={evidenceUrl:'http://127.0.0.1:'+controller.address().port,evidenceModel:'test/encoder',evidenceDimensions:2};
  const project='Atlas',note=text=>captureNote(db,{project,text}).node_id, first=note('reef aquifer'),other=note('harvest meadow');
  const body=source=>({project,source,consent:'index-selected-note'});
  const find=(overrides={})=>searchVectors(db,config,{project,query:'ocean tide',mode:'hybrid',consent:'embed-query',...overrides},recallNotes);
  await assert.rejects(indexNote(db,config,{project,source:first},transaction),/Authorize/);
  assert.deepEqual((await find()).memories,[]);assert.equal(requests.length,0);
  await indexNote(db,config,body(first),transaction);await indexNote(db,config,body(other),transaction);
  assert.deepEqual((await find({project:'Elsewhere'})).memories,[]);
  const scored=await find();assert.deepEqual(scored.memories.map(m=>m.node_id),[first]);assert.equal(scored.memories[0].text,'reef aquifer');
  assert.equal(requests.at(-1).role,'query');assert.equal(requests[0].role,'document');
  revision='b'.repeat(40);assert.deepEqual((await find()).memories,[]);
  revision='a'.repeat(40);
  let release,entered;const gate=new Promise(resolve=>release=resolve),start=new Promise(resolve=>entered=resolve);
  intercept=async()=>{entered();await gate;};
  const pending=indexNote(db,config,body(first),transaction);await start;
  assert.equal(forgetVector(db,{project,source:first},transaction).removed,true);release();
  await assert.rejects(pending,/changed during encoding/);
  captureNote(db,{project,text:'New meadow tasks',supersedes:other});
  const before=requests.length;
  assert.deepEqual((await find()).memories,[]);assert.equal(requests.length,before);
});
