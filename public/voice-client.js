// Views share one recorder and player. Playback never invokes a chat action.
(function(root){
  'use strict';
  root.createJarvisVoice=function({state,prefs,html,ico,tell,render,go,modal,closeModal,savePrefs,telemetry,stopMeter,updateHud,chat}){
    const byId=id=>document.getElementById(id);
    const getToken=()=>state.connected?state.token:'';
    const sample='Ready when you are. I’ve cleared my schedule. Admittedly, you were the only thing on it.';
    const messages=new WeakMap();
    const labels={starting:'Checking microphone…',listening:'Listening…',transcribing:'Transcribing…',preparing:'Preparing audio…',speaking:'Speaking'};
    const speakerIcon='<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4 5.5 9H2v6h3.5l5.5 5zM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/></svg>';
    let target='',recording='idle',rms=0,voiceDraft=false,serial=0,dashboardTurn=null,restLabel='',battery=null;
    const speech=root.createJarvisSpeech({getToken,getVoice:()=>prefs.deviceVoice||'',
      getTelemetry:()=>{
        const native=telemetry();
        return native||(!battery?null:{battery:{percent:battery.level*100,charging:battery.charging}});
      },onChange:sync,onProblem:problem});
    function problem(message){
      tell(message);
      const box=byId('voiceHelp');
      if(box)box.textContent=message;
      const field=byId(target==='dashboard'?'dashVoiceDraft':'chatInput');
      if(field&&/dictation/.test(message))field.focus({preventScroll:true});
    }
    const capture=root.createJarvisCapture({getToken,onLevel:v=>rms=Math.min(1,v*5),
      onState:phase=>{recording=phase;sync();},onError:problem,
      onTranscript:text=>{
        if(target!==state.page)return;
        if(target==='operations'){
          if(!byId('opsTranscript'))return;
          onOperations(text);return;
        }
        const input=byId(target==='chat'?'chatInput':'dashVoiceDraft');
        if(!input)return;
        const value=(input.value.trim()+' '+text).trim();
        input.value=value.slice(0,4000);
        input.dispatchEvent(new Event('input',{bubbles:true}));
        quiet=false;voiceDraft=true;
        if(value.length>4000)tell('Only the first 4,000 characters fit. Review before sending.');
        else tell('Transcript ready. Review it before sending.');
        sync();
      }});
    let onOperations=()=>{};
    let conversation,progress;
    function handsFree(){
      if(capture.active||state.page!=='dashboard'||byId('dashVoiceDraft')?.value.trim())return;
      if(!chat().voiceReady())return problem('Finish your current request and clear attachments or project memory in Chat first.');
      closeModal();stop();stopMeter();
      const session=chat().voiceSession();
      progress=0;
      conversation=root.createJarvisConversation({
        speech,
        allowed:()=>state.page==='dashboard'&&session.ready(),
        ask:async (text,signal)=>{
          const result=await session.ask(text,signal);
          if(result?.owner){
            messages.set(result.owner,{localOnly:true});
            // The full equation remains in Chat. Speak just the result.
            const number=result.answer.match(/^[-+*\/^().\d]+ = (-?[0-9.e+\-]+)\.$/);
            if(number)result.answer='The answer is '+number[1]+'.';
          }
          return result;
        },
        onState:(phase,value)=>{
          if(phase==='loading')progress=value||0;
          sync();
          if(phase==='listening'&&!conversation.heard)tell('Listening. Ask a question or say “stop listening”.');
        },
        onHeard:text=>{
          conversation.heard=true;
          tell('Heard “'+text.slice(0,96)+(text.length>96?'…':'')+'”');
        },
        onEnd:(message,review)=>{
          conversation=null;sync();
          if(review&&state.page==='dashboard'&&!document.hidden){
            go('chat');
            const input=byId('chatInput');
            if(input){input.value=review;input.dispatchEvent(new Event('input',{bubbles:true}));}
          }
          if(message)tell(message);
        }
      });
      void conversation.start();
    }
    function stop(){
      conversation?.stop();
      serial++;dashboardTurn=null;
      capture.cancel();speech.stop();sync();
    }
    function mic(place,receive){
      if(capture.active){if(recording==='listening')capture.finish();else capture.cancel();return;}
      stop();stopMeter();
      target=place;onOperations=receive||(()=>{});
      capture.start();
    }
    function phase(){
      if(conversation?.active)return conversation.phase==='reply'?(speech.active?speech.phase:'preparing'):conversation.phase;
      return recording!=='idle'?recording:speech.phase;
    }
    function level(){return Math.max(rms,conversation?.level||0,speech.level());}
    function sync(){
      const name=labels[phase()]||'';
      const info=byId('voiceState');
      if(info){
        info.hidden=!name;
        info.querySelector('span').textContent=name+(speech.engine?' · '+speech.engine:'');
      }
      if(info)info.querySelector('button').textContent=speech.active?'Stop':'Cancel';
      const b=byId('voiceMic');
      if(b){
        const active=capture.active;
        b.classList.toggle('is-active',active);
        b.setAttribute('aria-label',active?(recording==='listening'?'Finish recording':'Cancel microphone'):'Dictate a message');
        b.innerHTML=ico(active?'stop':'microphone',22);
      }
      for(const id of ['dashRecord','opsRecord']){
        const btn=byId(id);
        if(btn)btn.textContent=capture.active?(recording==='listening'?'Finish':'Cancel'):'Dictate';
      }
      const help=byId('voiceHelp');
      if(help)help.textContent=name||'Dictate or type a question. Review it before sending.';
      const send=byId('dashAsk');
      if(send)send.disabled=state.pending||capture.active||!byId('dashVoiceDraft')?.value.trim();
      const ops=byId('voiceActivity');
      if(ops)ops.textContent=name?name+(speech.engine?' · '+speech.engine:''):'Microphone off';
      const msg=byId('voiceDraftNote');
      if(msg)msg.hidden=!voiceDraft||prefs.spokenReplies==='manual';
      for(const btn of document.querySelectorAll('[data-say]')){
        const active=speech.active&&speech.owner===state.session[+btn.dataset.say];
        if(btn.dataset.playing===String(active))continue;
        btn.dataset.playing=String(active);
        btn.innerHTML=active?ico('stop',17)+' Stop':speakerIcon+' Read aloud';
      }
      const start=byId('startHandsFree');
      if(start)start.disabled=!!(byId('dashVoiceDraft')?.value.trim()||capture.active||state.pending);
      const preview=byId('voicePreview');
      if(preview){
        preview.textContent=speech.active?'Stop voice':'Hear sample';
        preview.disabled=!!(byId('dashVoiceDraft')?.value.trim()||capture.active);
      }
      const main=document.querySelector('[data-action="dash-voice"]');
      if(main){
        if(!restLabel)restLabel=main.innerHTML;
        const busy=!!conversation?.active||speech.active||!!dashboardTurn;
        const badge=byId('hudMicLevel')?.parentElement;
        if(badge)badge.setAttribute('aria-label',conversation?.active?'End hands-free conversation':'Turn microphone visualizer on or off');
        if(byId('hudLive'))byId('hudLive').setAttribute('role','status');
        if(busy&&main.dataset.speaking!=='true')main.innerHTML=ico('stop',18)+' <span id="voiceStopLabel"></span>';
        if(busy&&byId('voiceStopLabel'))byId('voiceStopLabel').textContent=conversation?.active?'END SESSION':speech.active?'STOP VOICE':'STOP RESPONSE';
        if(!busy&&main.dataset.speaking==='true')main.innerHTML=restLabel;
        main.dataset.speaking=String(busy);
        updateHud();
      }
    }
    function profile(){
      const {deviceVoices,key}=root.JarvisSpeech;
      const portable=root.JarvisPortableVoice?.available()?'<option value="@flite">Portable English · 14 MB</option>':'';
      const choices=deviceVoices().map(v=>'<option value="'+html(key(v))+'">'+html(v.name+' · '+v.lang)+'</option>').join('');
      const selection=(v,label)=>'<option value="'+v+'"'+((prefs.spokenReplies||'voice')===v?' selected':'')+'>'+label+'</option>';
      return '<div class="jarvis-voice-profile"><label>Speaking voice<select id="voiceChoice" aria-label="Speaking voice">'+
        '<option value="">Automatic · British English preferred</option>'+portable+choices+'</select></label>'+
        '<label>Read replies<select id="voiceRead" aria-label="Read replies">'+selection('voice','After dictation')+
        selection('always','After every eligible reply')+selection('manual','Only when tapped')+'</select></label>'+
        '<p>Automatic uses your connected VoiceStudio profile when available. Choose an installed voice to keep playback on this device. Private lookups wait for a tap. Portable English downloads once when needed.</p>'+
        '<button class="secondary" type="button" id="voicePreview" data-voice="preview">Hear sample</button></div>';
    }
    function afterRender(){
      if(byId('voiceChoice')){
        const picker=byId('voiceChoice');
        picker.value=prefs.deviceVoice||'';
        if(picker.selectedIndex<0)picker.value='';
        try{root.speechSynthesis?.addEventListener?.('voiceschanged',()=>{
          if(picker!==byId('voiceChoice'))return;
          const known=new Set(Array.from(picker.options,o=>o.value));
          for(const v of root.JarvisSpeech.deviceVoices()){
            const id=root.JarvisSpeech.key(v);
            if(!known.has(id))picker.add(new Option(v.name+' · '+v.lang,id));
          }
          picker.value=prefs.deviceVoice||'';
          if(picker.selectedIndex<0)picker.value='';
        },{once:true});}catch{}
      }
      sync();
    }
    function showDashboard(){
      if(conversation?.active){stop();tell('Conversation ended.');return;}
      if(speech.active){stop();return;}
      if(dashboardTurn){if(chat().canStop())chat().stop();stop();return;}
      modal('Voice / Chat',
        '<span id="voiceHelp" role="status"></span><textarea class="field" id="dashVoiceDraft" rows="2" maxlength="4000" aria-label="Question for JARVIS" placeholder="Ask JARVIS"></textarea>',
        '<button class="secondary" id="dashRecord" data-voice="dashboard">Dictate</button>'+
        '<button class="secondary" id="voicePreview" data-voice="preview">Hear sample</button>'+
        '<button class="primary" id="dashAsk" data-voice="ask" disabled>Ask &amp; listen</button>'+
        '<button class="primary" data-action="dash-open-chat">Open Chat →</button>'+
        '<button class="secondary" id="startHandsFree" data-voice="hands-free" aria-describedby="handsFreeInfo">'+ico('microphone',20)+' Start hands-free</button>'+
        '<small id="handsFreeInfo">English · 46 MB on first use. Audio stays on this device. '+
        (state.connected&&prefs.aiEnabled&&state.inference?.available?'General questions go to your model host as text. ':'Ask for the time, calculations or unit conversions. ')+
        'Questions run automatically. Say “stop listening” or tap End Session.</small>'+
        '<button class="secondary" data-action="dismiss-modal">Close</button>');
      byId('modal').classList.add('voice-sheet');sync();
    }
    function dashboardClose(){
      if(!byId('dashVoiceDraft'))return;
      byId('modal').classList.remove('voice-sheet');
      capture.cancel();voiceDraft=false;
    }
    let quiet=false;
    function begin(forDashboard=false){
      const voiced=voiceDraft;
      voiceDraft=false;stop();
      const auto=forDashboard||(!quiet&&(prefs.spokenReplies==='always'||(voiced&&prefs.spokenReplies!=='manual')));quiet=false;
      const ticket={id:serial,auto,forDashboard};
      if(forDashboard){dashboardTurn=ticket;sync();}
      if(auto){stopMeter();speech.unlock();readBattery();}
      return ticket;
    }
    function readBattery(){
      if(battery||!root.navigator?.getBattery)return;
      try{root.navigator.getBattery().then(b=>battery=b).catch(()=>{});}catch{}
    }
    function complete(t){
      if(!t.output||!t.voice)return;
      const sensitive=t.matches.some(m=>!['calculate','convert_units','get_weather','local_time','model_status'].includes(m.name))||
        !!(t.refs.length||t.output.memoryRecall||t.project||t.privateResponse);
      messages.set(t.output,{localOnly:sensitive});
      const tick=t.voice;
      if(tick.id!==serial||!tick.auto||document.hidden||!['chat','dashboard'].includes(state.page))return;
      if(sensitive){if(tick.forDashboard&&state.page==='dashboard')go('chat');return;}
      void speech.speak(t.output.content,{owner:t.output});
    }
    function readButton(m,i){
      if(!messages.has(m))return '';
      return '<button class="voice-read" type="button" data-say="'+i+'">'+speakerIcon+' Read aloud</button>';
    }
    function controls(){
      return '<div class="voice-state" id="voiceState" role="status" hidden><i></i><span></span><button type="button" data-voice="stop">Cancel</button></div>'+
        '<div id="voiceDraftNote" hidden>Spoken reply on send · <button type="button" data-voice="quiet">Keep quiet</button></div>';
    }
    function navigate(page){
      if(state.page===page)return;
      if(conversation?.active)stop();
      voiceDraft=false;capture.cancel();
      if(!['dashboard','chat'].includes(page)||!['dashboard','chat'].includes(state.page))stop();
    }
    function reset(){quiet=false;voiceDraft=false;stop();speech.dispose();}
    document.addEventListener('visibilitychange',()=>{if(document.hidden)reset();});
    root.addEventListener('pagehide',reset);
    document.addEventListener('keydown',e=>{if(e.key==='Escape')stop();});
    document.addEventListener('input',e=>{
      if(e.target.id==='dashVoiceDraft')sync();
      if(e.target.id==='chatInput'&&!e.target.value.trim()){voiceDraft=false;sync();}
    });
    document.addEventListener('change',e=>{
      if(e.target.id==='voiceChoice'){stop();prefs.deviceVoice=e.target.value;savePrefs();}
      if(e.target.id==='voiceRead'){prefs.spokenReplies=e.target.value;savePrefs();}
    });
    document.addEventListener('click',async e=>{
      const b=e.target.closest('[data-voice],[data-say]');
      if(!b)return;
      if(b.hasAttribute('data-say')){
        const m=state.session[+b.dataset.say],info=messages.get(m);
        if(!info)return;
        const halt=speech.owner===m;stop();stopMeter();
        if(!halt)void speech.speak(m.content,{owner:m,...info});
        return;
      }
      switch(b.dataset.voice){
        case 'hands-free':handsFree();break;
        case 'chat':case 'dashboard':mic(b.dataset.voice);break;
        case 'stop':stop();break;
        case 'quiet':quiet=true;voiceDraft=false;sync();break;
        case 'preview':
          if(speech.active){stop();break;}
          if(byId('dashVoiceDraft')){closeModal();}
          stop();stopMeter();void speech.speak(sample,{owner:'preview'});break;
        case 'ask':{
          const text=byId('dashVoiceDraft')?.value.trim();
          if(!text||capture.active||state.pending)return;
          closeModal();
          const pending=chat().send(text,{dashboard:true}),ticket=dashboardTurn;
          await pending;
          if(ticket&&dashboardTurn===ticket){
            dashboardTurn=null;sync();
            if(state.page==='dashboard'&&!speech.active)go('chat');
          }
          break;
        }
      }
    });
    return {begin,complete,reset,stop,sync,afterRender,profile,showDashboard,dashboardClose,readButton,controls,level,phase,mic,navigate,
      get playing(){return speech.active;},get active(){return !!conversation?.active||capture.active||speech.active;},
      get handsFree(){return !!conversation?.active;},get listening(){return !!conversation?.mic;},
      get progress(){return progress||0;},
      get dictated(){return voiceDraft;},set dictated(v){voiceDraft=v;},
      speakStatus(text){stop();stopMeter();void speech.speak(text,{owner:'status'});},
      cancelMic(){capture.cancel();}};
  };
})(globalThis);
