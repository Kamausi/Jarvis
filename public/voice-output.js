// A single cancellable speaker. Browser synthesis uses installed voices only.
// No answer text, voice samples or access tokens are stored by this module.
(function(root){
  'use strict';
  const deviceVoices=()=>{
    try{return (root.speechSynthesis?.getVoices()||[]).filter(v=>v.localService===true);}
    catch{return [];}
  };
  const key=v=>v.voiceURI||v.name;
  function selectVoice(voices,id){
    const score=v=>/^en[-_]GB$/i.test(v.lang)?(/\b(Daniel|Oliver|Arthur|Malcolm)\b/i.test(v.name)?6:5):
      /^en(?:[-_]|$)/i.test(v.lang)?(v.default?4:3):v.default?2:1;
    const local=voices.filter(v=>v.localService===true);
    return local.find(v=>id&&key(v)===id)||local.sort((a,b)=>score(b)-score(a))[0];
  }
  function plainText(text){
    return String(text||'').slice(0,36000)
      .replace(/```[\s\S]*?(?:```|$)/g,' Code omitted. ')
      .replace(/!?\[([^\]]+)\]\([^)]+\)/g,'$1')
      .replace(/(?:https?:\/\/|www\.)\S+/gi,'link')
      .replace(/(?:Bearer\s+\S+|\b(?:sk-|ya29\.)[\w.-]{10,})/gi,'credential omitted')
      .replace(/(^|\n)\s*(?:#+|[>*•-])\s+/g,'$1')
      .replace(/(\d)\s*[*×]\s*(?=\d)/g,'$1 times ').replace(/(\d)\s*\/\s*(?=\d)/g,'$1 divided by ')
      .replace(/(\d)\s*=\s*(?=[\d-])/g,'$1 equals ').replace(/[*_`~|]+/g,' ').replace(/\s+/g,' ').trim();
  }
  function split(text,max){
    const parts=[];
    while(text.length>max){
      const s=text.slice(0,max);
      let pos=Math.max(...['. ','! ','? ','; '].map(x=>s.lastIndexOf(x)));
      if(pos<max/3)pos=s.lastIndexOf(' ');
      let n=pos>0?pos+1:max;
      if(/[\ud800-\udbff]/.test(s[n-1]))n--;
      parts.push(text.slice(0,n).trim());text=text.slice(n).trimStart();
    }
    if(text)parts.push(text);
    return parts;
  }
  function conserve(telemetry){
    const b=telemetry?.battery;
    return (Number.isFinite(b?.percent)&&b.percent<=15&&b.charging!==true)||
      (Number.isFinite(telemetry?.thermalStatus)&&telemetry.thermalStatus>=3)||
      (Number.isFinite(telemetry?.memory?.percent)&&telemetry.memory.percent>=92);
  }
  root.JarvisSpeech={plainText,split,selectVoice,deviceVoices,conserve,key};
  root.createJarvisSpeech=function({getToken=()=>'',getVoice=()=>'',getTelemetry=()=>null,
      onChange=()=>{},onProblem=()=>{}}={}){
    let held=false,active,context,idleTimer,deviceLevel=0,pulseTime=0,smoothed=0;
    const current=s=>s===active&&!s.abort.signal.aborted&&s.token===getToken();
    const announce=(s,phase,engine='')=>{
      if(current(s)){s.phase=phase;s.engine=engine;onChange(phase,engine,s.owner);}
    };
    function dispose(){
      clearTimeout(idleTimer);
      if(!context)return;
      try{context.close()?.catch(()=>{});}catch{}
      context=null;
    }
    // This is called synchronously on a tap, before fetching any host audio.
    function unlock(){
      if(!getToken()&&!root.JarvisPortableVoice?.available())return;
      try{
        const Ctx=root.AudioContext||root.webkitAudioContext;
        if(!Ctx)return;
        if(!context||context.state==='closed')context=new Ctx();
        if(context.state!=='running')context.resume()?.catch(()=>{});
        clearTimeout(idleTimer);
        idleTimer=setTimeout(()=>{if(!held&&!active)dispose();},60000);
      }catch{dispose();}
    }
    function stop(){
      const s=active;
      if(!s)return;
      active=null;
      s.abort.abort();s.release?.();
      if(s.utterance)try{root.speechSynthesis.cancel();}catch{}
      smoothed=deviceLevel=0;
      clearTimeout(idleTimer);
      if(context&&!held)idleTimer=setTimeout(dispose,8000);
      onChange('idle','',s.owner);
    }
    function level(){
      const s=active;
      if(!s||s.phase!=='speaking')return 0;
      if(s.analyser){
        s.analyser.getByteTimeDomainData(s.samples);
        let energy=0;for(const sample of s.samples)energy+=((sample-128)/128)**2;
        smoothed=.48*smoothed+.52*Math.min(1,Math.sqrt(energy/s.samples.length)*5.5);
        return smoothed;
      }
      // OS speech does not expose PCM. Use word timing, never microphone feedback.
      return .17+deviceLevel*Math.exp(-Math.max(0,performance.now()-pulseTime)/180);
    }
    async function request(s,path,timeout,body){
      const abort=new AbortController(),cancel=()=>abort.abort();
      s.abort.signal.addEventListener('abort',cancel,{once:true});
      const deadline=setTimeout(cancel,timeout);
      try{
        if(!current(s)||!s.token)throw Error();
        const r=await root.fetch('/api/voice/'+path,{method:body?'POST':'GET',cache:'no-store',redirect:'error',
          signal:abort.signal,credentials:'same-origin',headers:{Authorization:'Bearer '+s.token,
            ...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
        if(!r.ok)throw Error();
        if(!body)return await r.json();
        if(!/^audio\/(?:x-)?wav(?:e)?(?:;|$)/i.test(r.headers.get('Content-Type')||'')||
            +r.headers.get('Content-Length')>16777216)throw Error();
        const bytes=await r.arrayBuffer();
        if(bytes.byteLength>16777216||bytes.byteLength<44)throw Error();
        return bytes;
      }finally{clearTimeout(deadline);s.abort.signal.removeEventListener('abort',cancel);}
    }
    async function playAudio(s,text,embedded=false){
      const ctx=context;
      if(ctx?.state==='suspended')await Promise.race([ctx.resume(),new Promise(r=>setTimeout(r,1200))]);
      if(!ctx||ctx.state!=='running'||!current(s))throw Error();
      let bytes;
      if(embedded){
        const ctrl=new AbortController(),abort=()=>ctrl.abort();
        s.abort.signal.addEventListener('abort',abort,{once:true});
        const timeout=setTimeout(abort,30000);
        try{bytes=await root.JarvisPortableVoice.generate(text,ctrl.signal);}
        finally{clearTimeout(timeout);s.abort.signal.removeEventListener('abort',abort);}
      }else bytes=await request(s,'speech',15000,{text,purpose:'conversation'});
      if(!current(s))return;
      const buffer=await ctx.decodeAudioData(bytes);
      if(!current(s))return;
      if(!buffer.duration||buffer.duration>240||ctx.state!=='running')throw Error();
      await new Promise((resolve,reject)=>{
        const src=ctx.createBufferSource(),analyser=ctx.createAnalyser();
        analyser.fftSize=512;src.buffer=buffer;
        src.connect(analyser);analyser.connect(ctx.destination);
        s.analyser=analyser;s.samples=new Uint8Array(analyser.fftSize);
        let timer;
        const release=()=>{
          clearTimeout(timer);src.onended=null;s.release=null;s.analyser=null;
          try{src.stop();}catch{}src.disconnect();analyser.disconnect();resolve();
        };
        s.release=src.onended=release;
        try{src.start();timer=setTimeout(release,buffer.duration*1000+2000);announce(s,'speaking',embedded?'Portable English':'VoiceStudio');}
        catch(e){reject(e);release();}
      });
    }
    function device(s,text,voice){
      return new Promise((resolve,reject)=>{
        const u=new root.SpeechSynthesisUtterance(text);
        s.utterance=u;u.voice=voice;u.lang=voice.lang;u.rate=.97;u.pitch=.97;
        let timer;
        function finish(ok){
          clearTimeout(timer);u.onstart=u.onend=u.onerror=u.onboundary=null;
          s.utterance=s.release=null;
          if(ok)resolve();else{try{root.speechSynthesis.cancel();}catch{}reject(Error());}
        }
        s.release=()=>{finish(true);try{root.speechSynthesis.cancel();}catch{}};
        u.onstart=()=>{
          if(!current(s))return;
          clearTimeout(timer);timer=setTimeout(()=>finish(false),Math.max(16000,text.length*230));
          pulseTime=performance.now();deviceLevel=.34;announce(s,'speaking','Device voice');
        };
        u.onboundary=()=>{if(current(s)){pulseTime=performance.now();deviceLevel=.62;}};
        u.onend=()=>finish(true);u.onerror=()=>finish(false);
        timer=setTimeout(()=>finish(false),4000);
        try{root.speechSynthesis.speak(u);}catch{finish(false);}
      });
    }
    async function speak(value,{owner=null,localOnly=false}={}){
      stop();
      let text=plainText(value);
      if(!text||root.document?.hidden)return false;
      if(text.length>6000)text=text.slice(0,5900)+'… The rest is in Chat.';
      const token=getToken(),voiceID=getVoice();
      const useHost=!!token&&!localOnly&&!voiceID&&!conserve(getTelemetry());
      const portable=!!root.JarvisPortableVoice?.available();
      let embedded=portable&&voiceID==='@flite';
      if(useHost||portable)unlock();
      const s=active={abort:new AbortController(),token,owner};
      announce(s,'preparing');
      let host=false,failed=false;
      try{
        if(useHost&&context){
          try{host=!!(await request(s,'status',2200)).studio?.configured;}catch{failed=true;}
        }
        const chunks=split(text,host?480:165);
        for(const part of chunks){
          if(!current(s))return;
          if(host){
            announce(s,'preparing','VoiceStudio');
            try{await playAudio(s,part);continue;}
            catch{host=false;failed=true;}
          }
          if(!current(s))return;
          if(failed){onProblem('VoiceStudio is unavailable. Trying an installed voice.');failed=false;}
          let voice=selectVoice(deviceVoices(),voiceID);
          if(!embedded&&!voice&&root.speechSynthesis){
            for(let i=0;i<8&&!voice&&current(s);i++){
              await new Promise(r=>setTimeout(r,100));voice=selectVoice(deviceVoices(),voiceID);
            }
          }
          if(!current(s))return;
          if(!voice||!root.SpeechSynthesisUtterance)embedded=true;
          for(const sentence of split(part,165)){
            if(!current(s))return;
            if(!embedded){
              try{await device(s,sentence,voice);continue;}
              catch{embedded=true;}
            }
            if(!current(s))return;
            if(!portable||!context){onProblem('No available local voice. Install an English voice or use the JARVIS website.');return false;}
            announce(s,'preparing','Portable English');
            await playAudio(s,sentence,true);
          }
        }
        return true;
      }catch{if(current(s))onProblem(embedded?'Portable voice unavailable. Connect for its first download or choose an installed voice.':'Playback paused. Tap Read aloud to try again.');return false;}
      finally{if(s===active)stop();}
    }
    return {speak,stop,unlock,level,hold(value){held=value;if(!held&&!active)dispose();},dispose(){held=false;stop();dispose();},
      get active(){return !!active;},get owner(){return active?.owner;},
      get phase(){return active?.phase||'idle';},get engine(){return active?.engine||'';}};
  };
})(globalThis);
