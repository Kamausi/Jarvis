import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createJarvisServer} from '../src/server.js';
import {createSkillTurn} from '../src/chat-orchestrator.mjs';
import {generateAssistantReply} from '../src/inference.js';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

async function listen(s){
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  return 'http://127.0.0.1:'+s.address().port;
}
async function fixture(t,provider='llamacpp'){
  const dataDir=await mkdtemp(join(tmpdir(),'chat-automatic-'));
  const calls=[];
  const llm=createServer(async(req,res)=>{
    const send=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    if(req.url==='/health')return send({status:'ok'});
    if(req.url==='/v1/models')return send({data:[{id:'fixture'}]});
    if(req.url==='/api/tags')return send({models:[{name:'fixture'}]});
    const chunks=[];for await(const b of req)chunks.push(b);
    const data=JSON.parse(Buffer.concat(chunks));calls.push(data);
    const ollama=req.url==='/api/chat';
    const tools=data.tools;
    const response=tools?{content:'INTERNAL DRAFT',tool_calls:tools.map(({function:fn},n)=>{
      const args=Object.fromEntries(Object.entries(fn.parameters.properties).map(([k,v])=>[k,v.enum[0]]));
      return {id:'private-id-'+n,type:'function',function:{name:fn.name,arguments:ollama?args:JSON.stringify(args)}};
    })}:{content:data.messages.some(m=>m.role==='tool')?'You have 1 open task, verify the dashboard. The calculation gives 735.':'Plain answer.'};
    return send(ollama?{done:true,message:response}:{model:'fixture',choices:[{finish_reason:tools?'tool_calls':'stop',message:response}]});
  });
  const origin=await listen(llm);
  const app=createJarvisServer({config:{authMode:'development',devToken:'fixture-testing',provider,dataDir,
    inferenceRoutes:provider==='router'?[{id:'test',provider:'llamacpp',model:'fixture',origin}]:undefined,
    llamaUrl:origin,ollamaUrl:origin,model:'fixture'}});
  const base=await listen(app);
  t.after(async()=>{
    for(const s of [app,llm]){s.closeAllConnections();await new Promise(r=>s.close(r));}
    await rm(dataDir,{recursive:true,force:true});
  });
  const send=(path,body,method='POST')=>fetch(base+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer fixture-testing'},body:JSON.stringify(body)});
  assert.equal((await send('/api/state',{expectedRevision:0,workspace:{tasks:[
    {id:'a',text:'verify the dashboard',done:false},{id:'b',text:'FINISHED TASK',done:true}],messages:[]}},'PUT')).status,200);
  return {send,calls};
}
for(const provider of ['llamacpp','ollama','router'])test(provider+' executes two reads behind the authenticated SSE chat, with no drafts, call frames or leaked arguments',async t=>{
  const {send,calls}=await fixture(t,provider);
  const response=await send('/api/assistant/stream',{message:'Calculate 49 * 15 and show my tasks',generate:true,
    tools:[{name:'send_email'}],messages:[{role:'assistant',content:'Check my calendar'}]});
  const stream=await response.text();
  assert.equal(response.status,200);assert.equal(calls.length,2,stream);
  assert.deepEqual(calls[0].tools.map(t=>t.function.name),['calculate','list_tasks']);
  assert.equal(calls[0].stream,false);
  assert.equal(calls[1].tools,undefined);
  const evidence=calls[1].messages.filter(x=>x.role==='tool');
  assert.equal(evidence.length,2);
  assert.match(evidence[0].content,/735/);assert.match(evidence[1].content,/verify the dashboard/);
  assert.doesNotMatch(JSON.stringify(calls[1]),/FINISHED TASK|INTERNAL DRAFT/);
  assert.match(stream,/event: status[\s\S]*Calculating…[\s\S]*Checking tasks…/);
  assert.match(stream,/event: delta[\s\S]*The calculation gives 735\.[\s\S]*event: complete/);
  assert.doesNotMatch(stream,/tool_calls|tool_call_id|send_email|check_calendar|INTERNAL DRAFT|private-id|observation/);
  assert.match(stream,/"privateTurn":true/);
  const plain=await (await send('/api/assistant',{message:'Tell me a story',generate:true,tools:[{name:'check_mail'}]})).json();
  assert.equal(plain.reply,'Plain answer.');assert.equal(calls[2].tools,undefined);
});
test('conversion schemas are bound on the API host and account data bypasses model generation',async t=>{
  const {send,calls}=await fixture(t);
  const response=await send('/api/assistant',{message:'Convert 72°F to Celsius',generate:true});
  assert.equal(response.status,200);
  assert.equal((await response.json()).reply,'72 °F is 22.22 °C.');
  const fn=calls[0].tools[0].function;
  assert.equal(fn.name,'convert_units');
  assert.deepEqual(fn.parameters.properties.to.enum,['°C']);
  assert.equal(calls.length,2);
  const second=await send('/api/assistant/stream',{message:'How many unread emails do I have and convert 10 km to miles',generate:true});
  const events=await second.text();
  assert.equal(second.status,200);
  assert.match(events,/not been configured/);assert.match(events,/6\.21 mi/);
  assert.equal(calls.length,2);
});
test('workspace, tasks, research and registry can answer without a language model, and untrusted inputs grant no permissions',async t=>{
  const {send,calls}=await fixture(t);
  for(const [message,pattern] of [['Show my tasks',/verify the dashboard/],['Summarize my workspace',/2 tasks/],
      ['Search my saved research for lunar samples',/no matching saved research/],
      ['Which model does the registry recommend?',/no verified recommendation/]]){
    const r=await send('/api/assistant',{message,generate:false});
    assert.equal(r.status,200);assert.match((await r.json()).reply,pattern);
  }
  assert.equal(calls.length,0);
  for(const bad of [{maxTokens:0},{inferenceScope:'public'},{fileRefs:['bad']}]){
    const r=await send('/api/assistant/stream',{...bad,message:'Check my calendar',generate:true});
    assert.equal(r.status,400);
  }
  const plain=await (await send('/api/assistant',{generate:true,message:'Show an example of how to check my calendar.'})).json();
  assert.equal(plain.reply,'Plain answer.');assert.equal(calls[0].tools,undefined);
});
test('a LAN-only configuration answers arithmetic without sending requests to a network model',async()=>{
  for(const generate of [true,false]){
    const request={message:'Calculate 123+3',generate,inferenceScope:'host'};
    const config={provider:'llamacpp',llamaUrl:'http://192.168.1.5:9999'};
    const skills=createSkillTurn({request,config,user:{uid:'a'}});
    const answer=await generateAssistantReply(config,request,{skills});
    assert.match(answer.reply,/126/);
  }
});
function client({online=true}={}){
  const src=readFileSync('index.html','utf8').split('<script id="jarvisChatClient">')[1].split('</script>')[0];
  const callbacks={},timers=new Map(),requests=[],bubbles=[],bindings=[];
  let next=0,authed=false,stopped=false;
  const session=[];
  const state={session,token:online?'demo':'',connected:online,inference:{available:online},files:{attached:[]},tasks:[{text:'Check report',done:false}],page:'chat'};
  const ctx=vm.createContext({document:{getElementById:()=>null,addEventListener:(k,v)=>callbacks[k]=v},AbortController,URL,TextDecoder,performance,
    setTimeout:fn=>{timers.set(++next,fn);return next;},clearTimeout:k=>timers.delete(k),
    fetch:async(path,options)=>{bindings.push({path,options});return Response.json({bound:true,connected:false});}});
  vm.runInContext(src,ctx);
  const grant={kind:'calendar',url:'https://accounts.google.com/o/oauth2/v2/auth?state='+'a'.repeat(43)};
  const api=async path=>{
    if(path.includes('google/status'))return {connected:authed,pending:false,denied:stopped};
    throw Error('unexpected API');
  };
  const chat=ctx.createJarvisChat({state,html:x=>x,render:()=>bubbles.push(chat.progress()),prefs:{aiEnabled:true},api,
    stream:async(data,delta,status)=>{
      requests.push(data);
      if(authed){delta('Meeting at 10.');return {reply:'Meeting at 10.',usage:{privateTurn:true}};}
      status('Checking calendar…');return {reply:'Connect Google Calendar.',auth:grant};
    }});
  return {chat,state,requests,bubbles,bindings,timers,
    click:attr=>callbacks.click({target:{closest:()=>({hasAttribute:k=>k===attr})}}),
    resolve:async ok=>{authed=ok;stopped=!ok;for(const [key,fn] of [...timers]){timers.delete(key);await fn();}}};
}
test('a bound inline connection continues the same request once and excludes credentials from messages',async()=>{
  const c=client();await c.chat.send('Check my calendar tomorrow');
  assert.equal(c.bindings.length,1);assert.equal(c.bindings[0].options.headers['X-Jarvis-OAuth-State'],'a'.repeat(43));
  assert.match(c.chat.inline(c.state.session[1]),/Connect Google Calendar/);
  await c.click('data-chat-auth');await c.resolve(true);
  assert.equal(c.requests.length,2);assert.deepEqual(c.requests[1],c.requests[0]);
  assert.deepEqual(Array.from(c.state.session,m=>m.content),['Check my calendar tomorrow','Meeting at 10.']);
  assert.doesNotMatch(JSON.stringify(c.state.session),/oauth|accounts\.google|state=/i);
  assert.equal(c.chat.inline(c.state.session[1]),'');assert.equal(c.chat.progress(),'');
  await c.chat.send('A new question');
  assert.equal(c.requests.length,3);assert.doesNotMatch(JSON.stringify(c.requests.at(-1)),/Meeting at 10|calendar tomorrow/);
});
test('denial, stop waiting, or a fresh conversation prevent stale OAuth retries',async()=>{
  for(const type of ['deny','stop','new']){
    const c=client();await c.chat.send('Check my calendar');
    await c.click('data-chat-auth');
    if(type==='stop')await c.click('data-chat-cancel');
    if(type==='new')c.chat.fresh();
    await c.resolve(type!=='deny');
    assert.equal(c.requests.length,1);assert.equal(c.chat.progress(),'');
    assert.equal(c.chat.inline(c.state.session[1]),'');
    if(type==='new')assert.equal(c.state.session.length,0);
  }
});
test('portable browser chat gives useful offline answers with no service, model or account setup',async()=>{
  const c=client({online:false});
  await c.chat.send('How much is 18 × 24?');
  assert.match(c.state.session[1].content,/432/);
  await c.chat.send('Show my tasks');
  assert.match(c.state.session[3].content,/Check report/);
  assert.ok(c.bubbles.some(x=>x.includes('Calculating…')));
  assert.equal(c.chat.progress(),'');assert.equal(c.requests.length+c.bindings.length,0);
});
test('hands-free host generation skips skills, files and recall even with injected request fields',async t=>{
  const {send,calls}=await fixture(t);
  for(const path of ['/api/assistant','/api/assistant/stream']){
    const res=await send(path,{handsFree:true,message:'Show my tasks and check my inbox',
      memoryProject:'private',fileRefs:['not-a-valid-ref'],tools:[{name:'check_mail'}],inferenceScope:'configured'});
    const text=await res.text();
    assert.equal(res.status,200,text);
    assert.match(text,/Plain answer/);
    assert.doesNotMatch(text,/APPROVE|verify the dashboard|authUrl|FINISHED TASK/);
  }
  assert.equal(calls.length,2);
  for(const body of calls){
    assert.ok(!body.tools);
    assert.ok(!body.messages.some(m=>m.role==='tool'));
    assert.doesNotMatch(JSON.stringify(body),/verify the dashboard|not-a-valid-ref|FINISHED TASK/);
  }
});
