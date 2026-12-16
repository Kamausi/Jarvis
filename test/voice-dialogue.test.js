import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
const script=readFileSync('dist/index.html','utf8').split('<script id="jarvisChatClient">')[1].split('</script>')[0];
function setup(connected=false,handler=async()=>({reply:'A short answer.'})){
  const ctx=vm.createContext({document:{addEventListener(){},getElementById(){}},AbortController,clearTimeout});
  vm.runInContext(script,ctx);
  const state={connected,page:'dashboard',session:[],token:connected?'host':'',files:{attached:[]},inference:{available:connected}};
  const calls=[];
  const api=(...args)=>{calls.push(args);return handler(...args);};
  const chat=ctx.createJarvisChat({state,prefs:{aiEnabled:true},api});
  const turn=chat.voiceSession();
  const ctrl=new AbortController();
  const ask=q=>turn.ask(ctx.JarvisPhrases.normalize(q),ctrl.signal);
  return {turn,ask,ctrl,state,calls,chat,ctx};
}
test('Voice mode resolves local speech and arithmetic without a host, history write or outside service',async()=>{
  const {ask,calls,state}=setup();
  assert.match((await ask('what is eighteen times twenty four')).answer,/ = 432\./);
  assert.match((await ask('divide that by six')).answer,/ = 72\./);
  assert.match((await ask('repeat that')).answer,/ = 72\./);
  assert.match((await ask('multiply that by two')).answer,/ = 144\./);
  assert.match((await ask('convert ten kilometers to meters')).answer,/10,?000/);
  assert.match((await ask('what time is it')).answer,/\d\d:\d\d/);
  assert.equal(calls.length,0);
  assert.equal(state.session.length,12);assert.ok(state.session.every(m=>m.privateTurn));
});
test('Account lookups, external requests and mutations wait for typed review',async()=>{
  const {ask,calls,state,chat}=setup(true);
  for(const q of ['check my calendar tomorrow','what is the weather in Toronto','show my tasks','approve','check my inbox','add a task to buy bread']){
    assert.equal((await ask(q)).review,q);
  }
  assert.equal(calls.length,0);assert.equal(state.session.length,0);
  state.files.attached=['a'];assert.equal(chat.voiceReady(),false);
  state.files.attached=[];state.memoryChatProject='Work';assert.equal(chat.voiceReady(),false);
  state.memoryChatProject=null;state.pending=true;assert.equal(chat.voiceReady(),false);
  assert.equal(await ask('write a poem'),undefined);
});
test('General speech uses only this voice session, eligible host and no tool fields',async()=>{
  const {ask,calls,state}=setup(true);
  state.session.push({role:'assistant',content:'private previous chat'});
  await ask('tell me a story');await ask('continue the story');
  assert.equal(calls.length,2);
  const [path,verb,data,auth,signal]=calls[1];
  assert.equal(path,'/api/assistant');assert.equal(verb,'POST');assert.equal(auth,true);
  assert.equal(data.handsFree,true);assert.equal(data.inferenceScope,'host');assert.equal(signal.aborted,false);
  assert.equal(data.messages.length,3);assert.equal(data.messages[0].content,'tell me a story');
  assert.doesNotMatch(JSON.stringify(data),/private previous chat|fileRefs|tools|memoryProject/);
});
test('Aborted, replaced or sensitive answers never reach hands-free playback',async()=>{
  for(const action of ['abort','switch','reset','recall','auth']){
    let release;
    const {ask,ctrl,state}=setup(true,()=>new Promise(r=>release=r));
    const task=ask('write me a poem');
    if(action==='abort')ctrl.abort();
    if(action==='switch')state.token='different-person';
    if(action==='reset')state.session=[];
    release({reply:'late reply',usage:{memoryRecall:action==='recall'},auth:action==='auth'});
    assert.equal(await task,undefined,action);assert.equal(state.session.length,0);
  }
});
test('Model chunks match the complete shipped English model and the dashboard does not preload it',()=>{
  const hash=createHash('sha256');
  for(const n of [0,1,2])hash.update(readFileSync('dist/speech/en015-'+n+'.bin'));
  assert.equal(hash.digest('hex'),'f0b24bb92a48ca575b6a96500d6b543f0f079c573dfe85bbe16001fc0404e1d8');
  for(const file of ['voice-phrases','voice-detector','voice-local-asr','voice-conversation'])
    assert.ok(script.includes(readFileSync('public/'+file+'.js','utf8')));
  assert.ok(!script.includes('en015-0.bin'));
  const worker=readFileSync('dist/speech/vosk-008.js');
  const sw=readFileSync('dist/sw.js','utf8');
  assert.ok(sw.includes(createHash('sha256').update(worker).digest('hex')));
  assert.ok(sw.includes(String(worker.length)));
});
