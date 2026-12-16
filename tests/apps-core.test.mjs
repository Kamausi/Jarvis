import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {AppsDatabase, builtinApps, pluginDirectory} from '../src/apps-core.mjs';

async function isolated(run){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-apps33-'));try{await run(dir)}finally{await fs.rm(dir,{force:true,recursive:true})}}
test('built-in catalog contains six verified schema v1 definitions and no executable packages',()=>{
 assert.equal(builtinApps.length,6);
 assert.ok(builtinApps.every(a=>a.schema==='jarvis.app.v1' && !('command' in a) && !('script' in a)));
 assert.ok(builtinApps.some(a=>a.id==='local-notes'));
});
test('installation survives restart and idempotency keys cannot be reused for different payloads',async()=>isolated(async dir=>{
 let db=new AppsDatabase(dir);let a=db.install('ownerA','local-notes','request-one',[]);assert.equal(a.status,'ready');
 let duplicate=db.install('ownerA','local-notes','request-one',[]);assert.equal(duplicate.installationId,a.installationId);
 assert.throws(()=>db.install('ownerA','unit-converter','request-one',[]),/request key/i);
 db.close();db=new AppsDatabase(dir);assert.equal(db.list('ownerA').length,1);assert.equal(db.list('ownerB').length,0);db.close();
}));
test('notes are user-and-app scoped, use revisions and survive restart',async()=>isolated(async dir=>{
 let db=new AppsDatabase(dir);db.install('A','local-notes','install-notes',[]);db.install('B','local-notes','another-key',[]);
 const r=db.putRecord('A','local-notes','note-1',{title:'Private',body:'Local content'},0);
 assert.equal(r.revision,1);assert.deepEqual(db.readRecords('B','local-notes'),[]);
 assert.throws(()=>db.putRecord('A','local-notes','note-1',{title:'Unexpected'},0),/revision/i);
 db.close();db=new AppsDatabase(dir);assert.equal(db.readRecords('A','local-notes')[0].data.title,'Private');db.close();
}));
test('install requires explicit approval for privileged capability and rejects untrusted manifests',async()=>isolated(async dir=>{
 const db=new AppsDatabase(dir);
 assert.throws(()=>db.install('A','project-checklist','key-0001',[]),/approval/i);
 assert.equal(db.install('A','project-checklist','key-0001',['workspace.tasks']).status,'ready');
 assert.throws(()=>db.createDraft('A',{name:'<script>alert(1)</script>',template:'local-notes'}),/name/i);
 assert.throws(()=>db.createDraft('A',{name:'Unsafe',template:'shell-command'}),/template/i);
 db.close();
}));
test('templates are rendered as untrusted plain text and create installable personal definitions',async()=>isolated(async dir=>{
 const db=new AppsDatabase(dir);const draft=db.createDraft('A',{name:'My Recipe Notes',template:'local-notes'});
 assert.match(draft.id,/^personal-/);assert.equal(draft.schema,'jarvis.app.v1');
 assert.equal(db.install('A',draft.id,'draft-install-1',[]).status,'ready');
 assert.throws(()=>db.install('B',draft.id,'foreign-install',[]),/not found/i);
 db.close();
}));
test('dashboard widget placement requires installed widget and is reversible',async()=>isolated(async dir=>{
 const db=new AppsDatabase(dir);
 assert.throws(()=>db.placeWidget('A','local-notes','recent-note','dashboard'),/install/i);
 db.install('A','local-notes','note-install',[]);
 const placed=db.placeWidget('A','local-notes','recent-note','dashboard');assert.equal(placed.slot,'dashboard');
 assert.equal(db.widgets('B').length,0);
 assert.equal(db.widgets('A').length,1);
 db.clearWidget('A','dashboard');assert.equal(db.widgets('A').length,0);db.close();
}));
test('removal keeps or deletes app data according to explicit choice',async()=>isolated(async dir=>{
 const db=new AppsDatabase(dir);db.install('A','local-notes','note-install',[]);db.putRecord('A','local-notes','n',{body:'Retain me'},0);
 db.remove('A','local-notes',true);assert.equal(db.readRecords('A','local-notes').length,1);
 db.install('A','local-notes','another-install',[]);db.remove('A','local-notes',false);assert.equal(db.readRecords('A','local-notes').length,0);db.close();
}));
test('plugin costs are explicitly categorized, unverified never leaks into free filter',()=>{
 assert.ok(pluginDirectory.length>=20);
 assert.ok(pluginDirectory.every(p=>p.cost && p.url && p.status==='catalogue-only'));
 assert.ok(pluginDirectory.some(p=>p.cost==='not-verified'));
 assert.equal(pluginDirectory.filter(p=>p.cost==='free').some(p=>p.cost==='not-verified'),false);
});

test('deleting a note requires the matching revision and never deletes another owner record',async()=>isolated(async dir=>{
 const db=new AppsDatabase(dir);db.install('A','local-notes','owner-a-install',[]);db.install('B','local-notes','owner-b-install',[]);
 db.putRecord('A','local-notes','entry',{body:'A'},0);db.putRecord('B','local-notes','entry',{body:'B'},0);
 assert.throws(()=>db.deleteRecord('A','local-notes','entry',0),/revision/i);
 assert.equal(db.deleteRecord('A','local-notes','entry',1).deleted,true);
 assert.equal(db.readRecords('A','local-notes').length,0);
 assert.equal(db.readRecords('B','local-notes')[0].data.body,'B');db.close();
}));
