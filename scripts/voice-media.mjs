import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {request} from 'node:http';
import {chmod, link, lstat, mkdtemp, open, rm} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs, promisify} from 'node:util';
import {studioWav} from '../src/voice-studio.mjs';

const maxMs = 30 * 60 * 1000;
const usage = 'node scripts/voice-media.mjs --purpose personal|commercial [--portable] [--video source.mp4] input.txt|input.srt output.wav|dub.mp4';
const exec = promisify(execFile);

function splitSpeech(source) {
  const parts = [];
  let text = source.replace(/\s+/gu,' ').trim();
  if (!text || /[\x00-\x1f\x7f]/.test(text)) throw Error('Expected readable text.');
  while (text.length>320) {
    const head=text.slice(0,320);
    const end=Math.max(...Array.from(head.matchAll(/[.!?。！？](?= |$)/gu),m=>m.index+1),0);
    let cut=end>=100 ? end : head.lastIndexOf(' ');
    if(cut<1) cut=/[\uD800-\uDBFF]$/.test(head)?319:320;
    parts.push(text.slice(0,cut));
    text=text.slice(cut).trimStart();
  }
  if(text) parts.push(text);
  return parts;
}

function timestamp(value) {
  const [h,m,s,ms]=value.split(/[:,]/).map(Number);
  return ((h*60+m)*60+s)*1000+ms;
}
function cues(source) {
  let previous=0;
  return source.trim().replace(/\r\n?/g,'\n').split(/\n[ \t]*\n+/).map((block,index)=>{
    const [number,line,...body]=block.split('\n');
    const match=line?.trim().match(/^(\d\d:[0-5]\d:[0-5]\d,\d{3})\s+-->\s+(\d\d:[0-5]\d:[0-5]\d,\d{3})$/);
    if(!/^\d+$/.test(number.trim())||!match||!body.join('').trim()) throw Error('Invalid SRT cue '+(index+1)+'.');
    const start=timestamp(match[1]),end=timestamp(match[2]);
    if(start<previous||end<=start||end>maxMs) throw Error('SRT cues must be ordered, positive, non-overlapping and within 30 minutes.');
    previous=end;
    return {timed:true,start,end,parts:splitSpeech(body.join(' '))};
  });
}

// Connect directly to the loopback API. No redirects, proxy configuration or browser credentials.
function speechClient(env,purpose) {
  const port=Number(env.JARVIS_PORT||3000),token=env.JARVIS_VOICE_TOKEN||env.JARVIS_DEV_TOKEN;
  if(!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid local port.');
  if(!token||token.length>8192||/[^\x21-\x7e]/.test(token)) throw Error('Set JARVIS_VOICE_TOKEN or JARVIS_DEV_TOKEN.');
  return text=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,agent:false,method:'POST',path:'/api/voice/speech',
      signal:AbortSignal.timeout(120_000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}},
      async res=>{
        try {
          if(res.statusCode!==200) throw Error('JARVIS speech refused the request (HTTP '+res.statusCode+'). Check credentials, model and voice permissions.');
          const buffers=[];
          let total=0;
          for await(const chunk of res){
            total+=chunk.length;
            if(total>16*1024*1024) throw Error('Oversized speech response.');
            buffers.push(chunk);
          }
          resolve(studioWav(Buffer.concat(buffers)));
        } catch(error) { res.destroy(); reject(error); }
      });
    req.on('error',reject);
    req.end(JSON.stringify({text,purpose}));
  });
}

function header(rate,frames) {
  const h=Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(36+frames*2,4); h.write('WAVEfmt ',8);
  h.writeUInt32LE(16,16); h.writeUInt16LE(1,20); h.writeUInt16LE(1,22);
  h.writeUInt32LE(rate,24); h.writeUInt32LE(rate*2,28);
  h.writeUInt16LE(2,32); h.writeUInt16LE(16,34);
  h.write('data',36); h.writeUInt32LE(frames*2,40);
  return h;
}

async function render(groups,speak,wav) {
  const file=await open(wav,'wx',0o600);
  let frame=0,rate;
  const sample=ms=>Math.round(ms*rate/1000);
  async function write(bytes,at){
    if((await file.write(bytes,0,bytes.length,at)).bytesWritten!==bytes.length) throw Error('Incomplete voice track write.');
  }
  try {
    for(const [i,group] of groups.entries()){
      for(const [j,text] of group.parts.entries()){
        const clip=await speak(text);
        rate??=clip.rate;
        if(rate!==clip.rate) throw Error('Speech sample rate changed during export.');
        if(!j) frame=sample(group.start);
        else frame+=sample(120);
        const next=frame+clip.pcm.length/2;
        if(next>sample(group.end)) throw Error(!group.timed?'Narration exceeds 30 minutes.':'Speech exceeds SRT cue '+(i+1)+'. Shorten the line or extend its time.');
        // Empty regions between writes are silent PCM samples.
        await write(clip.pcm,44+frame*2);
        frame=next;
      }
      if(group.timed) frame=sample(group.end);
    }
    await file.truncate(44+frame*2);
    await write(header(rate,frame),0);
    return Math.round(frame*1000/rate);
  } finally {await file.close();}
}

async function regular(file,maxBytes) {
  const info=await lstat(file);
  if(!info.isFile()||!info.size||info.size>maxBytes) throw Error('Select a nonempty regular file within the size limit.');
  return info.size;
}
async function readInput(file) {
  const size=await regular(file,128*1024);
  const handle=await open(file,'r');
  try {
    const data=Buffer.alloc(size+1);
    if((await handle.read(data,0,data.length,0)).bytesRead!==size) throw Error('Input changed during read.');
    return new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,size));
  } finally {await handle.close();}
}

const videoInput=video=>['-protocol_whitelist','file','-f','mov','-enable_drefs','0','-i',video];
async function mediaTool(program,args) {
  try{
    return (await exec(program,['-v','error',...args],{env:{PATH:process.env.PATH},timeout:180_000,maxBuffer:65536})).stdout;
  }catch{throw Error(program+' failed. Check local FFmpeg tools and the selected MP4.');}
}
async function videoLength(video) {
  await regular(video,2**32);
  const seconds=Number(await mediaTool('ffprobe',['-select_streams','v:0','-show_entries','stream=duration',
    '-of','default=noprint_wrappers=1:nokey=1',...videoInput(video)]));
  if(!Number.isFinite(seconds)||seconds<=0||seconds*1000>maxMs) throw Error('Choose a video up to 30 minutes long.');
  return Math.round(seconds*1000);
}

async function portableSpeech(purpose) {
  if(purpose!=='personal') throw Error('Use a reviewed VoiceStudio engine and voice for commercial export.');
  await import('../public/voice-portable.js');
  const voice=globalThis.JarvisPortableVoice;
  const file=await readFile(new URL('../dist/speech/flite-011.bin',import.meta.url));
  const raw=gunzipSync(file,{maxOutputLength:22000000});
  if(createHash('sha256').update(raw).digest('hex')!==voice.checksum)throw Error('Voice asset checksum failed.');
  const module=await WebAssembly.compile(raw);
  return text=>studioWav(Buffer.from(voice.synthesize(module,text)));
}

export async function voiceMedia(args=process.argv.slice(2),env=process.env) {
  const {values:{purpose,video,portable,help},positionals:files,tokens}=parseArgs({args,allowPositionals:true,tokens:true,options:{
    purpose:{type:'string'},video:{type:'string'},portable:{type:'boolean'},help:{type:'boolean'}}});
  if(help) return usage;
  if(tokens.filter(t=>t.kind==='option'&&t.name==='purpose').length!==1||
     !['personal','commercial'].includes(purpose)||!files.length||files.length%2||files.length>32||
     (video!==undefined&&(!video||files.length!==2))) throw Error(usage);
  const speak=portable?await portableSpeech(purpose):speechClient(env,purpose);
  const movie=video&&path.resolve(video);
  const jobs=[],targets=new Set();
  let requests=0;
  for(let i=0;i<files.length;i+=2){
    const input=path.resolve(files[i]),output=path.resolve(files[i+1]);
    const timed=/\.srt$/i.test(input);
    if((!timed&&!/\.txt$/i.test(input))||(movie?(!timed||!/\.mp4$/i.test(output)):!/\.wav$/i.test(output))) throw Error(usage);
    if(targets.has(output)||await lstat(output).catch(e=>{if(e.code!=='ENOENT') throw e;})) throw Error('Output already exists or appears twice. Choose a new name.');
    targets.add(output);
    const text=await readInput(input);
    const groups=timed?cues(text):[{timed:false,start:0,end:maxMs,parts:splitSpeech(text)}];
    for(const group of groups) requests+=group.parts.length;
    if(requests>512) throw Error('Limit batches to 512 speech requests.');
    if(movie&&groups.at(-1).end>await videoLength(movie)) throw Error('Last SRT cue ends after the video.');
    jobs.push({groups,output});
  }
  const results=[];
  for(const {groups,output} of jobs){
    const tmp=await mkdtemp(path.join(path.dirname(output),'.voice-'));
    try {
      const wav=path.join(tmp,'audio.wav');
      const durationMs=await render(groups,speak,wav);
      const ready=movie?path.join(tmp,'dub.mp4'):wav;
      if(movie){
        await mediaTool('ffmpeg',['-nostdin','-n',...videoInput(movie),'-protocol_whitelist','file','-f','wav','-i',wav,
          '-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-map_metadata','-1','-map_chapters','-1',ready]);
        await chmod(ready,0o600);
        const resultMs=await videoLength(ready);
        if (resultMs<durationMs) throw Error('Dubbed video ended early.');
      }
      // Publish only a complete file. If the destination appears during rendering, link fails safely.
      await link(ready,output);
      results.push({output,voiceDurationMs:durationMs});
    }finally{await rm(tmp,{recursive:true,force:true});}
  }
  return results;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{const result=await voiceMedia();console.log(typeof result==='string'?result:JSON.stringify(result,null,2));}
  catch(e){console.error(e.message);process.exitCode=1;}
}
