import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createJarvisServer} from '../src/server.js';
import {studioConfig,studioStatus,studioWav} from '../src/voice-studio.mjs';

function sample(rate=16000,length=3200) {
  const wav=Buffer.alloc(44+length);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(length,40);
  wav.fill(33,44);
  return wav;
}

const config = values => Object.fromEntries(Object.entries(values).map(([k,v])=>['JARVIS_VOICESTUDIO_'+k,v]));
function json(res,value) {res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(value));}
function audio(res,body=sample()){res.writeHead(200,{'Content-Type':'audio/wav'});res.end(body);}
async function fixture(t,parameters,handler) {
  const dataDir=await mkdtemp(path.join(tmpdir(),'voice-host-'));
  const calls=[],servers=[];
  const listen=async server=>{
    servers.push(server);
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    return 'http://127.0.0.1:'+server.address().port;
  };
  const origin=await listen(createServer(async(req,res)=>{
    const chunks=[];
    for await(const chunk of req)chunks.push(chunk);
    const call={path:req.url,method:req.method,headers:req.headers,raw:Buffer.concat(chunks)};
    if(call.raw.length&&req.headers['content-type']==='application/json')call.payload=JSON.parse(call.raw);
    calls.push(call);
    handler(call,res);
  }));
  const base=await listen(createJarvisServer({env:config({ORIGIN:origin,KEY:'studio-secret',...parameters}),config:{devToken:'jarvis-test',dataDir}}));
  t.after(async()=>{
    for(const server of servers){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    await rm(dataDir,{recursive:true,force:true});
  });
  const call=(endpoint,body,signal,token='jarvis-test')=>fetch(base+'/api/voice/'+endpoint,{
    headers:{Authorization:'Bearer '+token,'Content-Type':Buffer.isBuffer(body)?'audio/wav':'application/json'},
    ...(body?{method:'POST',body:Buffer.isBuffer(body)?body:JSON.stringify(body)}:{}),signal});
  return {calls,call,origin};
}

test('local destinations and commercial reviews are pinned by the host',()=>{
  assert.equal(studioStatus(studioConfig({})).configured,false);
  for(const ORIGIN of ['https://attacker.invalid','http://127.0.0.1?x','http://127.0.0.1/api','https://user@localhost','http://169.254.169.254','http://192.168.0.1']) {
    assert.throws(()=>studioConfig(config({ORIGIN})));
  }
  const lan={ORIGIN:'http://10.0.0.4',KEY:'a',ALLOW_LAN:'1'};
  assert.throws(()=>studioConfig(config(lan)));
  const grant={...lan,ALLOW_HTTP:'1',MODEL:'kittentts',VOICE:'sample1',APPROVED_COMMERCIAL:'kittentts/sample1'};
  assert.equal(studioConfig(config(grant)).commercial,true);
  for(const m of [{VOICE:'sample2'},{MODEL:'omnivoice',APPROVED_COMMERCIAL:'omnivoice/sample1'},{MODEL:'tts-1',APPROVED_COMMERCIAL:'tts-1/sample1'}]){
    assert.equal(studioConfig(config({...grant,...m})).commercial,false);
  }
  assert.throws(()=>studioConfig(config({...grant,KEY:'bad\nkey'})));
  assert.throws(()=>studioWav(sample(48000,1)));
});

test('authenticated REST synthesis and local multipart recognition use separate credentials',async t=>{
  const {calls,call,origin}=await fixture(t,{MODEL:'kittentts',VOICE:'sample1',APPROVED_COMMERCIAL:'kittentts/sample1'},
    (c,res)=>c.path.endsWith('/speech')?audio(res):json(res,{text:'Hello!',private:'hidden'}));
  assert.equal((await call('speech',{text:'anything'},undefined,'bad')).status,401);
  const status=await (await call('status')).json();
  assert.equal(status.configured,false);
  assert.equal(status.studio.commercial,true);
  assert.equal(status.studio.voice,'sample1');
  assert.ok(!JSON.stringify(status).includes(origin) && !JSON.stringify(status).includes('studio-secret'));
  const reply=await call('speech',{text:'Read this.',purpose:'commercial'});
  assert.equal(reply.status,200);
  assert.match(reply.headers.get('cache-control'),/no-store/);
  assert.deepEqual(Buffer.from(await reply.arrayBuffer()),sample());
  assert.equal(calls[0].path,'/v1/audio/speech');
  assert.deepEqual(calls[0].payload,{input:'Read this.',voice:'sample1',response_format:'wav',model:'kittentts'});
  assert.deepEqual(await (await call('studio-transcribe',sample())).json(),{transcript:'Hello!'});
  assert.equal(calls[1].path,'/v1/audio/transcriptions');
  assert.match(calls[1].headers['content-type'],/^multipart\/form-data/);
  assert.ok(calls[1].raw.includes(sample()));
  assert.ok(calls.every(c=>c.headers.authorization==='Bearer studio-secret'));
});

test('invalid calls, oversized or wrongly encoded recordings and unapproved exports never reach a model',async t=>{
  const {call,calls}=await fixture(t,{MODEL:'omnivoice'},(_,res)=>audio(res));
  for(const body of [{text:'a'.repeat(2001)},{text:'ok',voice:'override'},{text:'hello',purpose:'anything'},{text:' '}]) {
    assert.equal((await call('speech',body)).status,400);
  }
  assert.equal((await call('speech',{text:'xx',purpose:'commercial'})).status,403);
  for(const bytes of [sample(8000),sample(16000,30*32000+2),Buffer.from('abc')])assert.equal((await call('studio-transcribe',bytes)).status,415);
  assert.equal(calls.length,0);
});

test('phone mode uses the selected voice and a JSON audio envelope',async t=>{
  const {calls,call}=await fixture(t,{DEVICE:'phone'},(c,res)=>c.payload.input?audio(res):json(res,{text:'hi'}));
  assert.equal((await call('speech',{text:'hello'})).status,200);
  assert.deepEqual(calls[0].payload,{input:'hello',voice:'default',response_format:'wav'});
  assert.deepEqual(await (await call('studio-transcribe',sample())).json(),{transcript:'hi'});
  assert.deepEqual(calls[1].payload,{audio:sample().toString('base64')});
});

for(const phone of [true,false])test('MCP '+(phone?'phone':'desktop')+' restricts discovery and routes audio over SSE or JSON',async t=>{
  const name=phone?'speak':'generate_speech', audioField=phone?'audio':'audio_base64';
  const {calls,call}=await fixture(t,{TRANSPORT:'mcp',DEVICE:phone?'phone':'desktop',VOICE:phone?'default':'jarvis'},(c,res)=>{
    if(c.method==='DELETE'){res.writeHead(204);return res.end();}
    const {method,id,params}=c.payload;
    const send=result=>json(res,{id,jsonrpc:'2.0',result});
    if(method==='initialize'){
      res.setHeader('Mcp-Session-Id','test-session');
      return send({protocolVersion:'2025-11-25',capabilities:{tools:{}}});
    }
    if(method==='notifications/initialized'){res.writeHead(202);return res.end();}
    if(method==='tools/list')return send({tools:[
      {name:'clone_voice'},{name,inputSchema:{type:'object',properties:{text:{},format:{},profile_id:{}}}},
      {name:'transcribe',inputSchema:{type:'object',properties:{[audioField]:{}}}}
    ]});
    if(params.name==='transcribe')return send({content:[{type:'text',text:'{"text":"Hi"}'}]});
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const data=sample().toString('base64');
    const part=phone?{type:'audio',data,mimeType:'audio/wav'}:{type:'text',text:JSON.stringify({wav_base64:data})};
    res.write('event: message\r\ndata: '+JSON.stringify({id,jsonrpc:'2.0',result:{content:[part]}})+'\r\n\r\n');
  });
  const reply=await call('speech',{text:'hi'});
  assert.equal(reply.status,200);
  assert.deepEqual(Buffer.from(await reply.arrayBuffer()),sample());
  assert.deepEqual(await (await call('studio-transcribe',sample())).json(),{transcript:'Hi'});
  assert.ok(calls.every(c=>c.path===(phone?'/mcp':'/mcp/')));
  const actions=calls.filter(c=>c.payload?.method==='tools/call');
  assert.deepEqual(actions.map(c=>c.payload.params),[
    {name,arguments:{text:'hi',format:'wav',...(!phone?{profile_id:'jarvis'}:{})}},
    {name:'transcribe',arguments:{[audioField]:sample().toString('base64')}}
  ]);
  assert.ok(actions.every(c=>c.headers['mcp-session-id']==='test-session'));
});

test('cancel closes the model request and releases the single-flight slot',{timeout:8000},async t=>{
  const begin=Promise.withResolvers(),end=Promise.withResolvers();
  const {call}=await fixture(t,{},(c,res)=>{
    if(c.payload.input==='slow'){res.on('close',end.resolve);begin.resolve();}
    else audio(res);
  });
  const stop=new AbortController();
  const result=call('speech',{text:'slow'},stop.signal);
  await begin.promise;
  assert.equal((await call('speech',{text:'busy'})).status,429);
  stop.abort();
  await assert.rejects(result,/abort/i);
  await end.promise;
  assert.equal((await call('speech',{text:'normal'})).status,200);
});

test('malformed WAV and redirects never reach clients or leak upstream content',async t=>{
  const {call,calls}=await fixture(t,{},(c,res)=>{
    if(c.payload.input==='redirect'){res.writeHead(307,{Location:'/private'});res.end();}
    else audio(res,Buffer.from('studio-secret'));
  });
  for(const text of ['redirect','bad']){
    const response=await call('speech',{text});
    assert.equal(response.status,502);
    assert.doesNotMatch(await response.text(),/studio-secret/);
  }
  assert.equal(calls.length,2);
});

test('no provider metadata survives WAV transfer and recognition can be disabled',async t=>{
  const plain=sample();
  const tagged=Buffer.concat([plain,Buffer.from('JUNK'),Buffer.from([6,0,0,0]),Buffer.from('hidden')]);
  tagged.writeUInt32LE(tagged.length-8,4);
  const {call,calls}=await fixture(t,{TRANSCRIBE:'0'},(_,res)=>audio(res,tagged));
  const output=await call('speech',{text:'One line'});
  assert.deepEqual(Buffer.from(await output.arrayBuffer()),plain);
  assert.equal((await call('studio-transcribe',plain)).status,503);
  assert.equal((await (await call('status')).json()).studio.transcribe,false);
  assert.equal(calls.length,1);
});

test('unconfigured voice host exposes only inactive state and refuses external synthesis',async t=>{
  const {call,calls}=await fixture(t,{ORIGIN:''},(_,res)=>audio(res));
  const status=await (await call('status')).json();
  assert.equal(status.studio.configured,false);
  assert.equal(status.studio.commercial,false);
  assert.equal((await call('speech',{text:'hello'})).status,503);
  assert.equal(calls.length,0);
});
