// The host, never a chat message, selects the destination, model and voice.
import { privateInferenceOrigin } from './inference-router.mjs';

const MAX_WAV = 16 * 1024 * 1024;
const pending = new WeakSet();
const fail = (status, code, message) => Object.assign(new Error(message), {status, code});
const invalidReply = () => fail(502, 'voice_invalid_reply', 'VoiceStudio returned an invalid response.');
const invalid = (message) => fail(400, 'voice_request', message);
const audioTypes = ['audio/wav','audio/wave','audio/x-wav'];
const typeOf = value => value?.split(';')[0].trim().toLowerCase();

export function studioConfig(env) {
  const get = (key, defaultValue='') => env['JARVIS_VOICESTUDIO_'+key] ?? defaultValue;
  if (!get('ORIGIN')) return null;
  let target;
  try { target = privateInferenceOrigin(get('ORIGIN')); }
  catch { throw Error('JARVIS_VOICESTUDIO_ORIGIN must be a loopback or private network origin.'); }
  const {origin,location} = target;
  const key=get('KEY'), pin=get('PIN'), transport=get('TRANSPORT','rest'), device=get('DEVICE','desktop');
  if (![key,pin].every(value=>typeof value==='string' && /^[!-~]{0,2048}$/.test(value))) throw Error('Invalid VoiceStudio credentials.');
  if (!['rest','mcp'].includes(transport) || !['desktop','phone'].includes(device)) throw Error('Invalid VoiceStudio transport or device.');
  if (device==='phone' && !key) throw Error('The phone VoiceStudio service requires JARVIS_VOICESTUDIO_KEY.');
  if (location==='lan' && (get('ALLOW_LAN')!=='1' || !(key||pin))) throw Error('A LAN VoiceStudio host requires explicit opt-in and credentials.');
  if (location==='lan' && origin.startsWith('http:') && get('ALLOW_HTTP')!=='1') throw Error('Use HTTPS for LAN VoiceStudio or opt in to unencrypted HTTP on a trusted network.');
  const desktopRest=device==='desktop' && transport==='rest';
  const model=get('MODEL',desktopRest?'tts-1':'selected');
  const voice=get('VOICE','default');
  if (![model,voice].every(value=>typeof value==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(value))) throw Error('Invalid VoiceStudio engine or voice ID.');
  if (!desktopRest && model!=='selected') throw Error('MCP and phone engines are selected inside VoiceStudio. Omit JARVIS_VOICESTUDIO_MODEL.');
  if (device==='phone' && voice!=='default') throw Error('Set the voice in the phone app. Omit JARVIS_VOICESTUDIO_VOICE.');
  // Both rights to the engine weights and rights to this specific voice must be reviewed.
  // Do not accept dynamic aliases, an unpinned phone/MCP engine or a model fallback.
  const commercial = desktopRest && ['kittentts','kokoro','piper'].includes(model) &&
    !/^(default|auto|alloy|ash|ballad|coral|echo|fable|nova|onyx|sage|shimmer|verse)$/i.test(voice) &&
    get('APPROVED_COMMERCIAL')===model+'/'+voice;
  return Object.freeze({origin,key,pin,model,voice,device,transport,commercial,transcribe:get('TRANSCRIBE','1')==='1'});
}

export function studioStatus(studio) {
  return {configured:!!studio, transcribe:!!studio?.transcribe, commercial:!!studio?.commercial,
    transport:studio?.transport??null, model:studio?.model??null, voice:studio?.voice??null, device:studio?.device??null};
}

// Parse RIFF chunks rather than assuming that audio always starts at offset 44.
export function studioWav(buf) {
  if (!Buffer.isBuffer(buf) || buf.length<46 || buf.length>MAX_WAV ||
      buf.toString('latin1',0,4)!=='RIFF' || buf.toString('latin1',8,12)!=='WAVE' ||
      buf.readUInt32LE(4)!==buf.length-8) throw invalidReply();
  let rate,pcm,at=12;
  while(at+8<=buf.length) {
    const tag=buf.toString('latin1',at,at+4), size=buf.readUInt32LE(at+4), start=at+8, end=start+size;
    if(end>buf.length) throw invalidReply();
    if(tag==='fmt ') {
      if(rate || size<16 || buf.readUInt16LE(start)!==1 || buf.readUInt16LE(start+2)!==1 ||
         buf.readUInt16LE(start+12)!==2 || buf.readUInt16LE(start+14)!==16) throw invalidReply();
      rate=buf.readUInt32LE(start+4);
      if(rate<8000 || rate>48000 || buf.readUInt32LE(start+8)!==rate*2) throw invalidReply();
    }
    if(tag==='data') {
      if(pcm || !rate || !size || size%2) throw invalidReply();
      pcm=buf.subarray(start,end);
    }
    at=end+(size%2);
  }
  if(!rate || !pcm || at!==buf.length) throw invalidReply();
  return {pcm,rate};
}

// Strip all metadata and unknown chunks in both directions.
function normalized({pcm,rate}) {
  const header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(rate,24);header.writeUInt32LE(rate*2,28);header.writeUInt16LE(2,32);
  header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);
  return Buffer.concat([header,pcm]);
}

function inputText(buf,studio) {
  let body;
  try {body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buf));}
  catch {throw invalid('Invalid speech request.');}
  if(!body || typeof body.text!=='string' || !body.text.trim() || !body.text.isWellFormed() || body.text.length>2000 ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(body.text) || Object.keys(body).some(k=>k!=='text' && k!=='purpose') ||
    ![undefined,'conversation','personal','commercial'].includes(body.purpose)) throw invalid('Use 1–2,000 characters and a valid speech purpose.');
  if(body.purpose==='commercial' && !studio.commercial) throw fail(403,'voice_commercial_blocked','The host has no reviewed commercial engine and voice for this export.');
  return body.text.trim();
}

function cleanTranscript(value) {
  const text=value?.text??value?.transcript??value?.transcription;
  if(typeof text!=='string' || !text.trim() || text.length>4000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw invalidReply();
  return {transcript:text.trim()};
}

function checkedJson(text) {
  try {return JSON.parse(text);}
  catch {throw invalidReply();}
}

async function bytes(response,max) {
  if (!response.body || Number(response.headers.get('content-length'))>max) throw invalidReply();
  const chunks=[];
  let size=0;
  for await (const chunk of response.body) {
    size+=chunk.length;
    if(size>max) throw invalidReply();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function rest(request,studio,text,wav) {
  const speech=!!text;
  const phone=studio.device==='phone';
  let body, headers={};
  if(speech || phone) {
    headers['Content-Type']='application/json';
    body=JSON.stringify(speech?{input:text,voice:studio.voice,response_format:'wav',...(!phone?{model:studio.model}:{})}:
      {audio:wav.toString('base64')});
  } else {
    body=new FormData();
    body.set('file',new Blob([wav],{type:'audio/wav'}),'recording.wav');
    body.set('model','whisper-1');
    body.set('response_format','json');
  }
  const response=await request(speech?'/v1/audio/speech':'/v1/audio/transcriptions',{headers,body});
  const type=typeOf(response.headers.get('content-type'));
  if(!speech) {
    if(type!=='application/json') throw invalidReply();
    return cleanTranscript(checkedJson((await bytes(response,65536)).toString('utf8')));
  }
  if(![...audioTypes,'application/octet-stream'].includes(type)) throw invalidReply();
  return await bytes(response,MAX_WAV);
}

// A stream may remain open after the response. Only consume the matching JSON-RPC reply.
async function mcpResult(response,id,max) {
  const type=typeOf(response.headers.get('content-type'));
  const resultOf = message => {
    if(message?.jsonrpc!=='2.0' || message.id!==id || !message.result || message.error) throw invalidReply();
    return message.result;
  };
  if(type==='application/json') return resultOf(checkedJson((await bytes(response,max)).toString('utf8')));
  if(type!=='text/event-stream' || !response.body) throw invalidReply();
  const decoder=new TextDecoder();
  let pending='',total=0;
  for await(const chunk of response.body) {
    total+=chunk.length;
    if(total>max) throw invalidReply();
    pending+=decoder.decode(chunk,{stream:true});
    let split;
    while((split=/\r?\n\r?\n/.exec(pending))) {
      const event=pending.slice(0,split.index);
      pending=pending.slice(split.index+split[0].length);
      const data=event.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trimStart()).join('\n');
      if(!data) continue;
      const message=checkedJson(data);
      if(message?.id===id) return resultOf(message);
    }
  }
  throw invalidReply();
}

function toolValue(result,speech) {
  if(result?.isError) throw invalidReply();
  let value=result?.structuredContent;
  if(!value) {
    const parts=result?.content;
    if(!Array.isArray(parts)) throw invalidReply();
    const audio=parts.find(p=>p?.type==='audio');
    if(speech && audio) value={wav_base64:audio.data};
    else {
      const part=parts.find(p=>p?.type==='text');
      if(typeof part?.text!=='string') throw invalidReply();
      value=checkedJson(part.text);
    }
  }
  if(value?.error) throw invalidReply();
  if(!speech) return cleanTranscript(value);
  const data=value?.wav_base64??value?.audio_base64??value?.audio;
  if(typeof data!=='string' || data.length>Math.ceil(MAX_WAV/3)*4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw invalidReply();
  return Buffer.from(data,'base64');
}

async function mcp(request,studio,text,wav) {
  const phone=studio.device==='phone', path=phone?'/mcp':'/mcp/';
  const headers={'Content-Type':'application/json',Accept:'application/json, text/event-stream','X-OmniVoice-Client-Id':'jarvis-os'};
  const post=(method,params,id)=>request(path,{headers,body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
  const init=await post('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'jarvis-os',version:'13'}},1);
  const session=init.headers.get('mcp-session-id');
  if(session) {
    if(!/^[!-~]{1,256}$/.test(session)) throw invalidReply();
    headers['Mcp-Session-Id']=session;
  }
  try {
    const hello=await mcpResult(init,1,65536);
    if(!['2025-11-25','2025-06-18','2025-03-26'].includes(hello.protocolVersion) || !hello.capabilities?.tools) throw invalidReply();
    headers['MCP-Protocol-Version']=hello.protocolVersion;
    const ack=await post('notifications/initialized',{});
    await ack.body?.cancel();
    const {tools}=await mcpResult(await post('tools/list',{},2),2,524288);
    const name=text?(phone?'speak':'generate_speech'):'transcribe';
    const matching=Array.isArray(tools)&&tools.filter(t=>t?.name===name);
    if(!matching || matching.length!==1) throw invalidReply();
    const schema=matching[0].inputSchema, properties=schema?.properties;
    if(!properties || schema.type!=='object') throw invalidReply();
    const args={};
    if(text) {
      args.text=text;
      if(!phone && studio.voice!=='default') args.profile_id=studio.voice;
      if(properties.format) args.format='wav';
    } else {
      const key=['audio_base64','audio','wav_base64','audio_b64'].find(k=>Object.hasOwn(properties,k));
      if(!key) throw invalidReply();
      args[key]=wav.toString('base64');
    }
    if(Object.keys(args).some(k=>!Object.hasOwn(properties,k)) ||
       (schema.required??[]).some(k=>!Object.hasOwn(args,k))) throw invalidReply();
    const call=await post('tools/call',{name,arguments:args},3);
    return toolValue(await mcpResult(call,3,text?24*1024*1024:65536),!!text);
  } finally {
    // No tool-provided links or filesystem paths are ever followed.
    if(session) void request(path,{method:'DELETE',headers,signal:AbortSignal.timeout(1200)})
      .then(r=>r.body?.cancel()).catch(()=>{});
  }
}

export async function studioRoute(req,res,url,config,sendJson,bodyBytes) {
  if(req.method!=='POST') throw fail(405,'voice_method','Use POST.');
  const studio=config.studio;
  const speech=url.pathname==='/api/voice/speech';
  if(!studio || (!speech && !studio.transcribe)) throw fail(503,'voice_unconfigured','This VoiceStudio operation is unavailable on the JARVIS host.');
  if(pending.has(config)) throw fail(429,'voice_busy','VoiceStudio is busy. Try again shortly.');
  const type=typeOf(req.headers['content-type']);
  let text,wav;
  if(speech) {
    if(type!=='application/json') throw fail(415,'voice_format','Use JSON for speech.');
    text=inputText(await bodyBytes(req,16384),studio);
  } else {
    if(!audioTypes.includes(type)) throw fail(415,'voice_format','Upload a WAV recording.');
    const buf=await bodyBytes(req,1048576);
    let parsed;
    try { parsed=studioWav(buf); } catch {}
    if(parsed?.rate!==16000 || parsed.pcm.length>30*32000) throw fail(415,'invalid_wav','Choose a mono PCM16 WAV at 16 kHz, up to 30 seconds.');
    wav=normalized(parsed);
  }
  if(res.destroyed) return;
  if(pending.has(config)) throw fail(429,'voice_busy','VoiceStudio is busy. Try again shortly.');
  pending.add(config);
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  res.once('close',cancel);
  const timeout=setTimeout(cancel,60000);
  const request=async (path,options)=>{
    const headers={...options.headers};
    if(studio.key) headers.Authorization='Bearer '+studio.key;
    if(studio.pin) headers['X-OmniVoice-Pin']=studio.pin;
    const response=await fetch(studio.origin+path,{method:'POST',signal:controller.signal,...options,
      headers,redirect:'error',cache:'no-store'});
    if(!response.ok) {await response.body?.cancel(); throw invalidReply();}
    return response;
  };
  try {
    const render=studio.transport==='mcp'?mcp:rest;
    const output=await render(request,studio,text,wav);
    if(res.destroyed) return;
    if(!speech) return sendJson(res,200,output);
    const body=normalized(studioWav(output));
    res.writeHead(200,{'Content-Type':'audio/wav','Content-Length':body.length,'Cache-Control':'private, no-store',
      'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Cross-Origin-Resource-Policy':'same-origin'});
    res.end(body);
  } catch {
    if(res.destroyed) return;
    if(controller.signal.aborted) throw fail(504,'voice_timeout','VoiceStudio timed out.');
    throw fail(502,'voice_upstream_error','Check the VoiceStudio service, voice profile and installed models.');
  } finally {
    clearTimeout(timeout);
    res.off('close',cancel);
    controller.abort();
    pending.delete(config);
  }
}
