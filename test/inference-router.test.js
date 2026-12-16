import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createJarvisServer,readConfig} from '../src/server.js';
import {captureNote,openMemory} from '../src/memory-recall.mjs';
import {inferenceRoutes,planRoutes} from '../src/inference-router.mjs';
import {evaluateModel} from '../scripts/evaluate-local-model.mjs';

const general = {id:'device',provider:'llamacpp',model:'device',origin:'http://localhost:8080',tasks:['any']};
test('routing requires explicit private targets, isolated credentials, bounded profiles and per-request constraints',()=>{
  for(const origin of ['https://api.openai.com','http://8.8.8.8','http://169.254.169.254','https://local.example','ftp://localhost','http://k@localhost','http://[::ffff:8.8.8.8]','http://10.0.0.1/query']) {
    assert.throws(()=>inferenceRoutes([{...general,origin}],{}),/Invalid/);
  }
  for(const change of [{keyEnv:'HOME'},{keyEnv:'JARVIS_ROUTE_KEY_X'},{maxInputBytes:16},{tasks:['vision']},{maxOutputTokens:10000},{url:'x'}]) assert.throws(()=>inferenceRoutes([{...general,...change}],{}));
  assert.throws(()=>inferenceRoutes(Array(9).fill(general),{}));
  const routes=inferenceRoutes([general,{...general,id:'desktop',model:'desktop',origin:'https://192.168.1.20',tasks:['coding']}],{});
  const plan=(extra={})=>planRoutes(routes,{message:'Please debug this',...extra},[{content:'query'}],512);
  assert.deepEqual(plan().candidates.map(row=>row.id),['desktop','device']);
  assert.equal(plan({inferenceScope:'host'}).candidates[0].id,'device');
  assert.equal(plan({inferenceTask:'extraction'}).candidates[0].id,'device');
  assert.throws(()=>plan({inferenceTask:'send-files'}));
});

async function fixture(t, candidates, extraEnv={}) {
  const dir=await mkdtemp(path.join(tmpdir(),'jarvis-router-')),servers=[],events=[],routes=[];
  const listen=async server=>{
    servers.push(server);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    return 'http://127.0.0.1:'+server.address().port;
  };
  t.after(async()=>{
    await Promise.all(servers.map(server=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));}));
    await rm(dir,{recursive:true,force:true});
  });
  for(const c of candidates) {
    const origin=await listen(createServer(async(req,res)=>{
      const chunks=[]; for await(const chunk of req)chunks.push(chunk);
      const input=chunks.length ? JSON.parse(Buffer.concat(chunks)):null;
      events.push({id:c.id,url:req.url,input,key:req.headers.authorization});
      const json=obj=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(obj));};
      if(req.url==='/health')return json({status:'ok'});
      if(req.url==='/props')return json({model_alias:c.id,default_generation_settings:{n_ctx:1024}});
      if(req.url==='/v1/models')return json({data:[{id:c.advertised||c.id}]});
      if(req.url==='/api/tags')return json({models:[{name:c.advertised||c.id}]});
      if(c.fail){res.statusCode=503;return res.end();}
      const message={role:'assistant',content:'response from '+c.id};
      if(input.stream && c.provider==='ollama'){res.setHeader('Content-Type','application/x-ndjson');return res.end(JSON.stringify({message,done:true})+'\n');}
      if(input.stream){
        res.setHeader('Content-Type','text/event-stream');
        res.write('data: '+JSON.stringify({choices:[{delta:{content:message.content},finish_reason:'stop'}]})+'\n\n');
        return res.end(c.interrupt?'':'data: [DONE]\n\n');
      }
      if(input.tools)return json({model:c.id,choices:[{message:{content:'READY'},finish_reason:'stop'}]});
      json(c.provider==='ollama'?{message,done:true}:{model:c.id,choices:[{message,finish_reason:'stop'}]});
    }));
    routes.push({id:c.id,model:c.id,origin,provider:c.provider||'llamacpp',keyEnv:'JARVIS_ROUTE_KEY_TEST',...c.config});
  }
  const env={JARVIS_INFERENCE_ROUTES:JSON.stringify(routes),JARVIS_ROUTE_KEY_TEST:'fixture-key',...extraEnv};
  const base=await listen(createJarvisServer({config:readConfig(env,{provider:'router',dataDir:dir,devToken:'test-key'})}));
  async function call(route,body){
    const res=await fetch(base+route,{method:body?'POST':'GET',headers:{Authorization:'Bearer test-key','Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    return {status:res.status,data:res.headers.get('Content-Type').includes('event-stream')?await res.text():await res.json()};
  }
  return {env,events,dir,call};
}

test('routed chat verifies advertised model, chooses task and budgets, coalesces probes and keeps memory receipts caller-only',async t=>{
  const {call,events,dir}=await fixture(t,[{id:'device',config:{maxOutputTokens:600}},{id:'missing',provider:'ollama',advertised:'wrong',config:{tasks:['coding']}},{id:'coder',provider:'ollama',config:{tasks:['coding']}}]);
  const db=openMemory(dir,'local-dev');
  let note;try{note=captureNote(db,{project:'JARVIS',text:'Dashboard coding checkpoint is ready.'});}finally{db.close();}
  const [ready,duplicate]=await Promise.all([call('/api/inference/status'),call('/api/inference/status')]);
  assert.deepEqual(ready.data,duplicate.data);assert.equal(ready.data.endpoints[1].reason,'model_unavailable');
  const invalid=await call('/api/assistant',{message:'hello',generate:true,maxTokens:601});
  assert.equal(invalid.status,422);
  let answer=await call('/api/assistant',{message:'Please debug the dashboard checkpoint',generate:true,memoryProject:'JARVIS'});
  assert.equal(answer.data.reply,'response from coder');
  assert.equal(answer.data.usage.backend,'ollama');
  assert.equal(answer.data.usage.route.endpoint,'coder');
  assert.deepEqual(answer.data.usage.memoryRecall.sourceIds,[note.node_id]);
  assert.equal(events.find(e=>e.id==='coder'&&e.input).input.messages.some(m=>m.content.includes(note.node_id)),true);
  const small=await call('/api/assistant',{message:'hello',generate:true});
  assert.equal(small.data.usage.route.endpoint,'device');
  assert.equal(small.data.usage.route.reason,'generalist');
  assert.equal(events.filter(e=>e.id==='coder'&&e.url==='/api/tags').length,1);
  assert.ok(events.every(e=>e.key==='Bearer fixture-key'));
  const status=await call('/api/inference/status');
  for(const privateValue of ['fixture-key',note.node_id,'127.0.0.1','dashboard checkpoint'])assert.ok(!JSON.stringify(status.data).includes(privateValue));
});

test('SSE uses another configured endpoint before output and reports the path; partial text is never replayed',async t=>{
  const {call,events}=await fixture(t,[{id:'down',fail:true},{id:'second',provider:'millie'}]);
  const result=await call('/api/assistant/stream',{message:'hello',generate:true});
  assert.match(result.data,/response from second/);assert.match(result.data,/event: complete/);
  const last=JSON.parse(result.data.split('event: complete\ndata: ')[1]);
  assert.deepEqual(last.route.attempts,[{endpoint:'down',outcome:'inference_upstream_error'},{endpoint:'second',outcome:'completed'}]);
  assert.deepEqual(events.filter(e=>e.input).map(e=>e.id),['down','second']);
  const interrupted=await fixture(t,[{id:'partial',provider:'llmasm',interrupt:true},{id:'unused'}]);
  const failed=await interrupted.call('/api/assistant/stream',{message:'hello',generate:true});
  assert.match(failed.data,/response from partial/);assert.match(failed.data,/inference_incomplete_stream/);
  assert.equal(interrupted.events.filter(e=>e.id==='unused'&&e.input).length,0);
});

test('benchmark can select a pinned route, records actual trials separately from engine declarations',async t=>{
  const {env}=await fixture(t,[{id:'small'},{id:'large'}]);
  const report=await evaluateModel(['--route','large','--runs','1','--engine-label','local comparison build'],env);
  assert.equal(report.route.id,'large');assert.equal(report.model,'large');assert.equal(report.total,4);
  assert.equal(report.passed,1);assert.equal(report.engineLabel,'local comparison build');
  assert.ok(!JSON.stringify(report).includes('fixture-key'));
  await assert.rejects(evaluateModel(['--route','unconfigured'],env),/configured/);
});

test('opted-in task budgets reach the upstream and respect a lower caller limit',async t=>{
 const {call,events}=await fixture(t,[{id:'small'}],{JARVIS_REASONING_BUDGETS:'{"extraction":96}'});
 const run=async extra=>(await call('/api/assistant',{message:'Extract a date',generate:true,...extra})).data;
 assert.equal((await run({})).usage.route.outputTokenLimit,96);
 assert.equal((await run({maxTokens:24})).usage.route.outputTokenLimit,24);
 assert.deepEqual(events.filter(r=>r.url==='/v1/chat/completions').map(x=>x.input.max_tokens),[96,24]);
});
