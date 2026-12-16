// One explicit, foreground-only session. PCM never goes through fetch or Chat.
// The recognizer sees one bounded utterance, including a little onset history.
(function(root){
  'use strict';
  const ended=/^(?:(?:hey |okay |ok )?jarvis )?(?:please )?(?:stop(?: listening| talking| speaking| the conversation)?|end (?:the )?(?:conversation|session)|cancel|good ?bye|go to sleep|that's all|that is all)(?: please| jarvis)?$/i;
  function echo(text,reply){
    const clean=t=>' '+t.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()+' ';
    const a=clean(text),b=clean(reply);
    if(b.includes(a))return true;
    const words=a.trim().split(' ');
    return words.length>=3&&words.filter(w=>b.includes(' '+w+' ')).length>=.8*words.length;
  }
  function release(stream){
    for(const track of stream?.getTracks()||[]){track.onended=track.onmute=null;track.stop();}
  }
  function disconnect(node){
    if(!node)return;
    if(node.port){node.port.onmessage=null;node.port.close();}
    else node.onaudioprocess=null;
    node.disconnect();
  }
  root.createJarvisConversation=function({speech,allowed,ask,onState,onEnd,onHeard}){
    let session;
    function finish(s,message='',review){
      if(!s||session!==s)return;
      session=null;
      clearTimeout(s.limit);clearTimeout(s.timer);
      s.abort.abort();
      release(s.stream);disconnect(s.node);s.source?.disconnect();
      if(s.ctx){s.ctx.onstatechange=null;try{s.ctx.close()?.catch(()=>{});}catch{}}
      s.recognizer?.close();s.samples=null;s.pre=[];
      speech.stop();speech.hold?.(false);
      onEnd(message,review);
    }
    function valid(s){
      if(s!==session)return false;
      if(root.document?.hidden||!allowed()){finish(s);return false;}
      return true;
    }
    function change(s,phase,ms,timeout){
      clearTimeout(s.timer);s.phase=phase;
      s.timer=setTimeout(()=>finish(s,timeout),ms);
      onState(phase);
    }
    function listen(s,tail=false){
      s.detector.reset();s.samples=null;s.pre=[];s.buffered=0;
      // Discard the speaker tail. Never seed a new phrase with the old one.
      s.skip=tail?Math.round(.26*s.rate):0;
      change(s,'listening',40000,'Conversation ended after 40 seconds of silence.');
    }
    function receive(s,chunk){
      if(!valid(s)||!['listening','hearing','reply'].includes(s.phase))return;
      if(s.skip>0){s.skip-=chunk.length;return;}
      const playing=s.phase==='reply';
      const event=s.detector.feed(chunk,{playing,outputLevel:playing?speech.level():0});
      s.level=Math.min(1,event.level*5);
      if(!s.samples){
        if(!event.started){
          s.pre.push(chunk.slice());s.buffered+=chunk.length;
          while(s.buffered>s.rate*.38)s.buffered-=s.pre.shift().length;
          return;
        }
        s.samples=new Float32Array(s.rate*24);s.count=0;
        for(const block of s.pre){s.samples.set(block,s.count);s.count+=block.length;}
        s.pre=[];s.buffered=0;
        if(playing){s.playId++;speech.stop();}
        change(s,'hearing',26000,'Conversation ended. Try a shorter question.');
      }
      if(s.count+chunk.length>s.samples.length){
        finish(s,'That was over 24 seconds. Try a shorter question.');return;
      }
      s.samples.set(chunk,s.count);s.count+=chunk.length;
      if(event.ended)void answer(s);
    }
    async function answer(s){
      s.level=0;
      change(s,'transcribing',30000,'Recognition timed out. Try a shorter question.');
      try{
        const pcm=s.samples.subarray(0,s.count);
        s.samples=null;
        const raw=await s.recognizer.transcribe(pcm,s.rate);
        if(!valid(s))return;
        const words=String(raw||'').replace(/[.,!?]+$/,'').trim();
        if(ended.test(words.replace(/[,:]/g,'').replace(/’/g,"'").replace(/\s+/g,' ').trim()))return finish(s,'Conversation ended.');
        if(!words||/^\[unk\]$/i.test(words)||(s.reply&&performance.now()-s.playedAt<3000&&echo(words,s.reply))){
          if(++s.missed>=3)return finish(s,'No clear question heard. Try a quieter spot or headphones.');
          listen(s,true);return;
        }
        s.missed=0;
        const text=root.JarvisPhrases.normalize(words.replace(/^(?:hey )?jarvis[, ]+/i,''));
        if(!text||text.length>4000)return finish(s,'Please try a shorter question.');
        if(s.turns>=20)return finish(s,'Conversation complete. Tap Hands-free to continue.');
        onHeard(text);change(s,'thinking',60000,'Response timed out. The microphone is off.');
        const result=await ask(text,s.abort.signal);
        if(!valid(s))return;
        if(result?.review)return finish(s,'Review your request in Chat before sending.',result.review);
        if(!result?.answer)return finish(s,'Conversation ended. Check Chat for details.');
        s.reply=result.answer;s.playedAt=Infinity;s.turns++;
        s.pre=[];s.buffered=0;s.detector.reset();
        const id=++s.playId;
        change(s,'reply',90000,'Conversation ended. The rest of the reply is in Chat.');
        const played=await speech.speak(result.answer,{owner:result.owner,localOnly:true});
        if(!valid(s)||id!==s.playId)return;
        if(played===false)return finish(s,'Playback unavailable. Your reply is in Chat.');
        if(s.turns>=20)return finish(s,'Conversation complete. Tap Hands-free to continue.');
        s.playedAt=performance.now();listen(s,true);
      }catch{if(valid(s))finish(s,'Conversation stopped. Check Chat or try again.');}
    }
    async function start(){
      if(session||root.document?.hidden||!allowed())return;
      const s=session={abort:new AbortController(),missed:0,level:0,turns:0,playId:0};
      const Context=root.AudioContext||root.webkitAudioContext;
      if(!root.isSecureContext||!Context||!root.navigator?.mediaDevices?.getUserMedia||
        !/^https?:$/.test(root.location.protocol)||!root.Worker||!root.WebAssembly)
        return finish(s,'Open the JARVIS website in a browser with microphone support.');
      s.limit=setTimeout(()=>finish(s,'Five minutes reached. The microphone is off.'),300000);
      change(s,'loading',120000,'Speech download timed out. Check your connection and retry.');
      try{
        // Unlock both audio directions on the user's tap. No microphone is
        // acquired while the speech pack is downloading.
        speech.hold?.(true);speech.unlock();
        s.ctx=new Context();
        const running=s.ctx.resume().then(()=>true,()=>false);
        const recognizer=await root.JarvisLocalASR.open({signal:s.abort.signal,onProgress:f=>{
          if(valid(s)&&s.phase==='loading')onState('loading',Math.round(f*100));
        }});
        if(!valid(s)){recognizer.close();return;}
        s.recognizer=recognizer;
        change(s,'starting',30000,'Microphone access timed out.');
        const stream=await root.navigator.mediaDevices.getUserMedia({video:false,
          audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
        if(!valid(s)){release(stream);return;}
        s.stream=stream;
        for(const track of stream.getTracks()){
          track.onended=track.onmute=()=>finish(s,'Microphone disconnected or muted.');
        }
        const resumed=await running;
        if(!valid(s))return;
        if(!resumed||s.ctx.state!=='running')return finish(s,'Audio paused. Tap Hands-free again.');
        s.ctx.onstatechange=()=>{if(valid(s)&&s.ctx.state!=='running')finish(s,'Audio paused. Microphone off.');};
        s.rate=s.ctx.sampleRate;
        s.detector=root.createVoiceDetector({sampleRate:s.rate});
        const node=await root.JarvisAudioInput.recorder(s,chunk=>receive(s,chunk));
        if(!valid(s)){disconnect(node);return;}
        s.node=node;s.source=s.ctx.createMediaStreamSource(stream);
        s.source.connect(node);node.connect(s.ctx.destination);
        listen(s);
      }catch(e){
        if(!valid(s))return;
        finish(s,e?.name==='NotAllowedError'?'Allow microphone access for JARVIS, then try again.':
          s.phase==='loading'?'Couldn’t load English speech. Check your connection and try again.':
          'Microphone unavailable. Check the input and try again.');
      }
    }
    return {start,stop(){finish(session);},get active(){return !!session;},get level(){return session?.level||0;},
      get mic(){return !!session?.stream;},get phase(){return session?.phase||'idle';}};
  };
})(globalThis);
