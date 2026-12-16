// Press-to-talk. Only a configured JARVIS host receives WAV data. Web Speech
// may run solely with verified installed local language support.
(function(root){
  'use strict';
  const seconds=28, target=16000;
  const hint='Offline recognition is unavailable. Use keyboard dictation or type your message.';
  const denied='Allow microphone access in your browser, then try again.';
  const empty='No speech detected. Try speaking closer to the microphone.';
  const close=ctx=>{try{ctx?.close()?.catch(()=>{});}catch{}};
  const stop=stream=>stream?.getTracks().forEach(track=>{track.onended=null;track.stop();});

  // The media source runs at the device rate. Integrate each output interval
  // across input samples, retaining fractional boundaries for 44.1 kHz audio.
  function encode(samples,count,rate){
    const ratio=rate/target, n=Math.floor(count/ratio);
    const buffer=new ArrayBuffer(44+2*n), view=new DataView(buffer);
    function label(i,s){for(let j=0;j<s.length;j++)view.setUint8(i+j,s.charCodeAt(j));}
    label(0,'RIFF'); view.setUint32(4,36+n*2,true); label(8,'WAVEfmt ');
    view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
    view.setUint32(24,target,true); view.setUint32(28,target*2,true);
    view.setUint16(32,2,true); view.setUint16(34,16,true);
    label(36,'data'); view.setUint32(40,n*2,true);
    for(let i=0;i<n;i++){
      const end=Math.min(count,(i+1)*ratio);
      let sum=0;
      for(let x=i*ratio;x<end;){
        const j=Math.floor(x), next=Math.min(end,j+1);
        sum+=samples[j]*(next-x);
        x=next;
      }
      const v=Math.max(-1,Math.min(1,sum/ratio));
      view.setInt16(44+i*2,Math.round(v*(v<0?32768:32767)),true);
    }
    return buffer;
  }

  // A silent output keeps the graph running without monitoring the mic back
  // into the speakers. Batch render quanta before posting to the UI thread.
  const processor=`
    class JarvisInput extends AudioWorkletProcessor {
      constructor(){super();this.chunk=new Float32Array(1024);this.n=0;}
      process(inputs){
        const data=inputs[0][0];
        if(data)for(let i=0;i<data.length;i++){
          this.chunk[this.n++]=data[i];
          if(this.n===this.chunk.length){
            this.port.postMessage(this.chunk,[this.chunk.buffer]);
            this.chunk=new Float32Array(1024);this.n=0;
          }
        }
        return true;
      }
    }
    registerProcessor('jarvis-input',JarvisInput);`;
  async function recorder(s,receive){
    if(s.ctx.audioWorklet&&root.AudioWorkletNode){
      const url=URL.createObjectURL(new Blob([processor],{type:'text/javascript'}));
      try{
        await s.ctx.audioWorklet.addModule(url);
        if(s.abort.signal.aborted)return;
        const node=new root.AudioWorkletNode(s.ctx,'jarvis-input',{channelCount:1,channelCountMode:'explicit'});
        node.port.onmessage=e=>receive(e.data);
        return node;
      }catch{
        if(s.abort.signal.aborted)return;
        // Worklet scripts can also be unavailable under a restrictive CSP.
      }finally{URL.revokeObjectURL(url);}
    }
    const node=s.ctx.createScriptProcessor(2048,1,1);
    node.onaudioprocess=e=>receive(e.inputBuffer.getChannelData(0));
    return node;
  }

  root.JarvisAudioInput=Object.freeze({recorder});
  root.createJarvisCapture=function({getToken=()=>'',onState=()=>{},onLevel=()=>{},onError=()=>{},onTranscript=()=>{}}={}){
    let turn;
    function releaseAudio(s){
      if(s.node){
        if(s.node.port){s.node.port.onmessage=null;s.node.port.close();}
        else s.node.onaudioprocess=null;
        s.node.disconnect();s.node=null;
      }
      s.source?.disconnect();s.source=null;
      stop(s.stream);s.stream=null;
      close(s.ctx);s.ctx=null;s.samples=null;
    }
    function end(s,error,text){
      if(!s||turn!==s)return;
      turn=null;clearTimeout(s.timer);s.abort.abort();
      root.removeEventListener?.('pagehide',cancel);
      root.document?.removeEventListener?.('visibilitychange',hidden);
      if(s.rec){
        s.rec.onstart=s.rec.onend=s.rec.onresult=s.rec.onerror=null;
        try{s.rec.abort();}catch{}
      }
      releaseAudio(s);onLevel(0);onState('idle');
      if(error)onError(error);
      else if(text&&s.token===getToken())onTranscript(text);
    }
    function current(s){
      if(turn!==s)return false;
      if(s.token===getToken())return true;
      end(s);return false;
    }
    function phase(s,value,ms,expire){
      clearTimeout(s.timer);s.phase=value;
      s.timer=setTimeout(()=>{if(turn===s)expire();},ms);
      onState(value);
    }
    function cancel(){end(turn);}
    function hidden(){if(root.document?.hidden)cancel();}
    function listening(s){phase(s,'listening',seconds*1000,finish);}
    function result(s,text){
      if(!current(s))return;
      const clean=typeof text==='string'?text.trim().slice(0,4000):'';
      end(s,clean?'':empty,clean);
    }

    async function local(s){
      const Recognition=root.SpeechRecognition||root.webkitSpeechRecognition;
      // Headless Chromium exposes the API without the underlying speech service.
      // Calling available() on that build terminates the renderer.
      if(!Recognition?.available||/HeadlessChrome\//.test(navigator.userAgent||''))return end(s,hint);
      const policy=root.document?.permissionsPolicy||root.document?.featurePolicy;
      if(policy?.features?.().includes('on-device-speech-recognition')&&!policy.allowsFeature('on-device-speech-recognition'))return end(s,hint);
      const language=navigator.language||'en-US';
      const langs=/^en(-|$)/i.test(language)?new Set([language,'en-US']):[language];
      const rec=new Recognition();
      if(!('processLocally' in rec))return end(s,hint);
      for(const lang of langs){
        const ready=await Recognition.available({langs:[lang],processLocally:true});
        if(!current(s))return;
        if(ready!=='available')continue;
        rec.processLocally=true;
        if(rec.processLocally!==true)return end(s,hint);
        rec.lang=lang;rec.continuous=false;rec.interimResults=false;rec.maxAlternatives=1;
        rec.onstart=()=>{if(current(s)&&s.phase==='starting')listening(s);};
        rec.onerror=e=>end(s,e.error==='not-allowed'?denied:e.error==='no-speech'?empty:hint);
        rec.onresult=e=>{
          const words=Array.from(e.results).filter(r=>r.isFinal).map(r=>r[0]?.transcript).join(' ');
          if(words.trim())result(s,words);
        };
        rec.onend=()=>end(s,empty);
        s.rec=rec;rec.start();return;
      }
      end(s,hint);
    }

    async function endpoint(s){
      const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),4500);
      const abort=()=>ctrl.abort();
      s.abort.signal.addEventListener('abort',abort,{once:true});
      try{
        const res=await fetch('/api/voice/status',{...s.request,method:'GET',signal:ctrl.signal});
        if(!res.ok)return;
        const status=await res.json();
        if(status?.studio?.transcribe===true)return '/api/voice/studio-transcribe';
        if(status?.configured===true)return '/api/voice/transcribe';
      }catch{
        // Try local language recognition without forwarding audio elsewhere.
      }finally{
        clearTimeout(timer);s.abort.signal.removeEventListener('abort',abort);
      }
    }

    async function finish(){
      const s=turn;
      if(!s||!current(s)||s.phase==='transcribing')return;
      if(s.phase==='starting')return cancel();
      phase(s,'transcribing',s.rec?6000:55000,()=>end(s,'Transcription timed out. Please try again.'));
      if(!current(s))return;
      if(s.rec){
        try{s.rec.stop();}catch{end(s,hint);}
        return;
      }
      if(!s.count||s.peak<0.001)return end(s,empty);
      const {samples,count,rate}=s;
      releaseAudio(s);onLevel(0);
      if(!current(s))return;
      try{
        const res=await fetch(s.url,{...s.request,method:'POST',headers:{...s.request.headers,'Content-Type':'audio/wav'},
          body:encode(samples,count,rate)});
        if(!current(s))return;
        if(!res.ok)return end(s,'Local transcription failed. Check the voice service and try again.');
        result(s,(await res.json()).transcript);
      }catch{end(s,'Local transcription is unavailable. Try again or use keyboard dictation.');}
    }

    function receive(s,data){
      if(!current(s)||s.phase!=='listening')return;
      const n=Math.min(data.length,s.samples.length-s.count);
      if(!n)return;
      s.samples.set(data.subarray(0,n),s.count);s.count+=n;
      let power=0;
      for(let i=0;i<n;i++)power+=data[i]*data[i];
      const level=Math.min(1,Math.sqrt(power/n));
      s.peak=Math.max(s.peak,level);
      if(level>=0.012){
        s.voiced+=n;s.last=s.count;
      }else if(s.count-s.last>s.rate*.25&&s.voiced<s.rate*.1)s.voiced=0;
      onLevel(level);
      if(turn===s&&(s.count>=s.samples.length||(s.voiced>=s.rate*.1&&s.count-s.last>=s.rate*1.25)))finish();
    }

    async function start(){
      if(turn||root.document?.hidden)return;
      if(!root.isSecureContext)return onError('Open JARVIS over HTTPS or localhost for microphone access.');
      const s=turn={token:getToken(),abort:new AbortController(),count:0,voiced:0,last:0,peak:0};
      root.addEventListener?.('pagehide',cancel);
      root.document?.addEventListener?.('visibilitychange',hidden);
      phase(s,'starting',30000,()=>end(s,'Microphone setup timed out. Please try again.'));
      if(!current(s))return;
      try{
        const Context=root.AudioContext||root.webkitAudioContext;
        if(s.token&&Context&&navigator.mediaDevices?.getUserMedia){
          // Resume inside the click gesture for iOS. Ask for mic access only
          // after verifying that a transcription service is configured.
          s.ctx=new Context();
          const running=s.ctx.resume().then(()=>true,()=>false);
          s.request={credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',
            headers:{Authorization:'Bearer '+s.token},signal:s.abort.signal};
          s.url=await endpoint(s);
          if(!current(s))return;
          if(s.url){
            const stream=await navigator.mediaDevices.getUserMedia({
              audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
            if(!current(s)){stop(stream);return;}
            s.stream=stream;
            for(const track of stream.getTracks())track.onended=()=>end(s,'Microphone disconnected.');
            const resumed=await running;
            if(!current(s))return;
            if(!resumed||s.ctx.state==='suspended')return end(s,'Microphone paused. Tap the microphone again to retry.');
            s.rate=s.ctx.sampleRate;
            s.samples=new Float32Array(s.rate*seconds);
            const node=await recorder(s,data=>receive(s,data));
            if(!current(s)){node?.port?.close();node?.disconnect();return;}
            s.node=node;s.source=s.ctx.createMediaStreamSource(stream);
            s.source.connect(node);node.connect(s.ctx.destination);
            listening(s);return;
          }
          releaseAudio(s);
        }
        await local(s);
      }catch(e){
        end(s,e.name==='NotAllowedError'?denied:s.url?'The microphone is unavailable. Check your audio input.':hint);
      }
    }
    return {start,finish,cancel,get active(){return !!turn;}};
  };
})(globalThis);
