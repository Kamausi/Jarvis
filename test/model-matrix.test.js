import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {evaluateModel} from '../scripts/evaluate-local-model.mjs';

test('Bonsai compatibility checks run before any network request',async()=>{
 for(const [packing,engine,build] of [['PTQ1_0','stock','13000'],['PQ2_0','stock','13000'],['Q2_0','stock','11555']]){
  await assert.rejects(evaluateModel(['--profile','bonsai-2.5','--model','test','--packing',packing,'--engine',engine,'--build',build],{}),/requires/);
 }
});
test('local evaluation scores exact tool selection, abstention and a synthetic tool-result follow-up',async t=>{
 let wrong=false, malformed=false;
 const model='local-fixture',requests=[];
 const mock=createServer(async(req,res)=>{
  assert.equal(req.headers.authorization,'Bearer fixture-key');res.setHeader('Content-Type','application/json');
  if(req.url==='/v1/models')return res.end(JSON.stringify({data:[{id:model}]}));
  assert.equal(req.url,'/v1/chat/completions');
  const chunks=[];for await(const c of req)chunks.push(c);
  const payload=JSON.parse(Buffer.concat(chunks));requests.push(payload);
  const first=payload.messages[0].content;
  let message={role:'assistant'},finish='stop';
  if(first.includes('READY'))message.content=[{type:'text',text:'READY'}];
  else if(payload.messages.at(-1).role==='tool')message.content=JSON.parse(payload.messages.at(-1).content).stage;
  else {finish='tool_calls';message.tool_calls=[{type:'function',id:'id1',function:{name:'lookup_project',arguments:JSON.stringify({project:wrong?'unknown':first.includes('Underflow')?'Underflow':'JARVIS'})}}];}
  if(malformed && message.tool_calls)message.tool_calls=[null];
  res.end(JSON.stringify({model,choices:[{finish_reason:finish,message}],usage:{completion_tokens:7},timings:{predicted_per_second:4}}));
 });
 await new Promise(r=>mock.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>mock.close(r)));
 const env={JARVIS_LLAMA_URL:'http://127.0.0.1:'+mock.address().port,JARVIS_EVAL_API_KEY:'fixture-key'};
 const args=['--model',model,'--profile','bonsai-2.5','--packing','Q2_0','--engine','stock','--build','11556','--runs','1'];
 const report=await evaluateModel(args,env);
 assert.equal(report.passed,4);assert.equal(report.total,4);assert.equal(requests.length,5);
 assert.equal(report.samples[3].requests.length,2);assert.equal(report.samples[0].requests[0].outputTokens,7);
 assert.ok(!JSON.stringify(report).includes('fixture-key'));
 wrong=true;assert.equal((await evaluateModel(args,env)).passed,1);
 malformed=true;assert.equal((await evaluateModel(args,env)).passed,1);
 await assert.rejects(evaluateModel(['--model','other'],env),/not advertised/);
});
