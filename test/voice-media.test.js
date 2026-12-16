import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {wavInput} from '../src/realtime-voice.mjs';
import {voiceMedia} from '../scripts/voice-media.mjs';

function tone(rate = 16000) {
  const bytes = rate / 5; // 100 ms
  const b = Buffer.alloc(44 + bytes);
  b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16,16); b.writeUInt16LE(1,20); b.writeUInt16LE(1,22);
  b.writeUInt32LE(rate,24); b.writeUInt32LE(rate * 2,28);
  b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write('data',36);
  b.writeUInt32LE(bytes,40); b.fill(0x42,44);
  return b;
}

async function fixture(t, reply = () => tone()) {
  const dir = await mkdtemp(path.join(tmpdir(),'voice-media-'));
  const calls = [], file = name => path.join(dir,name);
  const host = createServer(async (req,res) => {
    const body = [];
    for await (const part of req) body.push(part);
    calls.push({path:req.url,method:req.method,token:req.headers.authorization,...JSON.parse(Buffer.concat(body))});
    res.setHeader('Content-Type','audio/wav');
    res.end(reply(res,calls.length));
  });
  await new Promise(resolve => host.listen(0,'127.0.0.1',resolve));
  t.after(async () => {
    host.closeAllConnections();
    await new Promise(resolve => host.close(resolve));
    await rm(dir,{recursive:true,force:true});
  });
  const env = {JARVIS_PORT:String(host.address().port),JARVIS_VOICE_TOKEN:'unit-test-only'};
  return {calls,file,dir,env,run:(...args)=>voiceMedia(args,env)};
}
const srt = '1\r\n00:00:00,125 --> 00:00:00,250\r\nHello\r\nthere.\r\n\r\n2\r\n00:00:00,500 --> 00:00:00,750\r\nWelcome.';
test('voice media batch sends bounded scripts and exact purpose, preserves cue timing and silence', async t => {
  const {run,calls,file} = await fixture(t);
  const source = '🌎'.repeat(400)+' Thank you.';
  await writeFile(file('hello.txt'),source);
  await writeFile(file('lesson.srt'),srt);
  await run('--purpose','commercial',file('hello.txt'),file('hello.wav'),file('lesson.srt'),file('lesson.wav'));
  assert.ok(calls.length>3);
  assert.ok(calls.every(c=>c.path==='/api/voice/speech' && c.method==='POST' && c.token==='Bearer unit-test-only' &&
    c.purpose==='commercial' && c.text.length<=500 && c.text.isWellFormed()));
  assert.equal(calls.slice(0,-2).map(c=>c.text).join('').replaceAll(' ',''),source.replaceAll(' ',''));
  assert.deepEqual(calls.slice(-2).map(c=>c.text),['Hello there.','Welcome.']);
  const track = wavInput(await readFile(file('lesson.wav')));
  assert.equal(track.durationMs,750);
  for(const [ms,sample] of [[0,0],[124,0],[125,66],[224,66],[225,0],[499,0],[500,66],[600,0],[749,0]]){
    assert.equal(track.pcm[ms*32],sample);
  }
  assert.ok(wavInput(await readFile(file('hello.wav'))).durationMs>=200);
  if(process.platform!=='win32') assert.equal((await stat(file('hello.wav'))).mode & 0o777,0o600);
});
test('preflight rejects bad input, missing purpose, missing credentials, remote port and overwrites before synthesis', async t => {
  const {file,run,calls,env}=await fixture(t);
  const a=file('a.txt'), b=file('b.wav'), bad=file('bad.srt');
  await writeFile(a,'Read this.');
  await assert.rejects(run(a,b),/purpose/);
  await assert.rejects(run('--purpose','conversation',a,b),/purpose/);
  await assert.rejects(voiceMedia(['--purpose','personal',a,b],{}),/TOKEN/);
  await assert.rejects(voiceMedia(['--purpose','personal',a,b],{...env,JARVIS_PORT:'3000@example.org'}),/port/i);
  for(const invalid of [srt.replace(',500',',200'),srt.replace('00:00:00,750','00:80:00,750'),'broken']) {
    await writeFile(bad,invalid);
    await assert.rejects(run('--purpose','personal',a,b,bad,file('test.wav')),/cue|SRT/i);
  }
  await writeFile(b,'original');
  await assert.rejects(run('--purpose','personal',a,b),/exist/i);
  assert.equal(await readFile(b,'utf8'),'original');
  assert.equal(calls.length,0);
});
for(const [name,reply] of [
  ['model policy refusal',res=>{res.statusCode=403; return 'sensitive';}],
  ['malformed audio',()=>Buffer.from('fake audio')],
  ['changed sample rate',(_,n)=>tone(n===1?16000:8000)],
  ['oversize speech for cue',()=>tone()]
]){
  test('no published or temporary track after '+name,async t=>{
    const {file,dir,run,calls}=await fixture(t,reply);
    await writeFile(file('clip.srt'),name.startsWith('oversize')?srt.replace(',250',',150'):srt);
    await assert.rejects(run('--purpose','commercial',file('clip.srt'),file('output.wav')),error=>!error.message.includes('sensitive'));
    assert.deepEqual(await readdir(dir),['clip.srt']);
    assert.ok(calls.length && calls.every(c=>c.purpose==='commercial'));
  });
}
const hasMediaTools=['ffmpeg','ffprobe'].every(exe=>spawnSync(exe,['-version']).status===0);
test('optional local MP4 dub copies video frames and adds AAC without modifying input',{skip:!hasMediaTools},async t=>{
  const {file,run}=await fixture(t);
  const input=file('in ; example.mp4'),output=file('out.mp4');
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=black:size=128x128:duration=1','-c:v','mpeg4',input]);
  const original=await readFile(input);
  await writeFile(file('clip.srt'),srt);
  await run('--purpose','personal','--video',input,file('clip.srt'),output);
  const streams=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',output])).streams;
  assert.deepEqual(streams.map(s=>s.codec_name),['mpeg4','aac']);
  assert.equal(Number(streams[0].duration),1);
  assert.deepEqual(await readFile(input),original);
});
test('real JARVIS host enforces the commercial gate before local VoiceStudio receives a script',async t=>{
  const {createJarvisServer}=await import('../src/server.js');
  const {file,dir,calls,env}=await fixture(t);
  const app=createJarvisServer({env:{
    JARVIS_VOICESTUDIO_ORIGIN:'http://127.0.0.1:'+env.JARVIS_PORT,
    JARVIS_VOICESTUDIO_MODEL:'omnivoice'
  },config:{devToken:'api-unit-test-voice',dataDir:dir}});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{app.closeAllConnections(); await new Promise(resolve=>app.close(resolve));});
  const render=purpose=>voiceMedia(['--purpose',purpose,file('local.txt'),file('result.wav')],{
    JARVIS_PORT:app.address().port,JARVIS_DEV_TOKEN:'api-unit-test-voice'
  });
  await writeFile(file('local.txt'),'The local service is ready.');
  await assert.rejects(render('commercial'),/403/);
  assert.equal(calls.length,0);
  await render('personal');
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,'/v1/audio/speech');
  assert.equal(calls[0].input,'The local service is ready.');
  assert.equal(calls[0].token,undefined);
  assert.equal(wavInput(await readFile(file('result.wav'))).durationMs,100);
});
test('a new file at the destination during synthesis survives publication',async t=>{
  const {writeFileSync}=await import('node:fs');
  const {file,run,dir}=await fixture(t,()=>{
    writeFileSync(file('output.wav'),'added while rendering');
    return tone();
  });
  await writeFile(file('txt.txt'),'Nothing to overwrite.');
  await assert.rejects(run('--purpose','personal',file('txt.txt'),file('output.wav')), {code:'EEXIST'});
  assert.equal(await readFile(file('output.wav'),'utf8'),'added while rendering');
  assert.deepEqual((await readdir(dir)).sort(),['output.wav','txt.txt']);
});
test('portable narration synthesizes real speech with no server and no credential',async t=>{
  const {file,calls}=await fixture(t);
  const input=file('sample.txt'),output=file('sample.wav');
  await writeFile(input,'Good morning. The weather is rather British.');
  await assert.rejects(voiceMedia(['--portable','--purpose','commercial',input,output],{}),/reviewed/);
  await voiceMedia(['--portable','--purpose','personal',input,output],{});
  const track=wavInput(await readFile(output));
  assert.ok(track.durationMs>900&&track.pcm.some(n=>n>48));
  assert.equal(calls.length,0);
});
