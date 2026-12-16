import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJarvisServer,readConfig} from '../src/server.js';
import {modelRegistryRoute} from '../src/model-registry-api.mjs';

async function fixture(t) {
  const dataDir=await mkdtemp(join(tmpdir(),'jarvis-host-registry-'));
  const servers=[];
  const run=async server=>{
    servers.push(server);
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    return 'http://127.0.0.1:'+server.address().port;
  };
  t.after(async()=>{
    await Promise.all(servers.map(s=>{s.closeAllConnections();return new Promise(resolve=>s.close(resolve));}));
    await rm(dataDir,{recursive:true,force:true});
  });
  const scores={alpha:'1010',beta:'1111',gamma:'1111'};
  const fx={scores,requests:[],generations:[],dataDir};
  const origin=await run(createServer(async(req,res)=>{
    fx.requests.push(req.url);
    assert.equal(req.headers.authorization,'Bearer secret-value');
    res.setHeader('Content-Type','application/json');
    if(fx.pause)await fx.pause();
    if(fx.redirect){res.writeHead(307,{Location:origin+'/leak'});return res.end();}
    if(req.url==='/health')return res.end(JSON.stringify({status:'ok'}));
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:Object.keys(scores).map(id=>({id}))}));
    assert.equal(req.url,'/v1/chat/completions');
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const {model,messages,max_tokens,stream}=JSON.parse(Buffer.concat(chunks));
    if(messages[0].role==='system'){
      fx.generations.push({model,messages,stream});
      if(fx.failModel===model){res.statusCode=503;return res.end();}
      const content='Chat response from '+model;
      if(stream){
        res.setHeader('Content-Type','text/event-stream');
        const piece={model,choices:[{delta:{content},finish_reason:'stop'}]};
        return res.end('data: '+JSON.stringify(piece)+'\n\ndata: [DONE]\n\n');
      }
      return res.end(JSON.stringify({model,choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}));
    }
    assert.equal(max_tokens,model==='gamma'?128:256);
    const prompt=messages[0].content;
    const i=prompt.includes('Underflow')?0:prompt.includes('Salvo')?1:prompt.includes('READY')?2:3;
    const message={role:'assistant'};
    let finish_reason='stop';
    if(scores[model][i]==='0')message.content='private-model-output';
    else if(i===2)message.content='READY';
    else if(messages.at(-1).role==='tool')message.content=JSON.parse(messages.at(-1).content).stage;
    else {
      finish_reason='tool_calls';
      message.tool_calls=[{id:'one',type:'function',function:{name:'lookup_project',arguments:JSON.stringify({project:i?'JARVIS':'Underflow'})}}];
    }
    res.end(JSON.stringify({model:fx.wrongModel?'other':model,choices:[{message,finish_reason}]}));
  }));
  fx.routes=Object.keys(scores).map(id=>({id,origin,model:id,provider:'llamacpp',keyEnv:'JARVIS_ROUTE_KEY_HOST',...(id==='gamma'?{maxOutputTokens:128}:{})}));
  fx.routes.push({id:'lan',model:'remote',origin:'http://192.168.1.111:7777',provider:'llamacpp'},
    {id:'skip',model:'other',origin,provider:'ollama'});
  fx.env={JARVIS_ROUTE_KEY_HOST:'secret-value'};
  fx.start=async(overrides={})=>{
    const api=await run(createJarvisServer({env:fx.env,config:{provider:'router',dataDir,devToken:'test',inferenceRoutes:fx.routes,...overrides}}));
    fx.base=api;
    return async (suffix='',body,status=200,key='test')=>{
      const res=await fetch(api+'/api/model-registry'+suffix,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
      const data=await res.json();
      assert.equal(res.status,status,JSON.stringify(data));
      assert.doesNotMatch(JSON.stringify(data),/secret-value|127\.0\.0\.1|private-model-output|routeKey|JARVIS_ROUTE_KEY/);
      return data;
    };
  };
  return fx;
}
const post=({revision},id)=>({revision,confirmed:true,...(id?{id}:{})});

test('authenticated registry lists loopback llama.cpp routes only and accepts no client overrides or results',async t=>{
  const fx=await fixture(t),api=await fx.start();
  await api('',null,401,'wrong');
  const initial=await api();
  assert.deepEqual(initial.records.map(r=>r.name),['alpha','beta','gamma']);
  const {id}=initial.records[0];
  assert.match(id,/^[a-f0-9]{64}$/);
  assert.equal((await api('/recommendation')).selectedId,null);
  await api('?origin=127.0.0.1',null,400);
  await api('/evaluate',null,405);
  const request=post(initial,id);
  for(const extras of [{confirmed:false},{origin:'http://127.0.0.1'},{key:'value'},{pid:1},{passed:'1111'},{revision:'0'}])
    await api('/evaluate',{...request,...extras},400);
  await api('/select',request,409);
  await api('/evaluate',{...request,id:'a'.repeat(64)},404);
  await api('/rollback',post(initial),409);
  assert.equal(fx.requests.length,0);
  const measured=await api('/evaluate',request);
  const report=measured.records[0].reports[0];
  assert.equal(report.passed,'1010');
  assert.match(report.suiteHash,/^[0-9a-f]{64}$/);
  assert.ok(report.p95Ms>=0);
  assert.equal(report.peakMiB,null);
  assert.equal(measured.selectedId,null);
  const count=fx.requests.length;
  await api('/select',request,409);
  const {message,...saved}=measured;
  assert.deepEqual(await api(),saved);
  assert.equal(fx.requests.length,count);
});

test('live tiebreaks, case regression, suite changes, replay mismatch, persistence and manual rollback',async t=>{
  const fx=await fixture(t),api=await fx.start();
  let state=await api();
  const [a,b,c]=state.records.map(row=>row.id);
  state=await api('/evaluate',post(state,a));
  state=await api('/select',post(state,a));
  assert.equal(state.selectedId,a);
  assert.equal(state.records[0].reports.length,2);
  for(const bits of ['0000','1010','0111']) {
    fx.scores.beta=bits;
    state=await api('/evaluate',post(state,b));
    await api('/select',post(state,b),409);
  }
  state=await api('/evaluate',post(state,c));
  await api('/select',post(state,c),409);
  fx.scores.beta='1111';
  state=await api('/evaluate',post(state,b));
  fx.scores.beta='1110';
  state=await api('/select',post(state,b));
  assert.match(state.message,/withheld/);
  assert.equal(state.selectedId,a);
  fx.scores.alpha='1011';
  state=await api('/select',post(state,b));
  assert.match(state.message,/withheld/);
  assert.equal(state.selectedId,a);
  fx.scores.beta='1111';
  state=await api('/evaluate',post(state,b));
  state=await api('/select',post(state,b));
  assert.equal(state.selectedId,b);
  assert.equal(state.canRollback,true);
  const count=fx.requests.length;
  const again=await fx.start();
  const {message,...saved}=state;
  assert.deepEqual(await again(),saved);
  const advice=await again('/recommendation');
  assert.equal(advice.selectedId,b);
  assert.equal(advice.passed,'1111');
  assert.equal(advice.advisory,true);
  state=await again('/rollback',post(state));
  assert.equal(state.selectedId,a);
  assert.equal(state.canRollback,false);
  assert.equal(state.history.at(-1).action,'rollback');
  assert.equal(fx.requests.length,count);
});

test('a lost case automatically reverts, wrong model suspends and redirects cannot leak the host key',async t=>{
  const fx=await fixture(t),api=await fx.start();
  let state=await api();
  const [a,b]=state.records.map(r=>r.id);
  for(const id of [a,b]) {
    state=await api('/evaluate',post(state,id));
    state=await api('/select',post(state,id));
  }
  fx.scores.beta='1110';
  state=await api('/evaluate',post(state,b));
  assert.equal(state.selectedId,a);
  assert.equal(state.history.at(-1).action,'auto-rollback');
  fx.wrongModel=true;
  state=await api('/evaluate',post(state,a));
  assert.equal(state.selectedId,null);
  assert.ok(state.records[0].unavailable);
  await api('/select',post(state,a),409);
  fx.redirect=true;
  state=await api('/evaluate',post(state,b));
  assert.ok(state.records[1].unavailable);
  assert.ok(!fx.requests.includes('/leak'));
});

test('registry access is scoped to the nominated Firebase owner with separate databases',async t=>{
  const fx=await fixture(t);
  const config=readConfig(fx.env,{provider:'router',inferenceRoutes:fx.routes,dataDir:fx.dataDir,authMode:'firebase'});
  const call=(owner,uid,path='',data)=>modelRegistryRoute({method:data?'POST':'GET'},null,new URL('http://localhost/api/model-registry'+path),
    {...config,registryOwnerUid:owner},{uid,mode:'firebase'},(_res,status,body)=>body,async()=>data);
  await assert.rejects(call('','a'),{status:403});
  await assert.rejects(call('a','b'),{status:403});
  const state=await call('a','a');
  await call('a','a','/evaluate',post(state,state.records[0].id));
  assert.equal((await call('b','b')).records[0].reports.length,0);
  assert.equal((await call('a','a')).records[0].reports.length,1);
});

test('endpoint or scope changes revoke approvals. An unconfigured router gives empty advice',async t=>{
  const fx=await fixture(t),api=await fx.start();
  let state=await api();
  const id=state.records[0].id;
  state=await api('/evaluate',post(state,id));
  state=await api('/select',post(state,id));
  const other=await fx.start({inferenceRoutes:[{...fx.routes[0],origin:'http://127.0.0.1:3'},...fx.routes.slice(1)]});
  await other('/select',post(state,id),409);
  const updated=await other();
  assert.notEqual(updated.records[0].id,id);
  assert.equal(updated.selectedId,null);
  assert.equal(updated.history.at(-1).action,'invalidated');
  assert.deepEqual(updated.records[0].reports,[]);
  const none=await fx.start({provider:'auto'});
  assert.equal((await none('/recommendation')).selectedId,null);
  assert.deepEqual((await none()).records,[]);
});

test('a SQLite lease prevents simultaneous evaluations and the shared request deadline is enforced',async t=>{
  const fx=await fixture(t),api=await fx.start(),second=await fx.start();
  const state=await api(),body=post(state,state.records[0].id);
  const ready=Promise.withResolvers(),release=Promise.withResolvers();
  fx.pause=()=>{ready.resolve();return release.promise;};
  const pending=api('/evaluate',body);
  await ready.promise;
  try {await second('/evaluate',body,409);} finally {release.resolve();}
  const done=await pending;
  fx.pause=()=>new Promise(resolve=>setTimeout(resolve,100));
  const fast=await fx.start({inferenceTimeoutMs:20});
  const failed=await fast('/evaluate',post(done,body.id));
  assert.equal(failed.records[0].unavailable,true);
  assert.match(failed.message,/failed/);
});

test('a stale worker cannot erase fresh evidence following replacement of host configuration',async t=>{
  const fx=await fixture(t),api=await fx.start();
  const previous=await api();
  const ready=Promise.withResolvers(),release=Promise.withResolvers();
  fx.pause=()=>{fx.pause=null;ready.resolve();return release.promise;};
  const stale=api('/evaluate',post(previous,previous.records[0].id),409);
  await ready.promise;
  const next=await fx.start({inferenceRoutes:fx.routes.slice(0,2)});
  try {
    const state=await next();
    await next('/evaluate',post(state,state.records[1].id));
  } finally {release.resolve();}
  await stale;
  const fresh=await next();
  assert.equal(fresh.records[1].reports.length,1);
});

// Exercise the operator's real evaluation, replay and selection API before chat.
// The only simulated service is the local OpenAI-compatible model endpoint.
async function adaptiveHost(t,settings={}){
  const fx=await fixture(t);
  fx.routes=fx.routes.slice(0,2);
  fx.env.JARVIS_ADAPTIVE_ROUTES='quality';
  const open=(extra={})=>fx.start({...settings,...extra});
  const call=async(path,body,status=200)=>{
    const response=await fetch(fx.base+'/api/'+path,{
      method:body?'POST':'GET',headers:{Authorization:'Bearer test','Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined});
    const text=await response.text();
    assert.equal(response.status,status,text);
    if(!response.headers.get('content-type').includes('event-stream'))return JSON.parse(text);
    const events=text.trim().split(/\n\n/).map(row=>{
      const [type,data]=row.split('\n');
      return {type:type.slice(7),value:JSON.parse(data.slice(6))};
    });
    assert.equal(events.at(-1).type,'complete');
    return {reply:events.filter(e=>e.type==='delta').map(e=>e.value.text).join(''),usage:events.at(-1).value};
  };
  const chat=(stream=false,extra={},status=200)=>call(stream?'assistant/stream':'assistant',
    {message:'Describe a lighthouse.',generate:true,inferenceScope:'host',...extra},status);
  const select=async(api,model)=>{
    let state=await api();
    const id=state.records.find(r=>r.name===model).id;
    state=await api('/evaluate',post(state,id));
    state=await api('/select',post(state,id));
    assert.equal(state.selectedId,id);
    return state;
  };
  return {fx,open,call,chat,select};
}

test('operator-reviewed routing selects the replayed model for JSON and SSE, follows rollback and leaves disabled mode unchanged',async t=>{
  const {fx,open,chat,select}=await adaptiveHost(t),api=await open();
  assert.equal((await chat()).usage.route.endpoint,'alpha');
  await select(api,'alpha');
  const saved=await select(api,'beta');
  assert.equal((await api('/recommendation')).advisory,false);
  for(const stream of [false,true]){
    const answer=await chat(stream);
    assert.equal(answer.reply,'Chat response from beta');
    assert.equal(answer.usage.route.endpoint,'beta');
    assert.equal(answer.usage.route.allocation,'quality');
    assert.equal(answer.usage.route.reviewed,true);
  }
  assert.deepEqual(fx.generations.map(g=>[g.model,g.stream]),[['alpha',false],['beta',false],['beta',true]]);
  await api('/rollback',post(saved));
  assert.equal((await chat(true)).usage.route.endpoint,'alpha');
  await select(api,'beta');
  const advisory=await open({adaptiveRoutes:'off'});
  assert.equal((await advisory('/recommendation')).advisory,true);
  const reply=await chat();
  assert.equal(reply.usage.route.endpoint,'alpha');
  assert.equal(reply.usage.route.allocation,undefined);
  assert.equal(fx.generations.at(-1).model,'alpha');
});

test('without operator approval a large turn stays intact, and only an approved route can omit an older pair',async t=>{
  const {fx,open,chat,select}=await adaptiveHost(t);
  for(const r of fx.routes)r.maxInputBytes=4096;
  const api=await open({adaptiveRoutes:'balanced'});
  const messages=[{role:'user',content:'A'.repeat(2300)},{role:'assistant',content:'B'.repeat(2300)},
    {role:'user',content:'Keep this turn.'},{role:'assistant',content:'Retained.'}];
  const failed=await chat(false,{messages},422);
  assert.equal(failed.error,'inference_no_matching_route');
  assert.equal(fx.generations.length,0);
  await select(api,'beta');
  const result=await chat(true,{messages});
  assert.equal(result.usage.route.allocation,'balanced');
  assert.equal(result.usage.route.omittedTurns,1);
  assert.equal(fx.generations[0].model,'beta');
  assert.deepEqual(fx.generations[0].messages.slice(1),[...messages.slice(2),{role:'user',content:'Describe a lighthouse.'}]);
  assert.equal(fx.generations[0].messages[0].role,'system');
});

test('a fallback without a rating gets the entire original conversation after a reviewed host fails',async t=>{
  const {fx,open,chat,select}=await adaptiveHost(t);
  fx.routes[1].maxInputBytes=4096;
  const api=await open();
  await select(api,'beta');
  fx.failModel='beta';
  const messages=[{role:'user',content:'a'.repeat(2200)},{role:'assistant',content:'b'.repeat(2200)}];
  const response=await chat(false,{messages});
  assert.equal(response.usage.route.endpoint,'alpha');
  assert.equal(response.usage.route.omittedTurns,0);
  assert.equal(response.usage.route.reviewed,false);
  assert.deepEqual(fx.generations.map(row=>[row.model,row.messages.length]),[['beta',2],['alpha',4]]);
  assert.deepEqual(fx.generations[1].messages.slice(1,3),messages);
});

test('resource admission takes precedence over a route approval and status skips excluded providers',async t=>{
  const {fx,open,call,chat,select}=await adaptiveHost(t);
  const api=await open();
  await select(api,'beta');
  const insufficient={vramMiB:1024,freeVramMiB:1023};
  fx.env.JARVIS_ROUTE_RESOURCES=JSON.stringify({beta:insufficient});
  await open();
  const healthy=await call('inference/status');
  assert.equal(healthy.available,true);
  assert.equal(healthy.endpoints[1].reason,'resource_limit');
  assert.equal((await chat()).usage.route.endpoint,'alpha');
  const count=fx.requests.length;
  await open({adaptiveRoutes:'off',routeResources:{alpha:insufficient,beta:insufficient}});
  const blocked=await call('inference/status');
  assert.equal(blocked.available,false);
  assert.ok(blocked.endpoints.every(row=>row.reason==='resource_limit'));
  assert.equal((await chat(false,{},422)).error,'inference_no_matching_route');
  assert.equal(fx.requests.length,count);
  assert.deepEqual(fx.generations.map(g=>g.model),['alpha']);
});
