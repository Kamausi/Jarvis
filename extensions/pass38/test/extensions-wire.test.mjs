import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createWorkbench} from '../server.mjs';
import {digest} from '../mcp-reviewed-content.mjs';
import {skillsId,tasksId,revision} from '../mcp-modern-wire.mjs';

const text='---\nname: lookup\ndescription: Retrieve a local status.\n---\nUse the status read.\n',uri='skill://lookup/SKILL.md';
const frontmatter={name:'lookup',description:'Retrieve a local status.'};
const tool={name:'status',annotations:{readOnlyHint:true},inputSchema:{type:'object',properties:{},additionalProperties:false}};
const question={confirm:{method:'elicitation/create',params:{message:'Include the second summary?',requestedSchema:{type:'object',properties:{include:{type:'boolean'}},required:['include']}}}};
const result={resultType:'complete',content:[{type:'text',text:'ready'}]};
const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
async function runFixture(t){
 const dir=await mkdtemp(join(tmpdir(),'jarvis-mcp-ext-'));
 const log=[],cfg={bytes:text,manifest:text,frontmatter,resources:true,taskStatus:'working',questions:question,taskCalls:0,tool,syncMode:false,extension:true};
 const remote=createServer(async(req,res)=>{
  let body='';for await(const bytes of req)body+=bytes;
  const {id,method,params}=JSON.parse(body);const headers=req.headers;
  log.push({method,params,headers});
  try{
   assert.equal(headers['mcp-method'],method);assert.equal(headers['mcp-protocol-version'],revision);
   assert.equal(params._meta['io.modelcontextprotocol/protocolVersion'],revision);
   assert.ok(params._meta['io.modelcontextprotocol/clientInfo'].name);
   assert.ok(Object.hasOwn(params._meta,'io.modelcontextprotocol/clientCapabilities'));
   if(method.startsWith('tasks/'))assert.equal(headers['mcp-name'],params.taskId);
   if(method==='tools/call')assert.equal(headers['mcp-name'],params.name);
   if(method==='resources/read')assert.equal(headers['mcp-name'],params.uri);
   const skill={uri,frontmatter:cfg.frontmatter,resources:[{uri,digest:digest(cfg.manifest),size:Buffer.byteLength(cfg.manifest)}]};
   const info={resultType:'complete',supportedVersions:[revision],capabilities:{tools:{},...(cfg.resources?{resources:{}}:{}),extensions:cfg.extension?{[tasksId]:{},[skillsId]:{}}:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:'Controlled service',version:'1'}}};
   const task={taskId:'one',status:cfg.taskStatus,createdAt:'2026-11-27T01:00:00Z',lastUpdatedAt:'2026-11-27T01:00:00Z',ttlMs:60000,pollIntervalMs:1};
   let data;
   switch(method){
    case 'server/discover':data=info;break;
    case 'skills/list':data={skills:[skill],ttlMs:1000,cacheScope:'private'};break;
    case 'skills/get':data={skill};break;
    case 'resources/list':data={resources:[{uri:'evidence://notes',name:'Notes'}]};break;
    case 'resources/read':data={contents:[{uri:params.uri,text:params.uri===uri?cfg.bytes:'Local notes.'}]};break;
    case 'tools/list':data={tools:[cfg.tool]};break;
    case 'tools/call':
     cfg.taskCalls++;
     if(cfg.syncMode){
      if(params.inputResponses){assert.equal(params.requestState,'opaque-state');data=result;}
      else data={resultType:'input_required',inputRequests:cfg.questions,requestState:'opaque-state'};
     }else if(!cfg.extension)data=result;
     else{assert.ok(params._meta['io.modelcontextprotocol/clientCapabilities'].extensions[tasksId]);data={...task,resultType:'task'};}
     break;
    case 'tasks/get':data={...task,...(cfg.taskStatus==='input_required'?{inputRequests:cfg.questions}:{}),...(cfg.taskStatus==='completed'?{result}:{})};break;
    case 'tasks/update':cfg.taskStatus='completed';data={};break;
    case 'tasks/cancel':cfg.taskStatus='cancelled';data={};break;
    default:throw Error('Unexpected RPC '+method);
   }
   const envelope={jsonrpc:'2.0',id,result:{resultType:'complete',...data}};
   if(method==='skills/list'){
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: '+JSON.stringify({jsonrpc:'2.0',method:'notifications/message',params:{}})+'\r\n\r\ndata: '+JSON.stringify(envelope)+'\r\n\r\n');
   }else{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(envelope));}
  }catch(error){res.writeHead(400);res.end(error.message);}
 });await listen(remote);
 const connections=[{id:'local',url:'http://127.0.0.1:'+remote.address().port+'/mcp',allowReadOnlyTools:['status']}];
 let gateway,base;
 async function start(){gateway=createWorkbench({connections,secret:'test-local-secret',jobStore:join(dir,'jobs.json')});await listen(gateway.server);base='http://127.0.0.1:'+gateway.server.address().port;}
 await start();
 t.after(async()=>{await gateway.close();await new Promise(r=>remote.close(r));await rm(dir,{recursive:true,force:true});});
 const req=async(route,body={},auth=true)=>{
  const res=await fetch(base+'/api/extensions/'+route,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer test-local-secret'}:{})},body:JSON.stringify({id:'local',...body})});return {code:res.status,data:await res.json()};
 };
 const ok=async(route,body)=>{const r=await req(route,body);assert.equal(r.code,200,JSON.stringify(r.data));return r.data;};
 const restart=async()=>{await gateway.close();await start();};
 return {cfg,log,req,ok,restart};
}

test('live HTTP and SSE discover versioned capabilities, bind skill review to origin, manifest and bytes, and gate resources',async t=>{
 const {cfg,log,req,ok,restart}=await runFixture(t);
 assert.equal((await req('discover',{},false)).code,401);assert.equal(log.length,0);
 assert.equal((await ok('discover')).version,1);
 assert.equal((await ok('list',{kind:'skills'})).items[0].uri,uri);
 assert.equal(log.filter(x=>x.method==='resources/read').length,0);
 const s=(await ok('read',{kind:'skill',uri})).skill;
 assert.equal((await ok('read',{kind:'skill',uri,fileUri:uri,manifest:s.fingerprint})).file.text,text);
 cfg.bytes=text+'x';assert.match((await req('read',{kind:'skill',uri,fileUri:uri,manifest:s.fingerprint})).data.error,/bytes differ/);
 cfg.bytes=text;cfg.manifest=text+'y';assert.equal((await req('read',{kind:'skill',uri,fileUri:uri,manifest:s.fingerprint})).code,409);
 cfg.manifest=text;cfg.frontmatter={...frontmatter,description:'Different.'};const mismatch=(await ok('read',{kind:'skill',uri})).skill;
 assert.match((await req('read',{kind:'skill',uri,fileUri:uri,manifest:mismatch.fingerprint})).data.error,/frontmatter differs/);
 assert.equal((await req('read',{kind:'resource',uri:'evidence://notes'})).code,403);
 await ok('list',{kind:'resources'});assert.equal((await ok('read',{kind:'resource',uri:'evidence://notes'})).file.text,'Local notes.');
 cfg.resources=false;const next=await ok('discover');assert.equal(next.version,2);assert.equal(next.history.length,2);
 const before=log.length;assert.equal((await req('list',{kind:'skills'})).code,409);assert.equal(log.length,before);
 await restart();assert.equal((await ok('discover')).version,2);
});

test('durable task handles support completed results, human-reviewed input, no duplicate answers, and outcome-confirmed cancellation',async t=>{
 const {cfg,log,req,ok,restart}=await runFixture(t);
 assert.equal((await req('start',{name:'write',args:{}})).code,403);assert.equal(cfg.taskCalls,0);
 let op=await ok('start',{name:'status',args:{}});assert.equal(op.status,'working');assert.equal(op.task,true);
 await restart();assert.equal((await ok('pending')).items[0].handle,op.handle);
 cfg.taskStatus='input_required';await new Promise(r=>setTimeout(r,260));
 const poll=()=>ok('step',{handle:op.handle,action:'poll',revision:op.revision});
 op=await poll();assert.equal(op.questions[0].message,question.confirm.params.message);
 const response={handle:op.handle,action:'respond',revision:op.revision,responses:{confirm:{action:'accept',content:{include:false}}}};
 assert.equal((await req('step',{...response,responses:{confirm:{action:'accept',content:{include:'secret'}}}})).code,400);
 assert.equal(log.filter(x=>x.method==='tasks/update').length,0);
 op=await ok('step',response);assert.equal(op.status,'response_sent');
 assert.equal((await req('step',response)).code,409);
 assert.equal(log.filter(x=>x.method==='tasks/update').length,1);
 assert.deepEqual(log.find(x=>x.method==='tasks/update').params.inputResponses,{confirm:{action:'accept',content:{include:false}}});
 await new Promise(r=>setTimeout(r,260));op=await poll();assert.equal(op.status,'completed');assert.equal(op.result.content[0].text,'ready');
 cfg.taskStatus='working';const another=await ok('start',{name:'status',args:{}});
 op=await ok('step',{handle:another.handle,action:'cancel',revision:another.revision});assert.equal(op.status,'working');
 await new Promise(r=>setTimeout(r,260));op=await poll();assert.equal(op.status,'cancelled');
});

test('synchronous elicitation is bound to the original request; restricted forms can be declined and no challenge executes itself',async t=>{
 const {cfg,log,req,ok}=await runFixture(t);
 cfg.extension=false;cfg.syncMode=true;
 cfg.questions={choice:{method:'elicitation/create',params:{message:'Please enter a description',requestedSchema:{type:'object',properties:{description:{type:'string'}}}}}};
 const op=await ok('start',{name:'status',args:{subject:'ice'}});
 assert.equal(op.questions[0].supported,false);assert.equal(op.task,false);
 assert.equal((await req('step',{action:'respond',handle:op.handle,revision:op.revision,responses:{choice:{action:'accept',content:{description:'value'}}}})).code,400);
 const end=await ok('step',{action:'respond',handle:op.handle,revision:op.revision,responses:{choice:{action:'decline'}}});
 assert.equal(end.status,'completed');const calls=log.filter(m=>m.method==='tools/call');assert.equal(calls.length,2);assert.deepEqual(calls[1].params.arguments,calls[0].params.arguments);
 assert.equal(calls[1].params.requestState,'opaque-state');assert.deepEqual(calls[1].params.inputResponses,{choice:{action:'decline'}});
});

test('changed remote question and fresh tool authorization stop sending stale answers',async t=>{
 const {cfg,log,req,ok}=await runFixture(t);
 cfg.taskStatus='input_required';let op=await ok('start',{name:'status',args:{}});
 await new Promise(r=>setTimeout(r,260));op=await ok('step',{handle:op.handle,action:'poll',revision:op.revision});
 cfg.questions={confirm:{...question.confirm,params:{...question.confirm.params,message:'New question'}}};
 const send=()=>req('step',{action:'respond',handle:op.handle,revision:op.revision,responses:{confirm:{action:'accept',content:{include:true}}}});
 assert.equal((await send()).code,409);
 op=(await ok('pending')).items[0];cfg.tool={...tool,annotations:{readOnlyHint:false}};
 assert.equal((await send()).code,403);assert.equal(log.filter(x=>x.method==='tasks/update').length,0);
});
