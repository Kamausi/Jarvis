// Flite 0.1.1 WASI. No system calls are forwarded. The worker gets text only,
// a compiled synthesizer and a single, bounded in-memory WAV output file.
(function(root){
  'use strict';
  function synthesize(module,text){
    if(!text||text.length>480||text.includes('\0'))throw Error('Invalid speech input');
    const enc=new TextEncoder();
    const args=['flite','-voice','awb','-t',text,'-o','/voice.wav'].map(v=>enc.encode(v+'\0'));
    let memory,written=0;
    const chunks=[];
    const view=()=>new DataView(memory.buffer),bytes=()=>new Uint8Array(memory.buffer);
    const word=(idx,v)=>view().setUint32(idx,v,true);
    const unavailable=()=>8;
    const wasi={
      args_sizes_get(count,size){
        word(count,args.length);word(size,args.reduce((n,v)=>n+v.length,0));return 0;
      },
      args_get(p,b){for(const v of args){word(p,b);bytes().set(v,b);p+=4;b+=v.length;}return 0;},
      clock_time_get(_id,_prec,p){view().setBigUint64(p,0n,true);return 0;},
      fd_prestat_get(fd,p){if(fd!==3)return 8;word(p,0);word(p+4,1);return 0;},
      fd_prestat_dir_name(fd,p){if(fd!==3)return 8;bytes()[p]=47;return 0;},
      fd_fdstat_get(fd,p){
        if(fd>4)return 8;
        word(p,fd===3?3:fd===4?4:2);word(p+4,0);
        view().setBigUint64(p+8,0x1fffffffn,true);view().setBigUint64(p+16,0x1fffffffn,true);return 0;
      },
      path_open(fd,_flags,p,n,_mode,_base,_inherited,_options,out){
        if(fd!==3||new TextDecoder().decode(bytes().subarray(p,p+n))!=='voice.wav')return 8;
        word(out,4);return 0;
      },
      fd_write(fd,p,count,done){
        if(fd!==4||count>64)return 8;
        let total=0;
        for(let i=0;i<count;i++,p+=8){
          const start=view().getUint32(p,true),n=view().getUint32(p+4,true);
          if(start+n>memory.buffer.byteLength||written+n>8*1024*1024)throw Error('Audio bound');
          if(n)chunks.push(bytes().slice(start,start+n));total+=n;written+=n;
        }
        word(done,total);return 0;
      },
      fd_close:()=>0,fd_seek:unavailable,fd_read:unavailable,fd_fdstat_set_flags:unavailable,
      proc_exit(code){throw Error('Synthesis stopped '+code);}
    };
    const instance=new WebAssembly.Instance(module,{wasi_snapshot_preview1:wasi});
    memory=instance.exports.memory;
    instance.exports._start();
    const wave=new Uint8Array(written);let offset=0;
    for(const chunk of chunks){wave.set(chunk,offset);offset+=chunk.length;}
    if(written<=44||new TextDecoder().decode(wave.subarray(0,4))!=='RIFF')throw Error('Invalid voice data');
    return wave.buffer;
  }
  const url='/speech/flite-011.bin';
  const sha='f975276f4f2a6de78613f197533aac2167d181b77020866d142d594bcc2a0e80';
  async function load(signal){
    let cache,response;
    try{cache=await root.caches?.open('jarvis-voice-011');response=await cache?.match(url);}catch{}
    if(signal.aborted)throw Error();
    const cached=!!response;
    if(!response)response=await root.fetch(url,{credentials:'same-origin',mode:'same-origin',redirect:'error',signal});
    if(!response.ok||response.headers.get('Content-Type')?.includes('text/html'))throw Error();
    const compressed=await response.arrayBuffer();
    if(signal.aborted)throw Error();
    const fingerprint=Array.from(new Uint8Array(await root.crypto.subtle.digest('SHA-256',compressed)),x=>x.toString(16).padStart(2,'0')).join('');
    if(fingerprint!=='5d3d9db806b4a07f97b0ccec2f2d190924acce9bbf0f3dedab52bd7415ccaebb'){
      if(cache)await cache.delete(url);
      throw Error('Voice data unavailable');
    }
    if(compressed.byteLength>16*1024*1024||signal.aborted)throw Error();
    const raw=await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const hash=Array.from(new Uint8Array(await root.crypto.subtle.digest('SHA-256',raw)),x=>x.toString(16).padStart(2,'0')).join('');
    if(hash!==sha){if(cache)await cache.delete(url);throw Error('Voice checksum failed');}
    if(!cached&&cache)cache.put(url,new Response(compressed)).catch(()=>{});
    if(signal.aborted)throw Error();
    return WebAssembly.compile(raw);
  }
  let compiled=null,expiry;
  async function generate(text,signal){
    if(signal.aborted)throw Error();
    clearTimeout(expiry);
    if(!compiled)compiled=await load(signal);
    expiry=setTimeout(()=>{compiled=null;},90000);
    if(signal.aborted)throw Error();
    const src=synthesize.toString()+'\nonmessage=e=>{try{const wav=synthesize(e.data.module,e.data.text);postMessage(wav,[wav]);}catch{postMessage(null);}}';
    const u=URL.createObjectURL(new Blob([src],{type:'text/javascript'}));
    try{
      const worker=new Worker(u);
      try{
        return await new Promise((resolve,reject)=>{
          const cancel=()=>reject(Error());
          signal.addEventListener('abort',cancel,{once:true});
          worker.onmessage=e=>{signal.removeEventListener('abort',cancel);if(e.data)resolve(e.data);else reject(Error());};
          worker.onerror=cancel;
          worker.postMessage({text,module:compiled});
        });
      }finally{worker.terminate();}
    }finally{URL.revokeObjectURL(u);}
  }
  root.JarvisPortableVoice={generate,synthesize,checksum:sha,available:()=>root.isSecureContext&&/^https?:$/.test(root.location.protocol)&&
    !!(root.Worker&&root.WebAssembly&&root.DecompressionStream&&root.crypto?.subtle)};
})(globalThis);
