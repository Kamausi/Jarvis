import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const sandbox={};
runInNewContext(readFileSync(new URL('../public/voice-detector.js',import.meta.url),'utf8'),sandbox);
const {createVoiceDetector}=sandbox;
const tau=2*Math.PI;
function vowel(t){
  return (.1+.04*Math.sin(tau*3*t))*(Math.sin(tau*185*t)+.55*Math.sin(tau*370*t));
}
function run(rate,signal,{playing=false,delay=0,echo=false,block=1024,duration=2.5,
  detector=createVoiceDetector({sampleRate:rate})}={}){
  const events=[],silence=new Float32Array(block),queue=[];
  let output=.31;
  for(let i=0;i<duration*rate;i+=block){
    const data=Float32Array.from({length:block},(_,j)=>signal((i+j)/rate));
    if(echo){
      const rms=Math.sqrt(data.reduce((sum,x)=>sum+x*x,0)/block);
      output=echo==='smooth' ? .48*output+.52*Math.min(1,5.5*rms) : Math.min(1,3*rms);
    }
    queue.push(data);
    const input=queue.length>delay ? queue.shift() : silence;
    const event=detector.feed(input,{playing,outputLevel:output});
    assert.ok(event.level>=0&&event.level<=1);
    if(event.interrupt)assert.ok(event.started&&playing);
    if(event.started||event.ended)
      events.push({type:event.ended?'end':event.interrupt?'interrupt':'start',at:(i+block)/rate});
  }
  return events;
}

for(const rate of [16000,44100,48000]){
  test(`Voice onsets and endpoints at ${rate} Hz are single, time-based events`,()=>{
    const signal=t=>t<1.2?vowel(t):0;
    for(const playing of [false,true]){
      const events=run(rate,signal,{playing});
      assert.deepEqual(events.map(e=>e.type),[playing?'interrupt':'start','end']);
      assert.ok(events[0].at>=(playing ? .16 : .10)&&events[0].at<=.21);
      assert.ok(events[1].at>=2.12&&events[1].at<2.24);
    }
    assert.deepEqual(run(rate,signal,{playing:true,echo:true}),[]);
    assert.deepEqual(run(rate,t=>.11*signal(t),{playing:true}),[]);
  });
}

test('Rejects short taps, DC, stationary tones and broadband noise',()=>{
  let seed=1024;
  const noise=()=>((seed=seed*16807%2147483647)/2147483647-.5)*.4;
  for(const signal of [t=>t%1<.032?vowel(t):0,()=>.6,t=>.4*Math.sin(tau*440*t),noise]){
    assert.deepEqual(run(48000,signal),[]);
  }
});

test('Speech fixture triggers amid playback unless its envelope follows the output',()=>{
  const wav=readFileSync(new URL('../docs/portable-english.wav',import.meta.url));
  assert.equal(wav.readUInt32LE(24),16000);
  const signal=t=>{
    const offset=44+2*Math.floor(t*16000);
    return offset<wav.length?wav.readInt16LE(offset)/32768:0;
  };
  for(const rate of [16000,48000]){
    for(const [playing,expected] of [[false,'start'],[true,'interrupt']]){
      const events=run(rate,signal,{playing,duration:7});
      assert.deepEqual(events.map(e=>e.type),[expected,'end']);
      assert.ok(events[0].at<.47);
    }
    for(const [echo,delay] of [[true,0],[true,2],['smooth',0]]){
      assert.deepEqual(run(rate,signal,{playing:true,echo,delay,duration:7}),[],JSON.stringify({rate,echo,delay}));
    }
  }
});

test('Playback can stop on interruption without retriggering the same speech',()=>{
  const detector=createVoiceDetector({sampleRate:48000});
  const opts={detector,block:128,duration:.4};
  assert.deepEqual(run(48000,vowel,{...opts,playing:true}).map(e=>e.type),['interrupt']);
  assert.deepEqual(run(48000,vowel,opts),[]);
  assert.deepEqual(run(48000,()=>0,{...opts,duration:1}).map(e=>e.type),['end']);
  assert.deepEqual(run(48000,vowel,opts).map(e=>e.type),['start']);
  detector.reset();
  assert.deepEqual(run(48000,vowel,opts).map(e=>e.type),['start']);
  assert.equal(detector.feed(new Float32Array([-.5,.5])).level,.5);
  assert.throws(()=>createVoiceDetector({sampleRate:0}),/sample rate/);
});
