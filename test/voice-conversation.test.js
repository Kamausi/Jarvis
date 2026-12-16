import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=['voice-detector','voice-conversation'].map(name=>
  readFileSync(new URL('../public/'+name+'.js',import.meta.url),'utf8'));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

// Keep the detector and session code intact. Only the browser I/O, recognizer,
// chat and clock are simulated, so the tests never need microphone permission.
function setup({loading,permission,transcripts=[],ask}={}){
  const log={contexts:0,closed:0,tracks:0,detached:0,recognizers:0,stops:0,
    ends:[],states:[],heard:[],questions:[],spoken:[],clips:[],held:[]};
  const timers=new Map(),rate=16000;
  const track={stop(){log.tracks++;}};
  let receive;
  const ctx=vm.createContext({
    AbortController,performance,Worker:class{},WebAssembly,
    document:{hidden:false},isSecureContext:true,location:{protocol:'https:'},
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},
    clearTimeout(fn){timers.delete(fn);},
    navigator:{mediaDevices:{async getUserMedia(opts){
      log.micOpts=opts;
      if(permission)await permission;
      return {getTracks:()=>[track]};
    }}},
    AudioContext:class{
      constructor(){log.contexts++;}
      sampleRate=rate;
      state='running';
      async resume(){}
      async close(){log.closed++;}
      createMediaStreamSource(){return {connect(){},disconnect(){log.detached++;}};}
    },
    JarvisAudioInput:{async recorder(s,onChunk){
      receive=onChunk;
      return {connect(){},disconnect(){log.detached++;}};
    }},
    JarvisLocalASR:{async open({signal,onProgress}){
      log.signal=signal;
      onProgress(.5);
      if(loading)await loading;
      return {
        async transcribe(pcm,rate){
          log.clips.push({rate,length:pcm.length});
          return transcripts.shift();
        },
        close(){log.recognizers++;}
      };
    }},
    JarvisPhrases:{normalize:text=>text}
  });
  for(const js of source)vm.runInContext(js,ctx);
  const speech={
    hold:value=>log.held.push(value),unlock(){},level:()=>.3,
    stop(){log.stops++;},
    speak(text,options){
      const playback=deferred();
      log.spoken.push({text,options,...playback});
      return playback.promise;
    }
  };
  const app=ctx.createJarvisConversation({
    speech,allowed:()=>true,onState:(phase,pct)=>log.states.push([phase,pct]),
    onEnd:(message,review)=>log.ends.push({message,review}),
    onHeard:text=>log.heard.push(text),
    async ask(text,signal){
      log.questions.push({text,signal});
      return ask?ask(text,signal):{answer:'Reply '+log.questions.length,owner:'chat'};
    }
  });
  function feed(seconds,voiced=false){
    for(let i=0;i<seconds*rate;i+=1024){
      const samples=new Float32Array(1024);
      if(voiced)for(let j=0;j<samples.length;j++){
        const theta=2*Math.PI*(i+j)/rate;
        samples[j]=(.10+.04*Math.sin(3*theta))*(Math.sin(185*theta)+.55*Math.sin(370*theta));
      }
      receive(samples);
    }
  }
  async function utterance(){
    feed(.4,true);
    feed(1.05);
    await tick();
  }
  function fire(ms){
    const timer=[...timers].find(([,delay])=>delay===ms);
    assert.ok(timer,'expected an active '+ms+' ms timeout');
    timer[0]();
  }
  function done(){
    assert.equal(app.active,false);
    assert.equal(app.mic,false);
    assert.equal(app.phase,'idle');
    assert.equal(log.closed,1);
    assert.equal(log.ends.length,1);
    assert.equal(timers.size,0);
    assert.equal(log.signal.aborted,true);
    assert.deepEqual(log.held,[true,false]);
  }
  return {app,ctx,log,timers,track,feed,utterance,fire,done};
}

test('One foreground microphone serves two turns and a local stop command',async()=>{
  const {app,log,feed,utterance,done}=setup({transcripts:['Hey Jarvis, current time?', 'Next meeting?', 'Jarvis, please stop listening.']});
  await app.start();
  await app.start();
  assert.equal(log.contexts,1);
  assert.equal(log.micOpts.audio.echoCancellation,true);
  assert.equal(log.micOpts.video,false);
  assert.equal(app.mic,true);
  assert.equal(app.phase,'listening');
  for(let i=0;i<2;i++){
    feed(.6);
    await utterance();
    assert.equal(app.phase,'reply');
    assert.equal(log.clips[i].rate,16000);
    assert.ok(log.clips[i].length>=1.5*16000&&log.clips[i].length<1.9*16000);
    const reply=log.spoken[i];
    assert.equal(reply.options.localOnly,true);
    assert.equal(reply.options.owner,'chat');
    reply.resolve(true);
    await tick();
    assert.equal(app.phase,'listening');
  }
  feed(.6);
  await utterance();
  done();
  assert.equal(log.tracks,1);
  assert.equal(log.detached,2);
  assert.equal(log.recognizers,1);
  assert.deepEqual(log.heard,['current time','Next meeting']);
  assert.deepEqual(log.questions.map(q=>q.text),log.heard);
  assert.equal(log.spoken.length,2);
  assert.match(log.ends[0].message,/conversation ended/i);
});

test('An interrupted playback that settles late cannot reset the new turn',async()=>{
  const {app,log,feed,utterance,done}=setup({transcripts:['What time is it','How cold is it']});
  await app.start();
  await utterance();
  assert.equal(app.phase,'reply');
  feed(.36,true);
  assert.equal(log.stops,1);
  assert.equal(app.phase,'hearing');
  assert.ok(app.level>0);
  log.spoken[0].resolve(false);
  await tick();
  assert.equal(app.phase,'hearing');
  feed(1.05);
  await tick();
  assert.equal(app.phase,'reply');
  assert.equal(log.spoken[1].text,'Reply 2');
  app.stop();
  log.spoken[1].resolve(true);
  await tick();
  done();
});

test('Review returns the original request and closes the microphone without playback',async()=>{
  const text='send a note';
  const {app,log,utterance,done}=setup({transcripts:[text],ask:()=>({review:text})});
  await app.start();
  await utterance();
  done();
  assert.equal(log.ends[0].review,text);
  assert.equal(log.spoken.length,0);
  assert.equal(log.tracks,1);
});

test('Silence, time limit and muted input each release the microphone',async()=>{
  for(const ms of [40000,300000,0]){
    const {app,log,track,fire,done}=setup();
    await app.start();
    if(ms)fire(ms);else track.onmute();
    app.stop();
    done();
    assert.equal(log.tracks,1);
    assert.equal(log.questions.length,0);
    assert.equal(track.onended,null);
    assert.equal(track.onmute,null);
  }
});

test('Stopping during transcription or chat discards late results and aborts pending requests',async()=>{
  for(const stage of ['transcribing','thinking']){
    const late=deferred();
    const {app,log,utterance,done}=setup({
      transcripts:[stage==='transcribing'?late.promise:'tell me the date'],
      ask:()=>late.promise
    });
    await app.start();
    await utterance();
    assert.equal(app.phase,stage);
    app.stop();
    late.resolve(stage==='transcribing'?'ignored':{answer:'ignored'});
    await tick();
    done();
    if(stage==='transcribing')assert.equal(log.questions.length,0);
    else assert.equal(log.questions[0].signal.aborted,true);
    assert.equal(log.spoken.length,0);
  }
});

test('Cancellation during pack loading closes a late recognizer without opening a microphone',async()=>{
  const loading=deferred();
  const {app,log,done}=setup({loading:loading.promise});
  const starting=app.start();
  await tick();
  assert.equal(app.phase,'loading');
  assert.deepEqual(log.states.at(-1),['loading',50]);
  app.stop();
  loading.resolve();
  await starting;
  done();
  assert.equal(log.recognizers,1);
  assert.equal(log.micOpts,undefined);
  assert.equal(log.tracks,0);
});

test('A late permission grant cannot revive a cancelled session',async()=>{
  const permission=deferred();
  const {app,log,done}=setup({permission:permission.promise});
  const starting=app.start();
  await tick();
  assert.equal(app.phase,'starting');
  assert.ok(log.micOpts);
  app.stop();
  permission.resolve();
  await starting;
  done();
  assert.equal(log.recognizers,1);
  assert.equal(log.tracks,1);
  assert.equal(log.detached,0);
});

test('The speaker tail, repeated reply and unknown words never create another chat request',async()=>{
  const {app,log,feed,utterance,done}=setup({transcripts:['first question','Reply 1','[unk]','']});
  await app.start();
  await utterance();
  log.spoken[0].resolve(true);
  await tick();
  feed(.24,true);
  assert.equal(app.phase,'listening');
  for(let i=0;i<3;i++){
    feed(.4);
    await utterance();
  }
  done();
  assert.match(log.ends[0].message,/no clear question/i);
  assert.equal(log.clips.length,4);
  assert.equal(log.questions.length,1);
  assert.equal(log.spoken.length,1);
});

test('Hidden pages cannot open a session or submit additional PCM',async()=>{
  const {app,ctx,log,feed,done}=setup();
  ctx.document.hidden=true;
  await app.start();
  assert.equal(log.contexts,0);
  ctx.document.hidden=false;
  await app.start();
  feed(.24,true);
  assert.equal(app.phase,'hearing');
  ctx.document.hidden=true;
  feed(1.1);
  done();
  assert.equal(log.tracks,1);
  assert.equal(log.clips.length,0);
  assert.equal(log.questions.length,0);
});
