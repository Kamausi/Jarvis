import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,chmod,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {inflateSync} from 'node:zlib';
import vm from 'node:vm';
import {createJarvisServer} from '../src/server.js';
import {guiConfig,parseGuiAction,selectedImage} from '../src/gui-model.mjs';

test('Sico actions follow the published envelope, bounds and action fields',()=>{
  const valid=(fields)=>'<think>observe UI</think><summary>review only</summary><tool_call>'+JSON.stringify(fields)+'</tool_call>';
  for(const action of [{action_type:'drag',start_coordinate:[0,0],end_coordinate:[999,1000]},{action_type:'input_text',text:'Notes'},{action_type:'status',goal_status:'infeasible'}]){
    assert.deepEqual(parseGuiAction(valid(action)),action);
  }
  for(const s of [
    valid({action_type:'click',coordinate:[1001,5]}),valid({action_type:'click',coordinate:[0,null]}),
    valid({action_type:'scroll',direction:'open'}),valid({action_type:'input_text',text:'a\ncmd'}),
    valid({action_type:'run_shell',text:'hello'}),valid({action_type:'answer',text:'ok',run:true}),
    '<tool_call>{"action_type":"answer","action_type":"wait"}</tool_call>',
    valid({action_type:'wait'})+valid({action_type:'wait'}),
    '<think><tool_call>{"action_type":"wait"}</tool_call></think>'+valid({action_type:'wait'}),
  ])assert.throws(()=>parseGuiAction(s),{status:502});
  assert.equal(guiConfig({}),null);
  assert.equal(guiConfig({JARVIS_GUI_ORIGIN:'http://127.0.0.1',JARVIS_GUI_DEVICE:'ABC12345'}).device,'ABC12345');
  assert.throws(()=>guiConfig({JARVIS_GUI_ORIGIN:'https://example.org'}));
  assert.throws(()=>guiConfig({JARVIS_GUI_ORIGIN:'http://127.0.0.1',JARVIS_GUI_DEVICE:'a-device'}));
});

async function listen(server,t){
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return 'http://127.0.0.1:'+server.address().port;
}
async function fixture(t, options={}){
  const dir=await mkdtemp(path.join(os.tmpdir(),'gui-review-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let reply={model:'sico',choices:[{finish_reason:'stop',message:{content:'<tool_call>{"action_type":"click","coordinate":[500,500]}</tool_call>'}}]};
  const calls=[];
  const origin=await listen(createServer(async(req,res)=>{
    const parts=[];for await(const p of req)parts.push(p);
    calls.push({path:req.url,authorization:req.headers.authorization,body:JSON.parse(Buffer.concat(parts))});
    res.setHeader('content-type','application/json');res.end(JSON.stringify(reply));
  }),t);
  const host=await listen(createJarvisServer({config:{authMode:'development',devToken:'local-gui',dataDir:dir,guiOrigin:origin,guiModel:'sico',guiKey:'only-on-host',...options}}),t);
  const raw=(endpoint,body,authorized=true)=>fetch(host+'/api/gui/'+endpoint,{method:body?'POST':'GET',
    headers:{'content-type':'application/json',...(authorized?{authorization:'Bearer local-gui'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  return {raw,dir,calls,setReply:newValue=>reply=newValue};
}

test('authenticated selected frame reaches the configured multimodal wire, with exact RGB and no source metadata',async t=>{
  const {raw,calls,setReply}=await fixture(t);
  const body={revision:5,width:2,height:1,rgb:Buffer.from([9,0,4,1,2,3]).toString('base64'),goal:'Open Notes.'};
  assert.equal((await raw('propose',body,false)).status,401);
  assert.equal((await raw('propose',{...body,width:10000})).status,400);
  assert.equal((await raw('propose',{...body,run:true})).status,400);
  assert.equal(calls.length,0);
  const res=await raw('propose',body);assert.equal(res.status,200);
  const data=await res.json();assert.deepEqual(data.action,{action_type:'click',coordinate:[500,500]});
  assert.equal(data.revision,5);assert.equal(data.mode,'manual');assert.equal(data.proposal,undefined);
  const request=calls[0];assert.equal(request.path,'/v1/chat/completions');assert.equal(request.authorization,'Bearer only-on-host');
  const source=request.body.messages[1].content;
  assert.match(source[0].text,/Open Notes/);
  const png=Buffer.from(source[1].image_url.url.split(',')[1],'base64');assert.equal(png.readUInt32BE(16),2);
  assert.deepEqual([...inflateSync(png.subarray(41,41+png.readUInt32BE(33)))],[0,9,0,4,1,2,3]);
  assert.doesNotMatch(JSON.stringify(data),/only-on-host|<think>|<summary>/);
  const choice={finish_reason:'stop',message:{content:'<tool_call>{"action_type":"wait"}</tool_call>'}};
  for(const v of [{model:'other',choices:[choice]},{model:'sico',choices:[{...choice,finish_reason:'length'}]}]){
    setReply(v);assert.equal((await raw('propose',body)).status,502);
  }
  assert.equal((await raw('practice/open',{})).status,503);
});

test('emulator boundary binds a server-held proposal to one user-visible stage, blocks stale clicks and reads the new state',async t=>{
  const {raw,dir}=await fixture(t,{guiDevice:'emulator-5554'});
  const stateFile=path.join(dir,'practice.json');
  const frame=selectedImage({width:480,height:600,rgb:Buffer.alloc(480*600*3).toString('base64')});
  const initial={session:'00000000-1234-1234-1234-000000000000',revision:0,stage:'notes',png:frame.toString('base64')};
  await writeFile(stateFile,JSON.stringify(initial));
  const binary=path.join(dir,'adb');
  await writeFile(binary,`#!/usr/bin/env node
const fs=require('node:fs');
const file=${JSON.stringify(stateFile)};
const state=JSON.parse(fs.readFileSync(file));
const args=process.argv.slice(2);
if(args.slice(0,4).join(' ')!=='-s emulator-5554 shell am')process.exit(1);
if(args[4]==='start'){
 if(args.at(-1)!=='dev.jarvis.os/.JarvisGuiPracticeActivity')process.exit(1);
 process.stdout.write('Status: ok');process.exit(0);
}
if(args.slice(4,9).join(' ')!=='broadcast -a dev.jarvis.os.GUI_PRACTICE -p dev.jarvis.os')process.exit(1);
const arg=k=>args[args.indexOf(k)+1];
if(arg('operation')==='click'){
 if(arg('session')!==state.session || Number(arg('revision'))!==state.revision || arg('x')!=='500'||arg('y')!=='500'){
  process.stdout.write('Broadcast completed: result=0');process.exit(0);
 }
 state.revision++;state.stage=state.stage==='notes'?'opened':'pinned';fs.writeFileSync(file,JSON.stringify(state));
}
process.stdout.write('Broadcast completed: result=1, data="'+Buffer.from(JSON.stringify(state)).toString('base64')+'"');
`);await chmod(binary,0o700);
 const old=process.env.PATH;process.env.PATH=dir+path.delimiter+old;t.after(()=>process.env.PATH=old);
 const call=async(route,b)=>{const r=await raw('practice/'+route,b);return {code:r.status,data:await r.json()};};
 const open=await call('open',{});assert.equal(open.code,200);
 const binding=frame=>({digest:frame.digest,revision:frame.revision});
 let target=binding(open.data.frame);
 const proposal=async()=>(await call('propose',target)).data.proposal;
 assert.equal((await call('apply',{...target,proposal:'invented'})).code,409);
 const first=await proposal();
 const applied=await call('apply',{...target,proposal:first});assert.equal(applied.data.verified,true);assert.equal(applied.data.frame.stage,'opened');
 assert.equal((await call('apply',{...target,proposal:first})).code,409);
 target=binding(applied.data.frame);const pending=await proposal();
 await writeFile(stateFile,JSON.stringify({...initial,stage:'pinned',revision:2}));
 assert.equal((await call('apply',{...target,proposal:pending})).code,409);
 assert.equal((await call('inspect',{})).data.frame.stage,'pinned');
 assert.equal((await call('release',{})).code,200);
 assert.equal((await call('inspect',{})).code,409);
});

test('new goals, new observations and sign-out invalidate a pending dashboard action',async()=>{
 const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
 const code=html.slice(html.indexOf('function createFrameReview()'),html.indexOf('async function opsCaptureScreen()'));
 const events={};let release;
 const scope=vm.createContext({AbortController,Uint8Array,document:{addEventListener(k,cb){events[k]=cb;},querySelector(){return null;}},
   state:{connected:true,token:'test',page:'other'},ops:{},fetch:()=>new Promise(r=>release=r)});
 vm.runInContext(code,scope);
 for(const change of ['beginFrameSelection()','edited','clearFrameReview()']){
  vm.runInContext("frameReview.loading=false;guiReview.practice={goal:'Pin a note',frame:{revision:4,digest:'frame',stage:'notes'}};",scope);
  const running=vm.runInContext("guiCommand('propose')",scope);
  if(change==='edited')events.input({target:{id:'frameGoal',value:'Changed'}});
  else vm.runInContext(change,scope);
  release({ok:true,json:async()=>({proposal:'obsolete',revision:4,digest:'frame'})});await running;
  assert.equal(vm.runInContext('guiReview.proposal',scope),null);
 }
});

test('paired model comparison submits identical PNGs and tasks, alternating order and scoring actual replies',async t=>{
 const {compareGuiModels}=await import('../scripts/compare-gui-models.mjs');
 const observations=[];
 const mock=async id=>listen(createServer(async(req,res)=>{
  const parts=[];for await(const p of req)parts.push(p);
  const body=JSON.parse(Buffer.concat(parts)),content=body.messages[1].content;
  observations.push({id,data:content[1].image_url.url,goal:content[0].text});
  const action=content[0].text.includes('status word')?{action_type:'answer',text:id==='a'?'Pinned':'Unknown'}:{action_type:'click',coordinate:[500,460]};
  res.setHeader('content-type','application/json');res.end(JSON.stringify({model:id,choices:[{finish_reason:'stop',message:{content:'<tool_call>'+JSON.stringify(action)+'</tool_call>'}}]}));
 }),t);
 const a=await mock('a'),b=await mock('b');
 const result=await compareGuiModels([{model:'a',origin:a},{model:'b',origin:b}]);
 assert.equal(observations.length,8);
 for(let i=0;i<8;i+=2){assert.equal(observations[i].goal,observations[i+1].goal);assert.equal(observations[i].data,observations[i+1].data);}
 assert.equal(observations[0].id,'a');assert.equal(observations[2].id,'b');
 assert.equal(result.results[0].passed,2);assert.equal(result.results[1].passed,1);
});
