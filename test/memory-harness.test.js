import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { evaluateMemory } from '../src/memory-harness.mjs';
import { openMemory, captureNote } from '../src/memory-recall.mjs';
import { createJarvisServer } from '../src/server.js';

const root = path.resolve(import.meta.dirname,'..');

test('candidate selection uses development cases only; an unexpected held-out answer blocks promotion', async () => {
  const raw = await readFile(path.join(root,'runtime/memory/recall-cases.v1.json'),'utf8');
  const good = evaluateMemory('recent-v1');
  assert.equal(good.candidate,'ranked-three-v1');
  assert.equal(good.eligible,true);
  assert.equal(good.holdout.candidate.passed,good.holdout.candidate.count);
  assert.ok(good.holdout.candidate.contextBytes <= good.holdout.baseline.contextBytes);
  const altered = JSON.parse(raw);
  altered.cases.find(c=>c.id==='recovery').required=['unobserved'];
  const rejected = evaluateMemory('recent-v1',JSON.stringify(altered));
  assert.equal(rejected.candidate,good.candidate);
  assert.deepEqual(rejected.development,good.development);
  assert.equal(rejected.eligible,false);
});

test('authenticated recall uses CLI-promoted profiles on the running server and restores the original order on rollback', async t => {
  const dir = await mkdtemp(path.join(tmpdir(),'jarvis-memory-'));
  const app = createJarvisServer({config:{rootDir:root,dataDir:dir,authMode:'development',devToken:'test-private-memory'}});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    app.closeAllConnections();
    await new Promise(resolve=>app.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  async function request(route,body,auth=true) {
    const response=await fetch('http://127.0.0.1:'+app.address().port+'/api/memory/'+route,{
      method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer test-private-memory'}:{})},
      body:body===undefined?undefined:JSON.stringify(body)
    });
    return {status:response.status,data:await response.json()};
  }
  const cli = command => JSON.parse(execFileSync(process.execPath,[path.join(root,'scripts/memory-harness.mjs'),command,'--data-dir',dir],{encoding:'utf8'}));
  assert.equal((await request('status',undefined,false)).status,401);
  assert.equal((await request('capture',{text:'please index without auth'},false)).status,401);
  const main = (await request('capture',{project:'JARVIS',text:'The iPhone Safari dashboard has a dedicated startup recovery panel.'})).data;
  await request('capture',{project:'JARVIS',text:'Dashboard telemetry reports the active model.'});
  const query={project:'JARVIS',query:'iPhone Safari dashboard startup',limit:3};
  const initial=(await request('recall',query)).data;
  assert.equal(initial.profile,'recent-v1');
  assert.notEqual(initial.memories[0].node_id,main.node_id);
  const proposed=cli('evaluate');
  assert.ok(proposed.eligible);
  assert.ok(!JSON.stringify(proposed).includes(main.node_id));
  assert.equal((await request('status')).data.profile.revision,1);
  assert.equal(cli('promote').changed,true);
  const promoted=(await request('recall',query)).data;
  assert.equal(promoted.profile,'ranked-three-v1');
  assert.equal(promoted.memories[0].node_id,main.node_id);
  assert.equal(cli('promote').changed,false);
  assert.equal(cli('rollback').changed,true);
  const restored=(await request('recall',query)).data;
  assert.equal(restored.profile,'recent-v1');assert.deepEqual(restored.memories,initial.memories);
  assert.equal(cli('status').history.length,3);

  const wrongProject=await request('capture',{project:'Other',text:'Unrelated',supersedes:main.node_id});
  assert.equal(wrongProject.status,404);
  const newer=await request('capture',{project:'JARVIS',text:'Use Safari to view the current dashboard.',supersedes:main.node_id});
  assert.equal(newer.status,201);
  assert.equal((await request('capture',{project:'JARVIS',text:'Another override',supersedes:main.node_id})).status,409);
  assert.equal((await request('nodes/'+main.node_id)).data.superseded_by,newer.data.node_id);
  assert.deepEqual((await request('recall',{project:'Other',query:'Safari'})).data.memories,[]);
  assert.equal((await request('recall',query)).data.memories.some(x=>x.node_id===main.node_id),false);
  assert.equal((await request('export')).data.notes.length,3);

  const other=openMemory(dir,'second-user');
  let foreign;
  try {foreign=captureNote(other,{project:'JARVIS',text:'Private remote colleague report.'});}finally{other.close();}
  assert.equal((await request('nodes/'+foreign.node_id)).status,404);
  assert.deepEqual((await request('recall',{query:'colleague'})).data.memories,[]);
  assert.equal((await request('recall',{query:' ',limit:5})).status,400);
  assert.equal((await request('recall',{query:'dashboard',limit:-1})).status,400);
});
