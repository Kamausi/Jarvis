import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {createJarvisServer} from '../src/server.js';
import {ConversationHost} from '../src/conversation-host.mjs';
import {openMemory,captureNote} from '../src/memory-recall.mjs';

const owner='memory-test-owner',agent='intake-test-credential-12345678900987654321';
const session='session_12345678',turn='turn_12345678901',project='Budget';
async function environment(t) {
  const dataDir=await mkdtemp(join(tmpdir(),'memory-firewall-'));
  const config={dataDir,authMode:'development',devToken:owner,provider:'auto',memoryIntake:{token:agent,uid:'local-dev',project},port:0};
  const server=createJarvisServer({config});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const host=new ConversationHost(config,async()=>({reply:'Choose a blue theme.',usage:{}}));
  t.after(async()=>{host.close();await new Promise(ok=>server.close(ok));await rm(dataDir,{recursive:true,force:true});});
  async function call(path,body,token=owner,method=body===undefined?'GET':'POST') {
    const res=await fetch(origin+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:res.status,value:await res.json()};
  }
  async function recorded(uid='local-dev',text='I use the ivory theme.') {
    host.open(uid,{id:session,title:'Design review'});
    host.start(uid,session,{id:turn,message:text});
    while(host.read(uid,session,0).turns[0].state==='running')await wait(3);
  }
  const proposals='/api/memory/proposals',projectURL='?project='+project;
  const read=async text=>(await call('/api/memory/recall',{project,query:text})).value.memories;
  const submit=(source_type,statement,extra={})=>call(proposals,{project_scope:project,topic:'theme',operation:'write',source_type,statement,source_id:session+'/'+turn,...extra});
  const review=(id,decision,extra={})=>call(proposals+'/'+id,{project_scope:project,decision,...extra});
  return {config,call,host,recorded,proposals,projectURL,read,submit,review};
}

test('source-backed write, assistant quarantine, unsupported rejection, conflict and atomic supersession through authenticated HTTP',async t=>{
  const {call,recorded,proposals,projectURL,read,submit,review}=await environment(t);
  await recorded();
  const proposed=(await submit('user_statement','I use the ivory theme.')).value;
  assert.equal(proposed.status,'pending_review');assert.equal((await read('ivory')).length,0);
  const wrong=await submit('user_statement','Choose a blue theme.');
  assert.equal(wrong.value.status,'rejected');
  const details=await call(proposals+'/'+wrong.value.id+projectURL);
  assert.equal(details.value.evidence,'I use the ivory theme.');
  assert.equal((await review(wrong.value.id,'approve')).status,409);
  const accepted=(await review(proposed.id,'approve')).value;
  assert.equal((await review(proposed.id,'approve')).value.node_id,accepted.node_id);
  assert.equal((await read('ivory'))[0].node_id,accepted.node_id);
  const captured=(await call('/api/memory/nodes/'+accepted.node_id)).value;
  assert.equal(captured.provenance.source_type,'user_statement');assert.equal(captured.provenance.verification_status,'verified_source');
  const conflict=(await submit('assistant_proposal','Choose a blue theme.')).value;
  assert.equal(conflict.status,'conflict');assert.equal((await review(conflict.id,'confirm',{confirmation:conflict.statement})).status,409);
  const update=(await submit('assistant_proposal','Choose a blue theme.',{operation:'update',supersedes:accepted.node_id})).value;
  assert.equal(update.status,'quarantined');assert.equal((await review(update.id,'approve')).status,409);
  assert.equal((await review(update.id,'confirm',{confirmation:'yes'})).status,409);
  assert.equal((await read('blue')).length,0);
  const replace=(await review(update.id,'confirm',{confirmation:update.statement})).value;
  assert.equal(replace.verification_status,'owner_confirmed');
  assert.equal((await read('ivory')).length,0);
  assert.equal((await call('/api/memory/nodes/'+accepted.node_id)).value.superseded_by,replace.node_id);
  assert.equal((await read('blue'))[0].node_id,replace.node_id);
  assert.equal((await call(proposals+'/'+replace.id+'?project=Other')).status,404);
  assert.equal((await call('/api/memory/capture',{text:'Wrong',project,source_type:'assistant_proposal'})).status,400);
  assert.equal((await call('/api/memory/capture',{text:'Wrong',project,role:'assistant'})).status,400);
  assert.equal((await call('/api/memory/export')).value.notes.length,2);
  const list=await call(proposals+projectURL+'&group=history');
  assert.equal(list.value.items.length,3);
  await call('/api/memory/redact',{project,source:replace.node_id});
  assert.equal((await call(proposals+'/'+replace.id+projectURL)).value.statement,'');
  assert.equal((await call(proposals+'/'+replace.id+projectURL)).value.evidence,null);
});

test('submit-only external credentials cannot read, self-approve, claim another speaker, change project, or override a reviewed topic',async t=>{
  const {call,proposals,projectURL,read,review}=await environment(t);
  const path='/api/memory/intake',external={operation:'write',topic:'rendering',statement:'Prefer teal.',source_type:'external_report',source_id:'design-handoff/15',external_evidence:'Prefer teal.'};
  assert.equal((await call(path,external,owner)).status,401);
  assert.equal((await call(path,{...external,source_type:'user_statement'},agent)).status,403);
  assert.equal((await call(path,{...external,project_scope:'Alien'},agent)).status,403);
  const received=await call(path,external,agent);
  assert.equal(received.status,202);assert.deepEqual(Object.keys(received.value).sort(),['id','received']);
  assert.equal((await call(path,external,agent)).value.id,received.value.id);
  assert.equal((await call(proposals+projectURL,undefined,agent)).status,401);
  assert.equal((await call(proposals+'/'+received.value.id,{project_scope:project,decision:'confirm',confirmation:'Prefer teal.'},agent)).status,401);
  assert.equal((await call('/api/memory/capture',{text:'Spoofed role',project},agent)).status,401);
  const detail=await call(proposals+'/'+received.value.id+projectURL);
  assert.equal(detail.value.status,'quarantined');assert.equal(detail.value.evidence,external.statement);assert.equal((await read('teal')).length,0);
  const direct=await call('/api/memory/capture',{text:'No color preference.',project,topic:'rendering'});
  assert.equal(direct.status,201);
  assert.equal((await review(received.value.id,'confirm',{confirmation:external.statement})).status,409);
  assert.equal((await review(received.value.id,'reject')).value.status,'rejected');
  assert.equal((await call(proposals+'/'+received.value.id+projectURL,undefined,owner,'DELETE')).status,200);
  assert.equal((await read('teal')).length,0);
});

test('ownership, source revalidation, correction lineage and truthful tool result are enforced at write time',async t=>{
  const {config,call,host,recorded,submit,review,read}=await environment(t);
  await recorded('other-person','I own the cobalt key.');
  assert.equal((await submit('user_statement','I own the cobalt key.')).status,404);
  await recorded();
  const proposed=(await submit('user_statement','I use the ivory theme.')).value;
  host.setState('local-dev',session,'removed');
  assert.equal((await review(proposed.id,'approve')).status,404);
  assert.equal((await read('ivory')).length,0);
  const foreign=openMemory(config.dataDir,'other-person');
  const prior=captureNote(foreign,{text:'Hidden',project});foreign.close();
  const r=(await call('/api/decide/route',{text:'count my tasks',privacy:'private',action:'read'})).value;
  assert.equal((await submit('tool_result','unknown',{source_id:r.id})).status,404);
  const done=(await call('/api/decide/receipts/'+r.id+'/read',{})).value;
  const statement=JSON.stringify(done.counts);
  const stale=(await submit('tool_result',statement,{source_id:r.id,operation:'update',supersedes:prior.node_id})).value;
  assert.equal(stale.status,'conflict');
  const report=(await submit('tool_result',statement,{source_id:r.id,topic:'task counts'})).value;
  assert.equal(report.status,'pending_review');
  assert.equal((await review(report.id,'approve')).value.verification_status,'verified_source');
});
