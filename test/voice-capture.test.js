import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {resolveObjectURL} from 'node:buffer';
import {readFileSync} from 'node:fs';
import {wavInput} from '../src/realtime-voice.mjs';

const source=readFileSync('public/voice-capture.js','utf8');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function setup(opts={}){
  let token=opts.token??'session', micCount=0, closed=0, stopped=0, node;
  const track={stop(){stopped++;}}, stream={getTracks:()=>[track]};
  const states=[],levels=[],transcripts=[],errors=[],requests=[],timers=new Map();
  let Processor;
  const ctx=vm.createContext({
    AbortController,Blob,URL,document:opts.document,
    setTimeout(fn,delay){timers.set(fn,delay);return fn;},
    clearTimeout(fn){timers.delete(fn);},
    isSecureContext:opts.secure??true,
    SpeechRecognition:opts.recognition,
    navigator:{language:'en-CA',mediaDevices:{getUserMedia:async()=>{
      micCount++;
      if(opts.permission)await opts.permission;
      return stream;
    }}},
    fetch:async(url,args)=>{
      requests.push({url,...args});
      if(url==='/api/voice/status'){
        if(opts.lookup)await opts.lookup;
        return Response.json(opts.status??{studio:{transcribe:true},configured:true});
      }
      if(opts.transcript)await opts.transcript;
      return Response.json({transcript:'   Test sentence.  '});
    },
    AudioWorkletNode:opts.worklet?class{
      constructor(context,name){
        assert.equal(name,'jarvis-input');
        node=this;this.port={close(){}};
        const processor=new Processor();
        processor.port={postMessage:(data,transfer)=>this.port.onmessage?.({data:structuredClone(data,{transfer})})};
        this.input=data=>{
          for(let i=0;i<data.length&&this.port.onmessage;i+=128)
            assert.equal(processor.process([[data.subarray(i,i+128)]]),true);
        };
      }
      connect(){}disconnect(){}
    }:undefined,
    AudioContext:class{
      sampleRate=opts.rate||44100;
      state='running';
      audioWorklet=opts.worklet?{async addModule(url){
        await opts.worklet;
        vm.runInNewContext(await resolveObjectURL(url).text(),{
          AudioWorkletProcessor:class{},
          registerProcessor:(name,p)=>{assert.equal(name,'jarvis-input');Processor=p;}
        });
      }}:null;
      async resume(){}
      createMediaStreamSource(){return {connect(){},disconnect(){}};}
      createScriptProcessor(){
        node={connect(){},disconnect(){},input(data){this.onaudioprocess({inputBuffer:{getChannelData:()=>data}});}};
        return node;
      }
      async close(){closed++;}
    }
  });
  vm.runInContext(source,ctx);
  const capture=ctx.createJarvisCapture({getToken:()=>token,onState:x=>states.push(x),onLevel:x=>levels.push(x),
    onTranscript:x=>transcripts.push(x),onError:x=>errors.push(x)});
  return {capture,states,levels,transcripts,errors,requests,track,timers,
    input:(n,x)=>node.input(new Float32Array(n).fill(x)),changeToken:()=>{token='different';},
    get media(){return {micCount,closed,stopped};},get processor(){return Processor;}};
}

test('host capture uses authenticated VoiceStudio, converts 44.1 kHz to bounded PCM16 and disconnects before transcription',async()=>{
  const write=Promise.withResolvers();
  const c=setup({transcript:write.promise});
  assert.deepEqual(c.media,{micCount:0,closed:0,stopped:0});
  assert.equal(c.requests.length,0);
  await c.capture.start();await c.capture.start();
  c.input(22050,.5);c.input(22050,-.5);
  const sent=c.capture.finish();
  await c.capture.finish();
  assert.equal(c.capture.active,true);
  assert.deepEqual(c.media,{micCount:1,closed:1,stopped:1});
  assert.deepEqual(c.requests.map(r=>[r.url,r.method]),[
    ['/api/voice/status','GET'],['/api/voice/studio-transcribe','POST']]);
  for(const r of c.requests){
    assert.equal(r.headers.Authorization,'Bearer session');
    assert.equal(r.redirect,'error');assert.equal(r.mode,'same-origin');
  }
  assert.equal(c.requests[1].headers['Content-Type'],'audio/wav');
  const {pcm,rate,durationMs}=wavInput(Buffer.from(c.requests[1].body));
  assert.equal(rate,16000);assert.equal(durationMs,1000);
  assert.equal(pcm.readInt16LE(0),16384);assert.equal(pcm.readInt16LE(31998),-16384);
  write.resolve();await sent;
  assert.equal(c.capture.active,false);
  assert.deepEqual(c.states,['starting','listening','transcribing','idle']);
  assert.deepEqual(c.transcripts,['Test sentence.']);assert.deepEqual(c.errors,[]);
  assert.equal(c.levels[0],.5);assert.equal(c.levels.at(-1),0);assert.equal(c.timers.size,0);
});
test('worklet automatically stops after speech then silence and falls back to configured realtime service',async()=>{
  const c=setup({worklet:true,status:{configured:true,studio:{transcribe:false}},rate:48000});
  await c.capture.start();assert.ok(c.processor);c.input(72000,0);assert.equal(c.requests.length,1);
  c.input(9600,.2);c.input(61000,0);await tick();
  assert.equal(c.requests[1].url,'/api/voice/transcribe');
  assert.deepEqual(c.transcripts,['Test sentence.']);assert.equal(c.media.stopped,1);
});
test('28-second bound caps WAV input and silence never leaves the mic',async()=>{
  const c=setup({rate:16000});
  await c.capture.start();c.input(16000*29,.25);await tick();
  assert.equal(wavInput(Buffer.from(c.requests[1].body)).durationMs,28000);
  await c.capture.start();c.input(16000,0);await c.capture.finish();
  assert.match(c.errors[0],/No speech/);assert.equal(c.requests.length,3);assert.equal(c.media.stopped,2);
  await c.capture.start();c.input(16000,.2);
  [...c.timers].find(([,duration])=>duration===28000)[0]();await tick();
  assert.equal(c.requests.length,5);assert.equal(c.media.stopped,3);assert.equal(c.timers.size,0);
});
test('a late grant, endpoint lookup, worklet load or transcript cannot revive a cancelled capture',async()=>{
  for(const key of ['permission','lookup','worklet','transcript']){
    const deferred=Promise.withResolvers();
    const c=setup({[key]:deferred.promise});
    const start=c.capture.start();await tick();
    if(key==='transcript'){c.input(16384,.5);void c.capture.finish();}
    c.capture.cancel();deferred.resolve();await start;await tick();
    assert.equal(c.capture.active,false);assert.deepEqual(c.transcripts,[]);assert.deepEqual(c.errors,[]);
    assert.equal(c.media.closed,1);assert.equal(c.media.stopped,key==='lookup'?0:1);
    assert.equal(c.requests.length,key==='transcript'?2:1);
    if(key==='transcript')assert.equal(c.requests[1].signal.aborted,true);
    assert.equal(c.timers.size,0);
  }
});
test('account change or microphone loss discards the recording',async()=>{
  const c=setup();await c.capture.start();c.input(12000,.3);
  c.changeToken();await c.capture.finish();assert.equal(c.requests.length,1);
  assert.equal(c.media.stopped,1);assert.deepEqual(c.transcripts,[]);
  await c.capture.start();c.track.onended();assert.match(c.errors[0],/disconnected/);
  assert.equal(c.media.stopped,2);assert.equal(c.requests.length,2);
});
test('never invokes default web speech on an insecure page, unavailable local pack or unverified engine',async()=>{
  let count=0;
  class Legacy{start(){count++;}}
  class Missing extends Legacy{processLocally=false;static async available(){return 'downloadable';}}
  class Ignored extends Legacy{static async available(){return 'available';}}
  for(const recognition of [Legacy,Missing,Ignored,undefined]){
    const c=setup({recognition,status:{configured:false}});
    await c.capture.start();
    assert.equal(c.media.micCount,0);assert.equal(count,0);assert.match(c.errors[0],/keyboard dictation/);
    assert.equal(c.capture.active,false);assert.equal(c.requests.length,1);
  }
  const c=setup({secure:false});await c.capture.start();assert.equal(c.requests.length,0);
  assert.match(c.errors[0],/HTTPS/);
});
test('verified offline Web Speech works with no server, requires final result and ignores late events',async()=>{
  let rec;
  class Local{
    processLocally=false;
    static async available(options){
      assert.equal(options.processLocally,true);
      return options.langs[0]==='en-US'?'available':'unavailable';
    }
    start(){rec=this;this.onstart();}
    stop(){}
    abort(){}
  }
  const c=setup({token:'',recognition:Local});await c.capture.start();
  assert.equal(rec.processLocally,true);assert.equal(rec.lang,'en-US');assert.equal(c.requests.length,0);
  const event=final=>({results:[Object.assign([{transcript:'hello'}],{isFinal:final})]});
  rec.onresult(event(false));assert.deepEqual(c.transcripts,[]);
  await c.capture.finish();rec.onresult(event(true));
  assert.deepEqual(c.transcripts,['hello']);assert.equal(c.capture.active,false);
  await c.capture.start();const late=rec.onresult;c.capture.cancel();late(event(true));
  assert.deepEqual(c.transcripts,['hello']);assert.equal(c.timers.size,0);
});

test('audio worklet transfers complete 1024-sample blocks without echo or detached buffer reuse',async()=>{
  const c=setup({worklet:true,rate:16000});
  await c.capture.start();
  c.input(128,.125);assert.equal(c.levels.length,0);
  c.input(896,.125);c.input(1024,-.75);
  assert.deepEqual(c.levels,[.125,.75]);
  await c.capture.finish();
  const {pcm}=wavInput(Buffer.from(c.requests[1].body));
  assert.equal(pcm.readInt16LE(0),4096);
  assert.equal(pcm.readInt16LE(2048),-24576);
  assert.deepEqual(c.errors,[]);
});
test('permission denial releases the context without posting audio or starting browser recognition',async()=>{
  const permission=Promise.withResolvers();
  const c=setup({permission:permission.promise});
  const start=c.capture.start();await tick();
  permission.reject(new DOMException('ignored','NotAllowedError'));await start;
  assert.equal(c.capture.active,false);assert.equal(c.requests.length,1);
  assert.equal(c.media.closed,1);assert.match(c.errors[0],/Allow microphone/);
});

test('moving the page to the background drops the recording without sending',async()=>{
  const document=new EventTarget();
  const c=setup({document});
  await c.capture.start();c.input(4800,.25);
  document.hidden=true;document.dispatchEvent(new Event('visibilitychange'));
  await c.capture.start();
  assert.equal(c.capture.active,false);assert.equal(c.requests.length,1);
  assert.equal(c.media.stopped,1);assert.equal(c.timers.size,0);
  assert.deepEqual(c.errors,[]);
});
