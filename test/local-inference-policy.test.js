import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,copyFile,chmod,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJarvisServer} from '../src/server.js';
import {inferenceRoutes} from '../src/inference-router.mjs';
import {generateAssistantReply} from '../src/inference.js';
import {benchmarkConcurrency} from '../scripts/benchmark-concurrency.mjs';
import {evaluateModel} from '../scripts/evaluate-local-model.mjs';

async function peer(t,handler){
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const b of req)chunks.push(b);
    const body=chunks.length?JSON.parse(Buffer.concat(chunks)):null;
    res.setHeader('Content-Type','application/json');
    if(req.url==='/health')return res.end('{"status":"ok"}');
    if(req.url==='/v1/models')return res.end('{"data":[{"id":"fixture"}]}');
    handler(req,res,body);
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
const textResponse={model:'fixture',choices:[{message:{content:'done'},finish_reason:'stop'}],usage:{prompt_tokens:10,prompt_tokens_details:{cached_tokens:7}}};

test('standalone providers, evidence and the benchmark fail closed on public URLs and host-only LAN requests',async()=>{
  for(const [provider,setting] of [['auto','ollamaUrl'],['auto','llamaUrl'],['llamacpp','llamaUrl'],['millie','millieUrl'],['ollama','ollamaUrl'],['llmasm','llmAsmUrl'],['auto','evidenceUrl']]){
    assert.throws(()=>createJarvisServer({config:{provider,[setting]:'https://example.com'}}),/loopback/);
  }
  await assert.rejects(generateAssistantReply({provider:'llamacpp',llamaUrl:'http://10.1.2.3:8080'},{message:'hi',generate:true,inferenceScope:'host'}),{status:422});
  await assert.rejects(evaluateModel(['--profile','openfrognano-4b','--model','fixture'],{JARVIS_LLAMA_URL:'https://example.com'}),/loopback/);
  for(const [name,budget] of [['qwen4-35b-a3b',8192],['openfrognano-4b',4096]]){
    const route={profile:name,id:'model',model:'fixture',provider:'llamacpp',origin:'http://localhost:8080'};
    assert.equal(inferenceRoutes([route],{})[0].maxInputBytes,budget);
    assert.throws(()=>inferenceRoutes([{...route,maxInputBytes:budget+1}],{}),/reduced/);
  }
});

test('auto mode only probes local candidates for a host-scoped turn',async t=>{
  const local=await peer(t,(_req,res)=>res.end(JSON.stringify(textResponse)));
  const config={provider:'auto',llamaUrl:local,ollamaUrl:'http://10.123.1.1:9999',model:'fixture'};
  const result=await generateAssistantReply(config,{message:'fixture',generate:true,inferenceScope:'host'});
  assert.equal(result.reply,'done');
});

test('remote-model Ollama tags and 307 cross-provider redirects cannot receive a private prompt',async t=>{
  let sent=0;
  const other=await peer(t,(_req,res)=>{sent++;res.end('{}');});
  const origin=await peer(t,(req,res)=>{
    if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'local-name',remote_model:'big'},{name:'a:cloud'}]}));
    res.writeHead(307,{Location:other+'/v1/chat/completions'});res.end();
  });
  const request={message:'private',generate:true};
  await assert.rejects(generateAssistantReply({provider:'ollama',ollamaUrl:origin},request),{status:503});
  await assert.rejects(generateAssistantReply({provider:'llamacpp',llamaUrl:origin,model:'fixture'},request),{status:502});
  assert.equal(sent,0);
});

test('compact prompts preserve the goal, keep complete adjacent turns, and respect the UTF-8 budget including memory',async t=>{
  const requests=[];
  const origin=await peer(t,(_req,res,body)=>{requests.push(body);res.end(JSON.stringify(textResponse));});
  const config={provider:'llamacpp',llamaUrl:origin,model:'fixture'};
  const messages=[{role:'user',content:'日'.repeat(1600)},{role:'assistant',content:'excluded'},
    {role:'user',content:'a'},{role:'assistant',content:'b'}];
  const body={message:'current question',generate:true,promptMode:'compact',messages};
  const result=await generateAssistantReply(config,body,{recall:()=>({notes:[{node_id:'source',text:'語'.repeat(410)}]})});
  const sent=requests[0].messages;
  assert.deepEqual(sent.slice(-3).map(m=>m.content),['a','b','current question']);
  assert.equal(result.usage.contextBytes,sent.reduce((count,m)=>count+Buffer.byteLength(m.content),0));
  assert.ok(result.usage.contextBytes<=4096);
  assert.equal(result.usage.cachedPromptTokens,7);
  await assert.rejects(generateAssistantReply(config,{...body,message:'日'.repeat(1550)}),{status:413});
  assert.equal(requests.length,1);
});

test('active background prefill yields only to an interactive request on the same endpoint',async t=>{
  let started;
  const received=new Promise(ok=>{started=ok;});
  const origin=await peer(t,(_req,res,body)=>{
    if(body.messages.at(-1).content==='slow'){started();return;}
    res.end(JSON.stringify(textResponse));
  });
  const config={provider:'llamacpp',llamaUrl:origin,model:'fixture',inferenceTimeoutMs:3000};
  const first=assert.rejects(generateAssistantReply(config,{message:'slow',generate:true,inferencePriority:'background'}),{code:'inference_preempted'});
  await received;
  const next=await generateAssistantReply(config,{message:'interactive',generate:true});
  assert.equal(next.reply,'done');await first;
  assert.equal((await generateAssistantReply(config,{message:'next',generate:true,inferencePriority:'background'})).reply,'done');
});

test('checkpoint benchmark starts two loopback processes, preserves per-session data and captures only supplied metrics',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jarvis-concurrent-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const binary=join(dir,'server.mjs'),weights=join(dir,'fixture.gguf');
  await copyFile(new URL('fixtures/managed-model-server.mjs',import.meta.url),binary);await chmod(binary,0o700);await writeFile(weights,'fixture only');
  const report=await benchmarkConcurrency(['--profile','openfrognano-4b','--binary',binary,'--weights',weights,'--model','test','--sessions','2','--rounds','1','--ready-seconds','5']);
  assert.deepEqual(report.runs.map(r=>r.mode),['disabled','enabled']);
  assert.ok(report.stableInputs&&report.allAnswersCorrect);
  for(const r of report.runs){
    assert.equal(r.exactReplies,6);
    assert.equal(r.process.options.contextTokens,8192);
    assert.equal(r.providerMetrics.n_tokens_max,674);
    assert.equal(r.providerMetrics.kv_cache_usage_ratio,undefined);
    assert.equal(r.samples[4].cachedPromptTokens,520);
  }
});
