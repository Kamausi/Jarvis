// Optional on-device English recognition. No microphone access on module load.
// Closing the session releases the model, its worker, and all audio in flight.
(function(root){
  'use strict';
  const aborted=()=>new DOMException('Speech recognition stopped','AbortError');
  const unavailable=()=>Error('On-device English recognition is unavailable. Check the speech download and try again.');

  async function open({signal,onProgress}={}){
    if(signal?.aborted)throw aborted();
    if(!root.Worker || !root.WebAssembly || !root.crypto?.subtle)throw unavailable();
    const worker=new root.Worker('/speech/vosk-008.js');
    let settled=false,closed=false,sequence=0;
    let resolveReady,rejectReady;
    const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
    const pending=new Map();
    const startup=setTimeout(()=>finish(unavailable()),120000);

    function finish(error){
      if(closed)return;
      closed=true;
      clearTimeout(startup);
      signal?.removeEventListener('abort',close);
      worker.onmessage=worker.onmessageerror=worker.onerror=null;
      worker.terminate();
      if(!settled)rejectReady(error);
      for(const job of pending.values()){
        clearTimeout(job.timer);
        job.reject(error);
      }
      pending.clear();
    }
    function close(){finish(aborted());}

    async function transcribe(samples,rate){
      if(closed)throw aborted();
      if(!(samples instanceof Float32Array) || !Number.isInteger(rate) ||
         rate<8000 || rate>192000 || samples.length>rate*60)throw Error('Invalid mono audio segment');
      if(!samples.length)return '';
      if(pending.size>=3)throw Error('Speech recognition is busy');
      const id=++sequence;
      // Preserve caller buffers, including subarrays over a longer recording.
      const copy=new Float32Array(samples);
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>finish(Error('Speech recognition timed out')),60000);
        pending.set(id,{timer,resolve,reject});
        try{worker.postMessage({id,samples:copy,rate},[copy.buffer]);}
        catch{finish(unavailable());}
      });
    }

    worker.onerror=worker.onmessageerror=()=>finish(unavailable());
    worker.onmessage=({data})=>{
      if(closed)return;
      if(Number.isFinite(data?.progress)){
        try{onProgress?.(data.progress);}catch{}
        return;
      }
      if(data?.error){finish(unavailable());return;}
      if(!settled && data?.ready){
        settled=true;
        clearTimeout(startup);
        resolveReady({transcribe,close});
        return;
      }
      const job=pending.get(data?.id);
      if(!job || typeof data.text!=='string'){finish(unavailable());return;}
      pending.delete(data.id);
      clearTimeout(job.timer);
      job.resolve(root.JarvisPhrases?.choose?.(data.text,data.mathText)??data.text);
    };
    signal?.addEventListener('abort',close,{once:true});
    return ready;
  }
  root.JarvisLocalASR=Object.freeze({open});
})(globalThis);
