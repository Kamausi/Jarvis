import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync as read} from 'node:fs';
import vm from 'node:vm';

const ui=read('index.html','utf8');
const src=ui.split('<script id="jarvisChatClient">')[1].split('</script>')[0];
function setup({stream,token='host',spokenReplies='voice'}={}){
  const calls=[],events={},messages=[],prefs={spokenReplies,streamEnabled:true,aiEnabled:true};
  const state={connected:Boolean(token),token,session:[],files:{attached:[]},page:'chat',inference:{available:true},tasks:[]};
  const root=vm.createContext({localStorage:{getItem:()=>null,setItem(){}},setTimeout,clearTimeout,TextDecoder,AbortController,performance,
    addEventListener(){},document:{getElementById(){},querySelectorAll(){return [];},querySelector(){},
      addEventListener(type,fn){(events[type]??=[]).push(fn);}}});
  vm.runInContext(src,root);
  root.createJarvisCapture=()=>({cancel(){}});
  root.createJarvisSpeech=()=>({phase:'idle',speak(text,opts){calls.push([text,opts]);},stop(){},unlock(){},dispose(){}});
  const access={state,prefs,html:x=>x,ico:()=>'',tell:()=>{},render(){},api:async (path,method,body)=>{messages.push(body);return {};}};
  const voice=root.createJarvisVoice({...access,stopMeter(){},updateHud(){},telemetry:()=>null});
  const chat=root.createJarvisChat({...access,voice,stream:stream|| (async ()=>({reply:'Your reply.'}))});
  const tap=index=>events.click[0]({target:{closest:()=>({dataset:{say:String(index)},hasAttribute:()=>true})}});
  return {state,calls,voice,chat,tap,messages};
}
test('dictated questions read only completed text and keep speech metadata out of chat storage',async()=>{
  const c=setup({stream:async(data,emit)=>{
    emit('Sending a draft');assert.equal(c.calls.length,0);
    return {reply:'The result is 432.',usage:{privateTurn:true}};
  }});
  c.voice.dictated=true;
  await c.chat.send('What is 18 times 24?');
  assert.equal(c.calls.length,1);
  assert.equal(c.calls[0][0],'The result is 432.');
  assert.ok(c.voice.readButton(c.state.session[1],1));
  assert.equal(c.messages.length,0);
  assert.equal(c.voice.dictated,false);
});
test('private results wait for a tap and use only local playback',async()=>{
  for(const request of ['Show my tasks','Check my calendar tomorrow','How many unread emails do I have?']){
    const c=setup({spokenReplies:'always'});
    await c.chat.send(request);assert.equal(c.calls.length,0,request);
    await c.tap(1);assert.equal(c.calls.length,1);assert.equal(c.calls[0][1].localOnly,true);
  }
});
test('task previews, cancelled responses and chat resets cannot trigger audio',async()=>{
  const c=setup({token:'',spokenReplies:'always'});
  await c.chat.send('Add a task to buy milk');
  assert.match(c.chat.inline(c.state.session[1]),/data-chat-review/);
  assert.equal(c.voice.readButton(c.state.session[1],1),'');assert.equal(c.calls.length,0);
  for(const action of ['fresh','stop']){
    let finish;
    const d=setup({spokenReplies:'always',stream:()=>new Promise(r=>finish=r)});
    const p=d.chat.send('Tell me a joke');
    d.chat[action]();finish({reply:'Late answer.'});await p;
    assert.equal(d.calls.length,0);
  }
});
test('ordinary typing stays quiet, dashboard requests can ask for an audible answer',async()=>{
  const c=setup({token:''});
  await c.chat.send('What is 18 times 24?');assert.equal(c.calls.length,0);
  await c.chat.send('What is 12 times 5?',{dashboard:true});assert.equal(c.calls.length,1);
  assert.match(c.calls[0][0],/60/);
});
test('all three HTML copies carry the exact build inputs and never inline the WASM asset',()=>{
  for(const file of ['public/voice-output.js','public/voice-portable.js','public/voice-client.js','public/voice-capture.js']){
    assert.ok(src.includes(read(file,'utf8')),file);
  }
  assert.equal(read('dist/index.html','utf8'),ui);
  assert.equal(read('JARVIS_iPhone_Startup_Fix.html','utf8'),ui);
  assert.ok(Buffer.byteLength(ui)<1500000);
});
