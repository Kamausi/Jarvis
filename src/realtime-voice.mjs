import {studioRoute,studioStatus,studioWav} from './voice-studio.mjs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {privateInferenceOrigin} from './inference-router.mjs';

const MAX_BYTES = 3 * 1024 * 1024;
const busy = new WeakSet();
const companion = fileURLToPath(new URL('../runtime/voice/realtime.py',import.meta.url));
const fault = (status,code,message) => Object.assign(new Error(message),{status,code});
export function voiceConfig(env, overrides={}) {
  const raw = overrides.realtimeOrigin ?? env.JARVIS_REALTIME_ORIGIN;
  if (!raw) return null;
  let origin;
  try { ({origin} = privateInferenceOrigin(raw)); }
  catch { throw Error('JARVIS_REALTIME_ORIGIN must be a private LAN or loopback HTTP(S) origin.'); }
  const model = overrides.realtimeModel ?? env.JARVIS_REALTIME_MODEL;
  const key = overrides.realtimeKey ?? env.JARVIS_REALTIME_KEY ?? '';
  if (typeof model !== 'string' || !model.trim() || model.trim()!==model || model.length>256 || /[\x00-\x1f\x7f]/.test(model)) throw Error('Supply the exact JARVIS_REALTIME_MODEL ID.');
  if (typeof key !== 'string' || key.length>2048 || /[^\x21-\x7e]/.test(key)) throw Error('Invalid JARVIS_REALTIME_KEY.');
  return {origin,model,key};
}

export function wavInput(buf) {
  let parsed;
  try { parsed=studioWav(buf); } catch {}
  if (!parsed || buf.length>MAX_BYTES || parsed.pcm.length>parsed.rate*2*30) {
    throw fault(415,'invalid_wav','Choose an uncompressed mono PCM16 WAV at 8–48 kHz, up to 30 seconds.');
  }
  const {pcm,rate}=parsed;
  return {pcm,rate,durationMs:Math.round(pcm.length*500/rate)};
}

async function bodyBytes(req,max) {
  if(req.headers['content-length'] && Number(req.headers['content-length'])>max) throw fault(413,'voice_input_limit','Voice input exceeds the size limit.');
  const chunks=[];
  let size=0;
  const timer=setTimeout(()=>req.destroy(),15000);
  try {
    for await(const chunk of req){size+=chunk.length;if(size>max)throw fault(413,'voice_input_limit','Voice input exceeds the size limit.');chunks.push(chunk);}
    return Buffer.concat(chunks);
  } finally {clearTimeout(timer);}
}

function socketTurn(config,mode,bytes,rate,response) {
  return new Promise((resolve,reject)=>{
    const proc=spawn('python3',[companion,mode,String(rate)],{stdio:['pipe','pipe','ignore'],env:{
      PATH:process.env.PATH,PYTHONUTF8:'1',JARVIS_REALTIME_ORIGIN:config.origin,JARVIS_REALTIME_MODEL:config.model,JARVIS_REALTIME_KEY:config.key,
      ...(process.env.SSL_CERT_FILE ? {SSL_CERT_FILE:process.env.SSL_CERT_FILE}: {})}});
    let reason, size=0;
    const chunks=[];
    const kill=error=>{reason??=error;proc.kill('SIGKILL');};
    const disconnected=()=>kill(fault(499,'voice_cancelled','Voice request cancelled.'));
    const deadline=setTimeout(()=>kill(fault(504,'voice_timeout','The realtime model timed out.')),50000);
    response.once('close',disconnected);
    if(response.destroyed)disconnected();
    proc.on('error',()=>{reason=fault(503,'voice_unavailable','Python 3 and the optional realtime dependency must be installed on the JARVIS host.');});
    proc.stdout.on('data',chunk=>{size+=chunk.length;if(size>98304)kill(fault(502,'voice_invalid_reply','Realtime response exceeded the limit.'));else chunks.push(chunk);});
    proc.stdin.on('error',()=>{});
    proc.on('close',code=>{
      clearTimeout(deadline);response.off('close',disconnected);
      if(reason)return reject(reason);
      if(code===3)return reject(fault(503,'voice_unavailable','Install the optional realtime dependency on the JARVIS host.'));
      if(code===4)return reject(fault(504,'voice_timeout','The realtime model timed out.'));
      if(code!==0)return reject(fault(502,'voice_upstream_error','Check the configured model, sample rate and realtime server.'));
      try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}
      catch{reject(fault(502,'voice_invalid_reply','Realtime server returned an invalid response.'));}
    });
    proc.stdin.end(bytes);
  });
}

export async function voiceRoute(req,res,url,config,sendJson) {
  if(req.method==='GET' && url.pathname==='/api/voice/status') {
    return sendJson(res,200,{configured:Boolean(config.voice),model:config.voice?.model||null,maxSeconds:30,maxBytes:MAX_BYTES,format:'pcm16-mono-wav',studio:studioStatus(config.studio)});
  }
  if(['/api/voice/speech','/api/voice/studio-transcribe'].includes(url.pathname)) {
    return studioRoute(req,res,url,config,sendJson,bodyBytes);
  }
  const mode={'/api/voice/text':'text','/api/voice/transcribe':'transcribe'}[url.pathname];
  if(req.method!=='POST' || !mode)throw fault(404,'not_found','Unknown voice route.');
  if(!config.voice)throw fault(503,'voice_unconfigured','Configure a llama.cpp realtime service on the JARVIS host.');
  if(busy.has(config))throw fault(429,'voice_busy','A realtime request is already running.');
  busy.add(config);
  try{
    const contentType=req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    let input,rate=0,durationMs;
    if(mode==='transcribe'){
      if(!['audio/wav','audio/wave','audio/x-wav'].includes(contentType))throw fault(415,'invalid_wav','Send a PCM16 mono WAV.');
      ({pcm:input,rate,durationMs}=wavInput(await bodyBytes(req,MAX_BYTES)));
    }else{
      if(contentType!=='application/json')throw fault(415,'invalid_voice_request','Send a JSON text turn.');
      let body;const bytes=await bodyBytes(req,24576);
      try{body=JSON.parse(bytes.toString('utf8'));}catch{throw fault(400,'invalid_voice_request','Invalid JSON text turn.');}
      if(typeof body?.message!=='string'||!body.message.trim()||body.message.length>4000)throw fault(400,'invalid_voice_request','Supply a message of 1–4000 characters.');
      input=Buffer.from(body.message.trim());
    }
    if(res.destroyed)return;
    const output=await socketTurn(config.voice,mode,input,rate,res);
    if(!res.destroyed)sendJson(res,200,{...output,source:'local-llama-realtime',...(mode==='transcribe'?{sampleRate:rate,durationMs}:{})});
  }finally{busy.delete(config);}
}
