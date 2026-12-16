import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import {gunzipSync} from 'node:zlib';
import {studioWav} from '../src/voice-studio.mjs';
import '../public/voice-portable.js';
import '../public/voice-output.js';
const {selectVoice,conserve,split,plainText}=globalThis.JarvisSpeech;
const local={name:'Daniel',lang:'en-GB',localService:true,voiceURI:'daniel'};
const remote={name:'Daniel',lang:'en-GB',localService:false,voiceURI:'cloud'};
const other={name:'US voice',lang:'en-US',default:true,localService:true};
const script=readFileSync('public/voice-output.js','utf8');
test('voice preference is limited to local services, including when voices change',()=>{
  assert.equal(selectVoice([remote,other,local]),local);
  assert.equal(selectVoice([remote,other,local],other.name),other);
  assert.equal(selectVoice([remote,other],'cloud'),other);
  assert.equal(selectVoice([remote]),undefined);
  assert.ok(conserve({thermalStatus:3}));
  assert.ok(conserve({memory:{percent:93}}));
  assert.ok(conserve({battery:{percent:12,charging:false}}));
  assert.ok(!conserve({battery:{percent:12,charging:true}}));
  assert.ok(!conserve(null));
});
test('speech cleans math, URLs, credential strings and fenced code, and avoids splitting Unicode pairs',()=>{
  assert.equal(plainText('18*24 = 432.'),'18 times 24 equals 432.');
  assert.equal(plainText('[Review](https://example.test/t) Bearer my_secret ```js\noops()```'),'Review credential omitted Code omitted.');
  const text='🧠'.repeat(450);
  const parts=split(text,165);assert.equal(parts.join(''),text);
  assert.ok(parts.every(s=>s.isWellFormed()&&s.length<=165));
});
test('actual portable synthesizer runs offline and generates distinct non-silent PCM16 clips from two inputs',async()=>{
  const raw=gunzipSync(readFileSync('dist/speech/flite-011.bin'));
  const hash=createHash('sha256').update(raw).digest('hex');
  assert.ok(readFileSync('public/voice-portable.js','utf8').includes(hash));
  const module=await WebAssembly.compile(raw);
  const say=text=>studioWav(Buffer.from(globalThis.JarvisPortableVoice.synthesize(module,text)));
  const x=say('Good morning. Ready when you are.'),y=say('Four hundred and thirty two.');
  assert.equal(x.rate,16000);assert.ok(x.pcm.length>16000&&x.pcm.some(v=>v>48));
  assert.ok(!x.pcm.equals(y.pcm));assert.throws(()=>say('x'.repeat(481)));
});
function setup({voices=[remote,local],host=false,battery,fetch}={}){
  const changes=[],spoken=[],warnings=[],requests=[],sources=[];
  const context=vm.createContext({AbortController,setTimeout,clearTimeout,performance,
    speechSynthesis:{getVoices(){return voices;},speak(u){spoken.push(u);u.onstart?.();},cancel(){}},
    SpeechSynthesisUtterance:class{constructor(text){this.text=text;}},
    fetch:async(url,init)=>{requests.push({url,init});return fetch(url,init);},
    AudioContext:class{
      state='running';
      createAnalyser(){return {fftSize:512,connect(){},disconnect(){},getByteTimeDomainData(a){a.fill(144);}};}
      decodeAudioData(){return {duration:1};}
      createBufferSource(){const s={connect(){},disconnect(){},start(){},stop(){s.stopped=true;}};sources.push(s);return s;}
      close(){this.state='closed';}
    }});
  vm.runInContext(script,context);
  const player=context.createJarvisSpeech({getToken:()=>host?'test':'',getTelemetry:()=>({battery}),
    onChange:(...v)=>changes.push(v),onProblem:m=>warnings.push(m)});
  return {player,changes,spoken,warnings,requests,sources};
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));
test('local device can interrupt an utterance and ignore its stale completion',async()=>{
  const {player,spoken,requests}=setup();
  let first=player.speak('One.'),end=spoken[0].onend;
  assert.ok(player.level()>0);
  const second=player.speak('Two.');
  end?.();await first;assert.ok(player.active);
  assert.equal(spoken[1].voice,local);assert.equal(requests.length,0);
  spoken[1].onend();await second;assert.equal(player.level(),0);player.dispose();
});
test('explicitly private and low-battery playback never contact the voice service',async()=>{
  for(const low of [false,true]){
    const {player,spoken,requests}=setup({host:true,battery:{percent:low?7:80}});
    const p=player.speak('Meeting.',{localOnly:!low});
    assert.equal(spoken.length,1);spoken[0].onend();await p;
    assert.equal(requests.length,0);player.dispose();
  }
});
test('late VoiceStudio responses cannot resume cancelled playback or trigger device fallback',async()=>{
  let deliver;
  const {player,requests,spoken}=setup({host:true,fetch:()=>new Promise(r=>deliver=r)});
  const p=player.speak('Old turn.');player.stop();
  assert.ok(requests[0].init.signal.aborted);
  deliver(Response.json({studio:{configured:true}}));await p;
  assert.equal(requests.length,1);assert.equal(spoken.length,0);player.dispose();
});
test('host failure retries the current phrase once on device, no cloud voice or duplicated requests', async()=>{
  const {player,spoken,requests}=setup({host:true,fetch:async u=>u.endsWith('status')?
    Response.json({studio:{configured:true}}):new Response(null,{status:503})});
  const p=player.speak('Ready.');await turn();
  assert.equal(spoken[0].voice,local);assert.equal(spoken.length,1);
  assert.equal(requests.length,2);assert.equal(requests[1].init.redirect,'error');
  spoken[0].onend();await p;player.dispose();
});
test('waveform feeds the neural signal during Web Audio playback and stops immediately', async()=>{
  const {player,sources,requests,spoken}=setup({host:true,fetch:async u=>u.endsWith('status')?
    Response.json({studio:{configured:true}}):new Response(new Uint8Array(100),{headers:{'Content-Type':'audio/wav'}})});
  const p=player.speak('Ready.');await turn();
  assert.equal(player.engine,'VoiceStudio');assert.ok(player.level()>.1);
  assert.deepEqual(JSON.parse(requests[1].init.body),{text:'Ready.',purpose:'conversation'});
  player.stop();await p;
  assert.ok(sources[0].stopped);assert.equal(spoken.length,0);assert.equal(player.level(),0);
  player.dispose();
});
