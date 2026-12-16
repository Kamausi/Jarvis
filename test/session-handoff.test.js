import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createJarvisServer,readConfig } from '../src/server.js';
import { ConversationHost } from '../src/conversation-host.mjs';
import { handoffProfiles } from '../src/session-handoff.mjs';
import { benchmarkPrefix } from '../scripts/benchmark-session-prefix.mjs';

const profile=Object.fromEntries(['weights','tokenizer','runtime','template','context'].map((k,i)=>[k,String(i+1).repeat(64)]));
const session='crossreplay-fixture';
async function listen(server) {
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  return 'http://127.0.0.1:'+server.address().port;
}
async function stop(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
async function fixture(t,model,cacheMetric) {
  const posts=[];let unavailable=false;
  const server=createServer(async(req,res)=>{
    if(req.url==='/health' || req.url==='/v1/models'){
      res.writeHead(200,{'Content-Type':'application/json'});
      return res.end(JSON.stringify(req.url==='/health'?{status:'ok'}:{data:[{id:model}]}));
    }
    const parts=[];for await (const part of req) parts.push(part);
    const body=JSON.parse(Buffer.concat(parts));posts.push(body);
    assert.equal(req.url,'/v1/chat/completions');
    if(unavailable){res.writeHead(503);return res.end();}
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const usage={prompt_tokens:30,completion_tokens:1};
    if(cacheMetric) usage.prompt_tokens_details={cached_tokens:body.cache_prompt===true?12:0};
    res.end('data: '+JSON.stringify({choices:[{delta:{content:'Reply from '+model},finish_reason:'stop'}],usage})+'\n\ndata: [DONE]\n\n');
  });
  const origin=await listen(server);t.after(()=>stop(server));
  return {origin,posts,offline:()=>{unavailable=true;}};
}
test('authenticated model handoffs pin the actual generation endpoint and preserve history across a changed model',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'jarvis-transfer-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const a=await fixture(t,'bonsai',true),b=await fixture(t,'qwen',false);
  const routes=[{id:'desk',provider:'llamacpp',model:'bonsai',origin:a.origin},
    {id:'mobile',provider:'llamacpp',model:'qwen',origin:b.origin}];
  const server=createJarvisServer({env:{},config:{provider:'router',inferenceRoutes:routes,handoffProfiles:{desk:profile,mobile:{...profile,weights:'f'.repeat(64)}},devToken:'fixture',dataDir:dir}});
  const base=await listen(server);t.after(()=>stop(server));
  const call=async(method,suffix,body,auth=true)=>{
    const response=await fetch(base+'/api/sessions'+suffix,{method,headers:{'content-type':'application/json',...(auth?{authorization:'Bearer fixture'}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:await response.json()};
  };
  assert.equal((await call('POST','',{id:session,title:'Routed session'})).status,200);
  const endpoint='/'+session;
  assert.equal((await call('POST',endpoint+'/handoff',{target:'desk'},false)).status,401);
  const turn=async(message)=>{
    const seq=(await call('POST',endpoint+'/turns',{id:'turn-'+crypto.randomUUID(),message})).body.seq;
    for(let i=0;i<150;i++){
      const r=(await call('GET',endpoint)).body.turns.find(v=>v.seq===seq);
      if(r?.state==='completed')return r;
      if(r?.state==='failed')throw Error(r.error);
      await pause(10);
    }
    throw Error('Turn timed out');
  };
  const transfer=async(target,policy)=>{
    const ticket=(await call('POST',endpoint+'/handoff',{target})).body;
    assert.equal(ticket.policy,policy);assert.equal(ticket.session,session);assert.match(ticket.historyHash,/^[a-f0-9]{64}$/);
    assert.equal((await call('POST',endpoint+'/handoff-apply',{ticketId:ticket.id})).status,200);
    assert.equal((await call('POST',endpoint+'/handoff-apply',{ticketId:ticket.id})).status,409);
  };
  const first=await turn('Use code cobalt.');
  assert.equal(first.usage.handoff.route,'desk');assert.equal(a.posts[0].cache_prompt,undefined);
  await transfer('desk','llama-prefix');
  const same=await turn('What color?');assert.equal(a.posts[1].cache_prompt,true);
  assert.equal(same.cache.reportedCachedPromptTokens,12);assert.equal(same.usage.handoff.mode,'llama-prefix');
  await transfer('mobile','text-rebuild');
  const changed=await turn('Continue on the new model.');
  assert.equal(a.posts.length,2);assert.equal(b.posts[0].cache_prompt,false);
  assert.deepEqual(b.posts[0].messages.slice(1).map(m=>m.content),['Use code cobalt.','Reply from bonsai','What color?','Reply from bonsai','Continue on the new model.']);
  assert.equal(changed.usage.model,'qwen');assert.equal(changed.cache.reportedCachedPromptTokens,null);
  assert.ok(Number.isSafeInteger(changed.usage.firstTokenMs));
  assert.equal((await call('POST',endpoint+'/handoff',{target:'http://elsewhere'})).status,400);
  const stale=(await call('POST',endpoint+'/handoff',{target:'desk'})).body;
  await turn('This invalidates a pending ticket');
  assert.equal((await call('POST',endpoint+'/handoff-apply',{ticketId:stale.id})).status,409);
  b.offline();
  const failed=await call('POST',endpoint+'/turns',{id:'missing-route-turn',message:'Must stay on mobile.'});
  assert.equal(failed.status,202);
  for(let i=0;i<200;i++){
    const last=(await call('GET',endpoint)).body.turns.at(-1);if(last.state==='failed')break;await pause(10);
  }
  assert.equal((await call('GET',endpoint)).body.turns.at(-1).state,'failed');
  assert.equal(a.posts.length,2);
  await call('POST',endpoint+'/suspend',{});
  assert.equal((await call('POST',endpoint+'/handoff',{target:'desk'})).status,409);
  const report=await benchmarkPrefix({origin:a.origin,model:'bonsai',rounds:2});
  assert.deepEqual(report.samples.map(r=>r.mode),['text-rebuild','llama-prefix','llama-prefix','text-rebuild']);
  assert.equal(report.modes[1].reportedCacheHits,2);
});

test('tickets are scoped, expiring and bound to profile changes; private-network routing needs affirmative consent',async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'jarvis-transfer-state-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const config=readConfig({}, {dataDir,provider:'router',inferenceRoutes:[{id:'desk',provider:'llamacpp',model:'a',origin:'http://192.168.1.15:8080'}],handoffProfiles:{desk:profile}});
  const host=new ConversationHost(config,()=>{throw Error('unexpected generation');});t.after(()=>host.close());
  for(const uid of ['alice','bob'])host.open(uid,{id:session,title:'Session'});
  assert.throws(()=>host.changeHandoff('alice',session,'handoff',{target:'desk'}),e=>e.status===403);
  const prepare=()=>host.changeHandoff('alice',session,'handoff',{target:'desk',allowLan:true});
  const apply=(u,id)=>host.changeHandoff(u,session,'handoff-apply',{ticketId:id});
  const t1=prepare();assert.throws(()=>apply('bob',t1.id),e=>e.status===409);
  host.db.prepare('UPDATE session_handoff SET ticket=? WHERE uid=?').run(JSON.stringify({...t1,expiresAt:Date.now()-1}),'alice');
  assert.throws(()=>apply('alice',t1.id),e=>e.status===410);
  const t2=prepare();config.handoffProfiles.desk={...profile,tokenizer:'e'.repeat(64)};
  assert.throws(()=>apply('alice',t2.id),e=>e.status===409);
  const t3=prepare();apply('alice',t3.id);
  const reopened=new ConversationHost(config,()=>{throw Error('unexpected dispatch');});
  try {assert.equal(reopened.read('alice',session,0).handoff.selected,'desk');assert.equal(reopened.read('bob',session,0).handoff.selected,null);}
  finally{reopened.close();}
  config.handoffProfiles.desk=profile;
  assert.throws(()=>host.start('alice',session,{id:'turn-config-changed',message:'Hi'}),e=>e.status===409);
  assert.equal(host.read('alice',session,0).turns.length,0);
  assert.throws(()=>handoffProfiles({desk:{weights:'alias'}}),/SHA-256/);
  // A profile without an actual completed, current prefix can never enable native prefix reuse.
  const target=host.handoff.describe(host.handoff.routes[0]);
  for(const source of [null,{routeVerified:true,identity:target.identity,expiresAt:0},{routeVerified:true,identity:target.identity,expiresAt:Date.now()+10000,completedPrefix:'mismatch'}]){
    assert.equal(host.handoff.policy(source,target,[],Date.now()),'text-rebuild');
  }
});
