// One pending read per chat. Grants, continuation state and sign-in URLs
// never enter conversation messages, saved history or the model context.
(function(root){
  'use strict';
  root.createJarvisChat=function({state,prefs,render,html,stream,api,requestConnect,tell,voice}){
    const engine=root.JarvisChatSkills;
    const item=id=>document.getElementById(id);
    const service=k=>k==='calendar'?'Google Calendar':'Gmail';
    let turn,wait,timer,indicator='',draft='',continuation=null,reviewSerial=0;
    function discard(){
      clearTimeout(timer);timer=null;wait=null;
      turn?.controller.abort();turn=null;indicator='';state.pending=false;
    }
    function reset(){voice?.reset();discard();draft='';continuation=null;}
    function fresh(){reset();state.session=[];}
    function valid(t){return t===turn&&t.session===state.session&&t.token===state.token&&!t.controller.signal.aborted;}
    function draw(){
      if(state.page!=='chat')return;
      const field=item('chatInput');
      if(field)draft=field.value;
      const focused=field&&document.activeElement===field;
      const cursor=focused?[field.selectionStart,field.selectionEnd]:null;
      render();
      const next=item('chatInput');if(next&&draft)next.value=draft;
      if(next&&focused&&draft){next.focus({preventScroll:true});next.setSelectionRange(...cursor);}
    }
    function status(s){
      indicator=s;
      if(item('chatWorking'))item('chatWorking').textContent=s;
    }
    function progress(){
      if(!state.pending||!indicator)return '';
      return `<div class="chat-working" role="status"><i aria-hidden="true"></i><span id="chatWorking">${html(indicator)}</span></div>`;
    }
    function inline(m){
      if(!wait||wait.turn.output!==m||!valid(wait.turn))return '';
      if(wait.kind==='review'){
        const {review,serial}=wait;
        return `<div class="chat-grant chat-review"><p>${html(review.target)}</p>
        <button type="button" class="chat-connect" data-chat-review="${serial}">${html(review.label)}</button>
        <button type="button" data-chat-cancel>Cancel</button></div>`;
      }
      if(wait.kind==='host')return '<button type="button" class="chat-connect" data-chat-host>Connect JARVIS</button>';
      const label=service(wait.kind);
      const note=wait.kind==='calendar'?'Read event times and titles on your primary calendar.':'Request read-only Gmail metadata access to count unread inbox messages.';
      return `<div class="chat-grant"><p>${html(note)}</p><a class="chat-connect" data-chat-auth href="${html(wait.url)}" target="_blank" rel="noopener noreferrer">Connect ${label}</a>
        <button type="button" data-chat-cancel>Stop waiting</button><p role="status" id="chatGrantStatus">${wait.started?'Waiting for Google…':'Your question will resume after sign-in.'}</p></div>`;
    }
    function update(t,text){
      if(!valid(t))return;
      if(!t.output){t.output={role:'assistant',content:text,privateTurn:t.privateTurn};state.session.push(t.output);}
      else t.output.content=text;
    }
    async function bind(t,auth){
      const u=new URL(auth.url);
      const nonce=u.searchParams.get('state');
      if(!['calendar','mail'].includes(auth.kind)||u.origin!=='https://accounts.google.com'||u.pathname!=='/o/oauth2/v2/auth'||
          u.username||u.password||u.hash||!nonce||!/^[a-zA-Z0-9_-]{32,100}$/.test(nonce))throw Error('Invalid Google sign-in response.');
      const response=await fetch('/api/chat/google/status?kind='+auth.kind,{
        headers:{Authorization:'Bearer '+t.token,'X-Jarvis-OAuth-State':nonce},signal:t.controller.signal,
        credentials:'same-origin',redirect:'error',cache:'no-store'});
      if(!valid(t))return;
      if(!response.ok)throw Error('Use the local server address registered for Google sign-in and try again.');
      const data=await response.json();
      if(!valid(t))return;
      if(!data.bound&&!data.connected)throw Error('The sign-in request expired. Please ask again.');
      wait={turn:t,kind:auth.kind,url:u.href,started:false,until:Date.now()+300000};
      const offered=wait;
      if(data.connected)timer=setTimeout(()=>poll(offered),0);
      else timer=setTimeout(()=>{if(wait===offered)cancel('Sign-in expired. Please ask again.');},300000);
    }
    function cancel(msg){
      if(!wait)return;
      const t=wait.turn;
      if(valid(t)&&msg)update(t,t.output.content+'\n'+msg);
      discard();draw();
    }
    async function poll(w){
      if(!w||w!==wait||!valid(w.turn))return;
      if(Date.now()>=w.until)return cancel('Sign-in expired. Ask again when you’re ready.');
      try{
        const data=await api('/api/chat/google/status?kind='+w.kind);
        if(w!==wait||!valid(w.turn))return;
        if(data.connected){
          const t=w.turn;
          if(t.resumed.has(w.kind))return cancel('Access needs to be renewed. Please ask again.');
          t.resumed.add(w.kind);
          wait=null;return run(t);
        }
        if(data.denied||!data.pending)return cancel('Google access was not granted. The request stopped.');
      }catch{
        if(w!==wait||!valid(w.turn))return;
        if(item('chatGrantStatus'))item('chatGrantStatus').textContent='Checking the connection again…';
      }
      timer=setTimeout(()=>poll(w),1800);
    }
    function authClick(){
      const w=wait;
      if(!w||w.kind==='host'||w.started||!valid(w.turn))return;
      clearTimeout(timer);w.started=true;
      if(item('chatGrantStatus'))item('chatGrantStatus').textContent='Waiting for Google…';
      timer=setTimeout(()=>poll(w),1200);
    }
    function body(t){
      return {message:t.message,messages:t.history,fileRefs:t.refs,generate:prefs.aiEnabled,
        ...(prefs.hostChatOnly?{inferenceScope:'host'}:{}),...(prefs.compactChat?{promptMode:'compact'}:{}),
        ...(prefs.aiEnabled&&t.project?{memoryProject:t.project,...(t.bookmark?{memoryBookmark:t.bookmark}:{})}:{}),
        temperature:Math.max(0,Math.min(2,Number(prefs.temperature)||0)),
        maxTokens:Math.max(1,Math.min(2048,Math.round(Number(prefs.maxTokens)||512)))};
    }
    async function offline(t){
      const answers=[];
      let needsHost=!t.matches.length;
      for(const intent of t.matches){
        if(!valid(t))return;
        status(intent.status);
        if(['calculate','get_weather','local_time','convert_units'].includes(intent.name)){
          answers.push(await engine.local(intent,{signal:t.controller.signal}));
        }else if(intent.name==='list_tasks'||intent.name==='workspace_summary'){
          const tasks=Array.isArray(state.tasks)?state.tasks.filter(x=>x&&typeof x.text==='string'):[],open=tasks.filter(x=>!x.done);
          if(intent.name==='workspace_summary')answers.push(`On this device, ${open.length} of ${tasks.length} tasks are open.`);
          else answers.push(!open.length?'No open tasks are saved on this device.':
            `Open tasks on this device${open.length>10?' (first 10 shown)':''}\n`+open.slice(0,10).map(r=>'• '+r.text.slice(0,160)).join('\n'));
        }else if(intent.name==='model_status')answers.push('This chat is running on your device without a connected model server.');
        else needsHost=true;
      }
      if(needsHost){
        const target=t.matches.find(i=>i.name==='check_calendar'||i.name==='check_mail');
        const detail=target?service(target.name==='check_calendar'?'calendar':'mail'):'this request';
        const connect=state.config?.authMode==='development';
        answers.push(connect?`Connect to your local JARVIS server to continue with ${detail}.`:
          `Open Chat on your local JARVIS server for ${detail}. Here I can check the time, calculate, convert units, look up city weather and manage tasks on this device.`);
        if(connect&&valid(t))wait={turn:t,kind:'host'};
      }
      return {reply:answers.join('\n\n')};
    }
    function offer(t,review){
      update(t,review.reply);
      if(review.label)wait={kind:'review',turn:t,review,serial:++reviewSerial};
    }
    async function authorize(button){
      const pending=wait;
      if(pending?.kind!=='review'||state.pending||String(pending.serial)!==button.dataset.chatReview||
        !valid(pending.turn)||state.page!=='chat')return;
      const t=pending.turn;
      wait=null;
      if(pending.review.weather){
        if(Date.now()>=pending.review.expires){
          update(t,'That forecast request has expired. Ask again with the city.');draw();return;
        }
        t.message=pending.review.weather;t.matches=engine.route(t.message);
        t.history=[{role:'user',content:t.message}];
        return run(t);
      }
      state.pending=true;t.saving=true;indicator='Saving task…';draw();
      try{
        const reply=await pending.review.confirm(()=>valid(t));
        if(valid(t))update(t,reply);
      }catch{
        if(valid(t))update(t,'I couldn’t verify this task change. Check Tasks before trying again.');
      }finally{
        if(valid(t)){state.pending=false;t.saving=false;indicator='';draw();}
      }
    }
    function stop(){
      if(!turn||!state.pending||turn.saving||!valid(turn))return;
      voice?.stop();turn.privateTurn=turn.prompt.privateTurn=true;
      update(turn,'Stopped.');
      turn.output.privateTurn=true;
      continuation=null;discard();draw();
    }
    function canStop(){return !!(turn&&state.pending&&!turn.saving&&valid(turn));}
    async function run(t){
      if(!valid(t))return;
      state.pending=true;
      indicator=t.intent?'Checking tasks…':t.matches[0]?.status||'Thinking…';
      if(t.output){state.session=state.session.filter(x=>x!==t.output);t.session=state.session;t.output=null;}
      draw();
      try{
        let result,last=0;
        if(t.intent){
          const proposal=await root.JarvisChatWorkspace.preview(t.intent,state,api,t.controller.signal);
          if(valid(t))offer(t,proposal);
          return;
        }
        if(!state.connected)result=await offline(t);
        else{
          const data=body(t);
          if(prefs.streamEnabled!==false&&typeof root.TextDecoder==='function'&&
            (t.matches.length||(prefs.aiEnabled&&state.inference?.available))&&!t.refs.length){
            result=await stream(data,partial=>{
              if(!valid(t))return;
              indicator='';update(t,partial);
              if(performance.now()-last>85){last=performance.now();draw();}
            },s=>{if(valid(t))status(s);},t.controller.signal);
          }
          if(!valid(t))return;
          if(!result)result=await api('/api/assistant','POST',data,true,t.controller.signal);
        }
        if(!valid(t))return;
        if(!result?.reply)throw Error('No response was received.');
        update(t,result.reply);
        if(result.auth||result.usage?.privateTurn)t.privateTurn=t.prompt.privateTurn=t.output.privateTurn=true;
        if(result.auth){
          await bind(t,result.auth);return;
        }
        if(!wait)continuation=root.JarvisFollowup.remember(t.matches,state.connected);
        if(result.usage?.memoryRecall)t.output.memoryRecall=result.usage.memoryRecall;
        if(!wait&&valid(t)){
          t.privateResponse=!!(result.usage?.privateTurn&&!t.matches.length);
          voice?.complete(t);
        }
        if(state.connected){
          if(t.refs.every((v,i)=>state.files.attached[i]===v))state.files.attached=state.files.attached.slice(t.refs.length);
          // Never persist private lookups, account challenges or drafts.
          if(!t.privateTurn&&!wait){
            await Promise.allSettled([{role:'user',text:t.text},{role:'assistant',text:result.reply}].map(entry=>
              api('/api/history','POST',{id:root.crypto?.randomUUID?.()||Date.now().toString()+Math.random(),...entry})));
          }
        }
      }catch(e){
        if(!valid(t))return;
        t.prompt.privateTurn=true;
        update(t,t.intent?'I couldn’t read your task list. Check Tasks and try again.':
          'I couldn’t complete that request. '+(e.message||'Check the connection and try again.'));
        t.output.privateTurn=true;
      }finally{
        if(valid(t)){state.pending=false;indicator='';draw();}
      }
    }
    async function send(content,options={}){
      const text=content.trim();if(state.pending||!text)return;
      const ticket=voice?.begin(options.dashboard===true);
      const prior=turn&&valid(turn)&&turn.project===state.memoryChatProject?continuation:null;
      continuation=null;
      if(wait?.kind==='review'&&valid(wait.turn))update(wait.turn,'Review dismissed.');
      discard();
      const intent=root.JarvisChatTasks.parse(text);
      const next=intent||state.files.attached.length?null:root.JarvisFollowup.resolve(prior,text);
      const message=next?.message||text;
      const matches=intent?[]:engine.route(message);
      const privateTurn=!!(intent||next||matches.length||!state.connected);
      const history=privateTurn?[]:state.session.filter(m=>!m.privateTurn&&['user','assistant'].includes(m.role)).slice(-29)
        .map(({role,content})=>({role,content}));
      const prompt={role:'user',content:text,privateTurn};
      history.push({role:'user',content:message});
      state.session.push(prompt);draft='';
      if(item('chatInput'))item('chatInput').value='';
      turn={voice:ticket,text,message,matches,intent,session:state.session,privateTurn,prompt,history,token:state.token,controller:new AbortController(),
        refs:state.files.attached.slice(),project:state.memoryChatProject,bookmark:state.memoryBookmark,resumed:new Set()};
      if(next?.clarify){continuation={...prior,pendingDay:next.pendingDay};update(turn,next.clarify);draw();return;}
      if(next?.confirm){
        const weather='Weather in '+next.confirm+' '+next.day;
        const selected=engine.route(weather);
        if(selected.length===1&&selected[0].args.location===next.confirm){
          offer(turn,{reply:'Check the weather in '+next.confirm+' '+next.day+'?',target:'Open-Meteo will receive the city name.',
            label:'Check weather',weather,expires:prior.until});
        }else update(turn,'Please ask for the weather with a city and province or country.');
        draw();return;
      }
      await run(turn);
    }
    function afterConnect(){
      const t=wait?.kind==='host'&&wait.turn;
      if(t&&t.session===state.session&&state.connected&&!t.resumed.has('host')){
        t.token=state.token;t.resumed.add('host');wait=null;void run(t);
      }else if(turn&&turn.token!==state.token)discard();
    }
    function servicePage(kind){
      const name=service(kind);
      const hint=kind==='calendar'?'Ask about today’s or tomorrow’s meetings. JARVIS reads the titles and times on your primary calendar.':'Ask how many unread messages are in your inbox. JARVIS reads the count only.';
      return `<div class="note-card"><strong>${name}</strong><p>${hint} If Google needs permission, Chat will ask when you make the request.</p>
      <button class="secondary" data-go="chat">Open Chat</button>
      ${state.connected?`<button class="secondary" data-chat-forget="${kind}">Disconnect ${name}</button>`:''}</div>`;
    }
    document.addEventListener('click',async e=>{
      const b=e.target.closest('[data-chat-auth],[data-chat-cancel],[data-chat-host],[data-chat-forget],[data-chat-review],[data-chat-stop]');
      if(!b)return;
      if(b.hasAttribute('data-chat-stop'))return stop();
      if(b.hasAttribute('data-chat-review'))return authorize(b);
      if(b.hasAttribute('data-chat-auth'))return authClick();
      if(b.hasAttribute('data-chat-cancel')&&wait?.kind==='review'){
        if(valid(wait.turn))update(wait.turn,wait.review.weather?'Forecast cancelled.':'Cancelled. No tasks changed.');
        discard();draw();return;
      }
      if(b.hasAttribute('data-chat-cancel'))return cancel('Automatic retry stopped. Close Google to cancel sign-in.');
      if(b.hasAttribute('data-chat-host'))return requestConnect();
      const k=b.dataset.chatForget;
      if(state.connected&&['mail','calendar'].includes(k)&&root.confirm('Disconnect '+service(k)+' from JARVIS?')){
        if(wait?.kind===k)cancel('Sign-in stopped.');
        const token=state.token;
        try{
          const data=await api('/api/chat/google?kind='+k,'DELETE');
          if(state.token===token)tell(data.revoked===false?'Disconnected locally. Google did not confirm revocation.':service(k)+' disconnected.');
        }catch{if(state.token===token)tell('Couldn’t disconnect. Check your JARVIS server.');}
      }
    });
    // Voice sessions have their own short context. They cannot inherit a
    // pending approval, file, task, lookup or recalled project passage.
    function voiceReady(){
      return !state.pending&&!wait&&!state.files.attached.length&&!state.memoryChatProject&&!state.memoryBookmark;
    }
    function voiceSession(){
      const session=state.session,token=state.token,connected=state.connected;
      const canGenerate=!!(connected&&prefs.aiEnabled&&state.inference?.available);
      const ready=()=>session===state.session&&token===state.token&&state.connected===connected&&voiceReady();
      const history=[];
      let prior=null,previous='';
      async function ask(text,signal){
        if(!ready()||signal.aborted)return;
        const live=()=>ready()&&!signal.aborted;
        const next=root.JarvisFollowup.resolve(prior,text);
        const msg=next?.message||text;
        const matches=engine.route(msg);
        if(root.JarvisChatTasks.parse(text)||matches.some(m=>!['local_time','calculate','convert_units'].includes(m.name))||
            /\b(?:approve|confirm|authori[sz]e|send|delete|remove|publish|email|calendar|inbox|schedule|password|unlock|account|remind|tasks?|weather|forecast)\b/i.test(text))
          return {review:text};
        const responses=[];
        let generated=false;
        if(matches.length){
          for(const match of matches){
            if(!live())return;
            responses.push(await engine.local(match,{signal}));
          }
        }else if(/^(?:hello|hey|hi|jarvis|are you there|good (?:morning|afternoon|evening))(?: jarvis)?[?!.]*$/i.test(text)){
          responses.push('Right here. What can I do for you?');
        }else if(/^(?:repeat(?: that)?|say that again|one more time)$/i.test(text)&&previous){
          responses.push(previous);
        }else if(/^(?:help|what can you do|what can i ask)(?: me)?[?!.]*$/i.test(text)){
          responses.push('Ask for the time, a calculation or a unit conversion. '+(canGenerate?'You can also ask your local model a question. ':'')+'Say stop listening to finish.');
        }else if(canGenerate&&prefs.aiEnabled&&state.inference?.available){
          const result=await api('/api/assistant','POST',{handsFree:true,message:text,generate:true,inferenceScope:'host',
            messages:[...history.slice(-8),{role:'user',content:text}],maxTokens:220,promptMode:'compact'},true,signal);
          if(!live()||!result?.reply||result.auth||result.usage?.privateTurn||result.usage?.memoryRecall)return;
          responses.push(result.reply);generated=true;
        }else{
          responses.push('I can answer time, maths and unit questions here. For general conversation, open JARVIS on your model host.');
        }
        if(!live())return;
        const content=responses.join('\n\n');
        const owner={role:'assistant',content,privateTurn:true};
        session.push({role:'user',content:text,privateTurn:true},owner);
        if(generated)history.push({role:'user',content:text},{role:'assistant',content});
        if(content!==previous)prior=root.JarvisFollowup.remember(matches,false);
        previous=content;
        return {answer:content,owner};
      }
      return {ask,ready,canGenerate};
    }
    return {voiceReady,voiceSession,send,inline,progress,reset,fresh,afterConnect,servicePage,stop,canStop};
  };
})(globalThis);
