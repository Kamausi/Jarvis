import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createJarvisServer} from '../src/server.js';
import {voiceConfig,wavInput} from '../src/realtime-voice.mjs';

function wav() {
  const data=Buffer.alloc(44+32000);
  data.write('RIFF');data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);data.writeUInt32LE(16,16);
  data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);data.writeUInt32LE(16000,24);data.writeUInt32LE(32000,28);
  data.writeUInt16LE(2,32);data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(32000,40);
  for(let pos=44;pos<data.length;pos+=2)data.writeInt16LE(0x1234,pos);
  return data;
}
test('consented voice accepts bounded mono PCM, rejects forged WAV and public or credential-bearing origins',()=>{
  assert.equal(wavInput(wav()).durationMs,1000);
  for(const [offset,value] of [[4,500],[22,2],[24,0],[32,1],[34,24],[40,45000]]) {
    const data=wav();data.writeUInt32LE(value,offset);assert.throws(()=>wavInput(data),/mono PCM16/);
  }
  for(const origin of ['https://public.example','https://x@127.0.0.1','http://169.254.169.254'])assert.throws(()=>voiceConfig({JARVIS_REALTIME_ORIGIN:origin}));
});
const hasDependency=spawnSync('python3',['-c','from websockets.asyncio.server import serve']).status===0;
test('real WebSocket negotiates PCM rate, finalizes chosen audio, returns inert tool proposals, and checks the model before sending', {skip:!hasDependency},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'jarvis-voice-'));
  const proc=spawn('python3',['-u',new URL('fixtures/realtime-wire.py',import.meta.url).pathname],{stdio:['ignore','pipe','pipe']});
  const services=[],errors=[];proc.stderr.on('data',chunk=>errors.push(String(chunk)));
  t.after(async()=>{
    const exit=proc.exitCode===null?once(proc,'exit'):Promise.resolve();
    proc.kill();await exit;
    await Promise.all(services.map(app=>{app.closeAllConnections();return new Promise(r=>app.close(r));}));
    await rm(dir,{recursive:true,force:true});
    assert.deepEqual(errors,[]);
  });
  const port=Number((await once(proc.stdout,'data'))[0].toString().trim());assert.ok(port>0);
  async function start(model) {
    const app=createJarvisServer({env:{},config:{dataDir:dir,devToken:'voice-test',...(model?{realtimeModel:model,realtimeOrigin:'http://127.0.0.1:'+port,realtimeKey:'voice-fixture-upstream'}:{})}});
    services.push(app);await new Promise(r=>app.listen(0,'127.0.0.1',r));
    return async(route,body,key='voice-test')=>{
      const res=await fetch('http://127.0.0.1:'+app.address().port+'/api/voice/'+route,{method:body?'POST':'GET',redirect:'error',
        headers:{Authorization:'Bearer '+key,'Content-Type':Buffer.isBuffer(body)?'audio/wav':'application/json'},...(body?{body:Buffer.isBuffer(body)?body:JSON.stringify(body)}:{})});
      return {status:res.status,value:await res.json()};
    };
  }
  const disabled=await start(null);assert.equal((await disabled('text',{message:'hi'})).status,503);
  const request=await start('fixture');
  assert.equal((await request('status',null,'invalid')).status,401);
  assert.equal((await request('status')).value.configured,true);
  const transcript=await request('transcribe',wav());
  assert.deepEqual(transcript,{status:200,value:{model:'fixture',transcript:'Review this recording.',source:'local-llama-realtime',sampleRate:16000,durationMs:1000}});
  const text=await request('text',{message:'Please review the task'});
  assert.equal(text.status,200); assert.equal(text.value.reply,'Review this.');
  assert.deepEqual(text.value.proposals,[{name:'propose_action',arguments:'{"action":"test review"}',status:'review_only'}]);
  const bad=await start('mismatch');
  assert.equal((await bad('transcribe',wav())).value.error,'voice_upstream_error');
  assert.equal((await request('transcribe',Buffer.from('wrong'))).status,415);
});
