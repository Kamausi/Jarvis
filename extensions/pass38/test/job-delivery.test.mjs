import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createWorkbench} from '../server.mjs';
import {schedulingView} from '../../../src/job-scheduler.mjs';
import {migrateJournal,recordEvent,readDelivery,acknowledgeDelivery} from '../../../src/job-delivery.mjs';

test('lost replies, separate clients, paged replay, restart and retried creation preserve one execution',async t=>{
 const d=await mkdtemp(path.join(tmpdir(),'delivery-'));t.after(()=>rm(d,{recursive:true,force:true}));
 const file=path.join(d,'jobs.json');let executions=0;
 const readTool={name:'clock',annotations:{readOnlyHint:true},inputSchema:{type:'object'}};
 const config={jobStore:file,secret:'operator-secret',connections:[{id:'time',url:'http://127.0.0.1:5',allowReadOnlyTools:['clock']}],
  adapter:{inspect:async()=>[readTool],execute:async()=>{executions++;return {content:[{type:'text',text:'private-result'}]};}}};
 let host;
 async function open(){host=createWorkbench(config);await new Promise(r=>host.server.listen(0,'127.0.0.1',r));}
 async function req(uri,body){const r=await fetch('http://127.0.0.1:'+host.server.address().port+'/api/jobs'+uri,{method:body?'POST':'GET',
  headers:{Authorization:'Bearer operator-secret','Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return [r.status,await r.json()];}
 await open();t.after(()=>host.close());
 const input={title:'Read time',requestId:'delivery-test-123',steps:[{serverId:'time',toolName:'clock',args:{}}]};
 const [,created]=await req('',input);const id=created.job.id,root='/'+id;
 assert.equal((await req('',input))[1].job.id,id);
 assert.equal((await req('',{...input,title:'Other plan'}))[0],409);
 await req(root+'/start',{});
 for(let i=0;i<100&&(await req(root))[1].job.status!=='completed';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(executions,1);
 const reader=root+'/events?client=desktop-123',phone=root+'/events?client=phone-456';
 const first=(await req(reader+'&limit=2'))[1];
 assert.equal(first.execution,'completed');assert.deepEqual(first.events.map(x=>x.seq),[1,2]);assert.equal(first.acknowledged,0);
 assert.equal((await req(root+'/ack',{client:'desktop-123',through:3}))[0],409);
 assert.deepEqual((await req(reader+'&limit=2'))[1],first);
 assert.equal((await req(root+'/ack',{client:'desktop-123',through:2}))[1].acknowledged,2);
 assert.equal((await req(root+'/ack',{client:'desktop-123',through:1}))[1].acknowledged,2);
 await host.close();await open();
 const resumed=(await req(reader))[1];assert.equal(resumed.events[0].seq,3);
 assert.equal((await req(phone))[1].events[0].seq,1);
 assert.ok(resumed.events.some(x=>x.type==='step_completed'&&x.resultHash&&x.contract));
 assert.doesNotMatch(JSON.stringify(resumed),/private-result/);assert.equal(executions,1);
 assert.equal((await req('',input))[1].job.id,id);
 assert.ok(!('delivery' in (await req(root))[1].job));
 const saved=JSON.parse(await readFile(file,'utf8'));delete saved.jobs[0].delivery;saved.jobs[0].status='running';
 await host.close();await writeFile(file,JSON.stringify(saved));await open();
 const migrated=(await req(reader))[1];assert.equal(migrated.origin,'retained-legacy-events');assert.equal(migrated.events.at(-1).type,'interrupted');
 assert.equal(migrated.execution,'interrupted');assert.equal(executions,1);
});

test('bounded replay explicitly reconciles a stale client and refuses skipped acknowledgments',()=>{
 const job={id:'demo',cursor:0,status:'running',steps:[],events:[]};migrateJournal(job);
 for(let i=0;i<1040;i++)recordEvent(job,{at:new Date(0).toISOString(),type:'progress',stepId:null});
 const first=readDelivery(job,'outside-view',0,12);assert.equal(first.reconcile,true);assert.equal(first.events[0].seq,17);
 assert.deepEqual(first.snapshot,{cursor:0,steps:[]});
 assert.throws(()=>acknowledgeDelivery(job,'outside-view',50));assert.throws(()=>readDelivery(job,'outside-view',50,15));
});

test('tool-aware queue uses observed durations and ages long jobs back to the head',()=>{
 const step=(name,time)=>({serverId:'time',toolName:name,status:'completed',startedAt:new Date(0).toISOString(),finishedAt:new Date(time).toISOString()});
 const waiting=(id,type,at)=>({id,status:'queued',queuedAt:new Date(at).toISOString(),cursor:0,steps:[{serverId:'time',toolName:type}]});
 const all=[{status:'completed',steps:[step('slow',5000),step('fast',80)]},waiting('a','slow',10),waiting('b','fast',20)];
 const report=schedulingView(all,'tool-aware',40);
 assert.deepEqual(report.fifo.map(x=>x.id),['a','b']);assert.deepEqual(report.toolAware.map(x=>x.estimatedMs),[80,5000]);
 assert.equal(schedulingView(all,'tool-aware',30015).toolAware[0].id,'a');
});

test('a changed target revision after approval stops the mutation',async t=>{
 const {JobOrchestrator}=await import('../orchestrator.mjs');
 const dir=await mkdtemp(path.join(tmpdir(),'intent-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 let revision=4,edits=0,reads=0;
 const read={name:'lookup',annotations:{readOnlyHint:true},inputSchema:{type:'object'}},edit={name:'setLabel',inputSchema:{type:'object'}};
 const host=new JobOrchestrator({file:path.join(dir,'jobs.json'),mutations:true,approvalSecret:'approval',
  connections:[{id:'notes',url:'http://127.0.0.1/mcp',allowReadOnlyTools:['lookup']}],
  adapter:{inspect:async()=>[read,edit],execute:async(_,name,args)=>{
   if(name==='lookup'){reads++;assert.deepEqual(args,{ref:'n1'});return {structuredContent:{id:'n1',revision}};}
   edits++;return {content:[]};
  }}});
 t.after(()=>host.close());
 const job=await host.create({title:'Label one note',steps:[{serverId:'notes',toolName:'setLabel',args:{ref:'n1',expectedRevision:4,label:'review'},
  intent:{lookup:'lookup',lookupArgument:'ref',targetArgument:'ref',targetPointer:'/id',revisionArgument:'expectedRevision',revisionPointer:'/revision'}}]});
 await host.start(job.id);
 async function until(state){for(let i=0;i<100;i++){const j=await host.get(job.id);if(j.status===state)return j;await new Promise(r=>setTimeout(r,10));}assert.fail(state);}
 await until('awaiting_approval');revision=5;await host.approve(job.id,'approval');const failed=await until('failed');
 assert.match(failed.error,/Target identity or revision/);assert.equal(edits,0);assert.equal(reads,2);
});
