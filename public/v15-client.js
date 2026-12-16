(function(root){
'use strict';
const notes=[
  ['Dormant agents and event scheduling','AgentsOS explores event-driven workers. JARVIS uses scoped subscriptions, checkpoints and a bounded local supervisor.','https://arxiv.org/abs/2612.15688'],
  ['Typed plans and verification','Check references, declared tools and results at each step. Escalate uncertainty before resuming a workflow.','https://arxiv.org/abs/2612.17231'],
  ['Visual memory and screenshots','Pixel memory matters when text alone cannot recover a visual detail. Keep image previews only for comparisons that require them.','https://arxiv.org/abs/2612.16433'],
  ['Local inference security','A llama.cpp server lifetime issue has an upstream fix. Verify build ancestry and artifacts before starting a managed model.','https://www.zerodayinitiative.com/advisories/ZDI-26-1079/'],
  ['Tool call completion','Partial arguments can lead to unintended actions. Require a complete response and valid arguments before dispatch.','https://github.com/ggml-org/llama.cpp/pull/31638'],
  ['Resumable goals and context','Hermes Agent is a reference for persistent work. Preserve goals and shrink long history before the inference context is full.','https://github.com/NousResearch/hermes-agent'],
  ['Model placement and memory','Magnitude distributes inference across GPU, RAM and SSD. Check separate resource budgets before local routing.','https://github.com/magnitudedev/magnitude'],
  ['Shared agent context','Switch provides a reference for agent collaboration. Share a project checkpoint without granting new permissions.','https://github.com/sandbox-quantum/switch'],
  ['Local search and evidence retrieval','SQLite FTS5 provides indexed search and ranking. Resolve the project and current review state before using saved sources.','https://www.sqlite.org/fts5.html']
].map(([title,excerpt,url])=>({title,excerpt,url,status:'reading list'}));

const id=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
const safeLink=str=>{try{const u=new URL(str);if(u.protocol==='https:'&&!u.username&&!u.password&&!u.port)return u.href;}catch{}return '';};
const imageSrc=s=>/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s)?s:'';
async function space(token,project,kind){
  if(!token)return JSON.stringify(['device',project,kind]);
  if(!root.crypto?.subtle)throw Error('Use a secure connection to open account-specific storage.');
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('jarvis-references-v1/'+token));
  return JSON.stringify([Array.from(new Uint8Array(hash)).join('.'),project,kind]);
}
function local(space,key,add){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('jarvis-local-references',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('lists');
    req.onerror=req.onblocked=()=>reject(Error('This browser could not open local storage.'));
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction('lists',key?'readwrite':'readonly'),store=tx.objectStore('lists');
      const read=store.get(space);
      let result,reason;
      read.onsuccess=()=>{
        result=read.result||[];
        if(!key)return;
        result=result.filter(entry=>entry.id!==key);
        if(add){
          if(result.length>=40){reason='This project has 40 entries. Forget one before saving another.';tx.abort();return;}
          result.unshift(add);
        }
        store.put(result,space);
      };
      tx.oncomplete=()=>{db.close();resolve(result);};
      tx.onabort=()=>{db.close();reject(Error(reason||'Could not save on this device. Check available space.'));};
    };
  });
}
async function raster(file){
  if(!file||!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>8388608)throw Error('Choose a PNG, JPEG or WebP under 8 MiB.');
  const img=new Image(),src=URL.createObjectURL(file);
  try{
    await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('This image could not be opened.'));img.src=src;});
    const width=img.naturalWidth,height=img.naturalHeight;
    if(!width||!height||width*height>20000000)throw Error('Choose an image up to 20 megapixels.');
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    const paint=(w,h)=>{canvas.width=w;canvas.height=h;ctx.fillStyle='#000';ctx.fillRect(0,0,w,h);ctx.drawImage(img,0,0,w,h);};
    paint(9,8);
    const fingerprint=root.jarvisVisualMatch(ctx.getImageData(0,0,9,8).data);
    const k=Math.min(1,720/Math.max(width,height));
    paint(Math.max(1,Math.round(width*k)),Math.max(1,Math.round(height*k)));
    const preview=canvas.toDataURL('image/jpeg',.82);
    return {width,height,fingerprint,preview};
  }finally{URL.revokeObjectURL(src);}
}

root.createJarvisUpdates=function({state,html,api}){
  const project=()=>state.currentProject||'JARVIS';
  const date=t=>new Date(t).toLocaleString();
  const field=(name,label,n=120,type='text')=>`<label>${label}<input class="field" name="${name}" type="${type}" maxlength="${n}" required></label>`;
  const box=(kind,title,content)=>`<details class="note-card j15" data-j15="${kind}"><summary>${title}</summary><div class="stack j15body">${content}<div role="status" data-report></div><div class="stack" data-output></div></div></details>`;
  const button=(action,label,value='')=>`<button class="secondary" type="button" data-jcmd="${action}" data-ref="${html(value)}">${html(label)}</button>`;
  const storage=()=>`<p class="small muted">${html(project())} · Saved in this browser${state.connected?' for this host connection':' on this device'}. Clearing website data removes these records.</p>`;
  const visuals=()=>box('visual','Visual references',storage()+`
    <p>Choose a screenshot to compare with saved references. Images stay on this device.</p>
    <label>Current screenshot<input class="field" type="file" accept="image/png,image/jpeg,image/webp" data-picture></label>
    <div data-current></div>
    <form class="stack" data-jform="saveVisual">${field('title','Reference name')}
      <label>What should JARVIS remember?<textarea class="field" rows="2" maxlength="600" name="note"></textarea></label>
      <label><input type="checkbox" name="keep"> Keep a preview up to 720 px</label>
      <small>By default only the name, notes, size and a coarse visual fingerprint are saved.</small>
      <button class="primary">Save reference</button>
    </form>
    <label>Find a reference<input class="field" type="search" data-filter placeholder="Search names and notes"></label>
    ${button('clear','Clear comparison')}`);
  const research=()=>box('research','Research investigator',storage()+`
    <form class="stack" data-jform="investigate">
      ${field('query','Research question',400,'search')}
      <label>Evidence<select name="scope" class="field"><option value="local">Device sources + Dec 13 reading list</option>${state.connected?'<option value="host">Host project sources</option>':''}</select></label>
      <label>Search depth<select name="mode" class="field"><option value="quick">Quick · 1 pass</option><option value="standard" selected>Standard · up to 2</option><option value="deep">Deep · up to 3</option><option value="forensic">Forensic · up to 4</option></select></label>
      <button class="primary">Investigate</button>
    </form>
    <small>Searches saved evidence only. Coverage reflects matched words. Review the original sources before relying on them.</small>
    <details><summary>Add a device source</summary><form class="stack" data-jform="saveSource">
      ${field('title','Title',240)}${field('url','HTTPS source',2048,'url')}
      <label>Evidence<textarea class="field" name="excerpt" rows="3" maxlength="2000" required></textarea></label>
      <button class="secondary">Save on device</button></form></details>
    ${button('reading','December 13 reading list')}${button('sources','Manage device sources')}`);
  const fleet=()=>research()+box('watch','Goals & priority inbox',state.connected?`
    <p>${html(project())} · Watch for changes and prepare a briefing when a condition is met. Tasks and handoffs cover the workspace. Research uses this project.</p>
    <form class="stack" data-jform="goal">${field('title','Briefing name')}
      <label>When to prepare<select class="field" name="mode"><option value="ready">Tasks clear and a source verified</option><option value="verified">A project source is verified</option><option value="clear">All tasks are clear</option></select></label>
      <button class="primary">Track goal</button></form>
    ${button('refresh','Check now')}`:'<p>Connect the JARVIS host to run background checks and resume saved goals.</p>')+
    box('host','Inference health',state.connected?button('health','Check local service'):'<p>Connect the JARVIS host to inspect local model integrity, patch checks, memory and routing.</p>');
  function attach(el){
    const kind=el.dataset.j15,token=state.connected?state.token:'',group=project();
    const alive=()=>el.isConnected&&token===(state.connected?state.token:'')&&group===project();
    const q=s=>el.querySelector(s),out=q('[data-output]'),status=q('[data-report]');
    let rows=[],picture=null,version=0,busy=false,started=false,last,request;
    const read=async(key,add)=>{
      if(!root.indexedDB)throw Error('Device storage is unavailable.');
      const scope=await space(token,group,kind);
      if(alive())rows=await local(scope,key,add);
    };
    const item=(title,contents)=>`<div class="j15item"><strong>${html(title)}</strong>${contents}</div>`;
    const img=(url,alt)=>imageSrc(url)?`<img class="j15image" src="${url}" alt="${html(alt)}">`:'';
    function renderPictures(){
      const text=q('[data-filter]').value.trim().toLowerCase();
      const visible=rows.filter(r=>(r.title+' '+r.note).toLowerCase().includes(text)).map(r=>({...r,match:picture?root.jarvisVisualMatch(picture.fingerprint,r.fingerprint):null}));
      visible.sort((a,b)=>b.match-a.match);
      q('[data-current]').innerHTML=picture?img(picture.preview,'Selected image'):'';
      out.innerHTML=visible.map(r=>item(r.title,`<p>${html(r.note)}</p><small>${Number(r.width)} × ${Number(r.height)} · ${date(r.at)}${picture?' · '+r.match+'% visual similarity':''}</small>
        ${r.preview?`<div class="j15pair">${picture?img(picture.preview,'Current'):''}${img(r.preview,'Saved reference')}</div>`:'<small>Fingerprint only</small>'}
        ${button('forget','Forget',r.id)}`)).join('')||'<small>No matching references saved.</small>';
    }
    function sources(){
      out.innerHTML=rows.map(r=>item(r.title,`<p>${html(r.excerpt)}</p><small>${html(r.status)}</small><a href="${html(safeLink(r.url))}" target="_blank" rel="noopener noreferrer">Review source ↗</a>
        ${button('mark',r.status==='verified'?'Clear review':'Mark verified',r.id)}${button('forget','Forget',r.id)}`)).join('')||'<small>No device sources yet.</small>';
    }
    function findings(d){
      out.innerHTML=item(d.stop,`<p>${d.reviewed} verified sources · goal ${d.target} · ${d.steps.length} ${d.steps.length===1?'pass':'passes'}</p>
        <p>Missing terms · ${html(d.gaps.join(', ')||'None')}<br>Without reviewed support · ${html(d.unverified.join(', ')||'None')}</p>
        <details><summary>Search trail</summary>${d.steps.map(s=>`<p>${html(s.label)} · +${s.added}<br>${html(s.keys.join(', '))}</p>`).join('')}</details>`)+
        d.results.map((r,i)=>item((i+1)+'. '+r.title,`<p>${html(r.excerpt)}</p><small>${html(r.status)} · ${html(r.matches.join(', ')||'Related concept')}</small>
        <a href="${html(safeLink(r.url))}" target="_blank" rel="noopener noreferrer">Open source ↗</a>`)).join('');
    }
    function watch(d){
      last=d;
      out.innerHTML=`<small>${html(d.status)} · ${d.budget.used} / ${d.budget.limit} daily checks</small>`+
        d.inbox.map(r=>item(r.title,`<small>${html(r.priority)} · ${date(r.at)}</small><p>${html(r.detail)}</p>${button('ack','Dismiss notice',r.id)}`)).join('')+
        d.goals.map(r=>item(r.title,`<small>${html(r.status)} · ${date(r.at)}</small><p>${html(r.blocker||r.summary)}</p>${r.status==='waiting'?button('cancel','Cancel goal',r.id):''}`)).join('')+
        '<b>Subscriptions</b>'+d.agents.map(a=>item(a.label,`<small>${a.runs} checks</small>${button('watch',a.enabled?'Pause':'Watch',a.id)}`)).join('')+
        d.context.map(c=>item(c.source,`<p>${html(c.detail)}</p><small>${date(c.at)}</small>`)).join('');
    }
    async function run(fn){
      if(busy||!alive())return;
      busy=true;status.textContent='Checking…';
      el.querySelectorAll('button').forEach(b=>b.disabled=true);
      try{
        const report=await fn();
        if(alive())status.textContent=report||'';
      }catch(e){if(alive())status.textContent=e.message||'Could not finish this action.';}
      finally{busy=false;el.querySelectorAll('button').forEach(b=>b.disabled=false);}
    }
    async function action(cmd,ref,form){
      const values=form?Object.fromEntries(new FormData(form)):{};
      if(cmd==='health'){
        const h=await api('/api/host/inference');
        if(alive())out.innerHTML=item((h.managed?'Managed':'External')+' · '+h.state,`<p>Build ${html(h.build||'unknown')} · ${h.ramFreeMiB} MiB RAM free</p>
          <p>Patch checks ${h.verifiedPatches} / ${h.totalPatches} · ${html(h.security)}<br>File integrity · ${html(h.integrity)}</p>
          <p>Adaptive routing · ${html(h.routing)}<br>${h.approved} eligible · ${h.resourceLimits} resource policies</p>${h.warning?`<small>${html(h.warning)}</small>`:''}`);
        return;
      }
      if(kind==='watch'){
        const body={action:cmd,project:group};
        if(cmd==='goal'){
          const key=JSON.stringify(values);
          if(request?.key!==key)request={key,id:id()};
          Object.assign(body,values,{requestId:request.id});
        }
        if(cmd==='watch')Object.assign(body,{agent:ref,enabled:!last.agents.find(a=>a.id===ref).enabled});
        if(cmd==='cancel')Object.assign(body,{id:ref,revision:last.goals.find(g=>g.id===ref).revision});
        if(cmd==='ack')body.id=ref;
        const d=await (cmd==='list'?api('/api/supervisor?project='+encodeURIComponent(group)):api('/api/supervisor','POST',body));
        if(!alive())return;
        if(form){form.reset();request=null;}
        watch(d);return;
      }
      if(cmd==='reading'){
        out.innerHTML=notes.map(r=>item(r.title,`<p>${html(r.excerpt)}</p><a href="${html(safeLink(r.url))}" target="_blank" rel="noopener noreferrer">Open source ↗</a>`)).join('');
        return 'Nine starting points. These notes do not count as verified evidence.';
      }
      if(cmd==='investigate'){
        let d;
        if(values.scope==='host'){
          d=await api('/api/research/investigate','POST',{project:group,query:values.query,mode:values.mode});
        }else{
          await read();
          d=root.jarvisInvestigate(values.query,values.mode,()=>rows.concat(notes));
        }
        if(alive())findings(d);
        return;
      }
      if(cmd==='saveVisual'||cmd==='saveSource'){
        const data={title:values.title.trim(),at:Date.now(),id:id()};
        if(!data.title)throw Error('Enter a name.');
        if(cmd==='saveVisual'){
          if(!picture)throw Error('Choose a screenshot first.');
          Object.assign(data,picture,{note:values.note.trim()});
          if(!values.keep)delete data.preview;
        }else{
          Object.assign(data,{excerpt:values.excerpt.trim(),url:safeLink(values.url),status:'unverified'});
          if(!data.url||!data.excerpt)throw Error('Provide an HTTPS link and evidence.');
        }
        await read(data.id,data);
        form.reset();
      }else if(cmd==='mark'){
        const r=rows.find(entry=>entry.id===ref);
        if(!r)throw Error('Refresh your sources.');
        await read(ref,{...r,status:r.status==='verified'?'unverified':'verified'});
      }else if(cmd==='forget')await read(ref);
      else if(cmd==='clear'){picture=null;version++;q('[data-picture]').value='';q('[data-filter]').value='';}
      else await read();
      if(alive())kind==='visual'?renderPictures():sources();
      if(form)return 'Saved on this device.';
      if(cmd==='forget')return 'Removed from this device.';
    }
    el.addEventListener('toggle',()=>{
      if(!el.open)return;
      if(kind==='watch'&&state.connected){
        run(()=>action('list'));
        if(!started){
          const poll=setInterval(()=>{
            if(!alive()){clearInterval(poll);return;}
            if(el.open&&!document.hidden&&!busy&&!out.contains(document.activeElement))run(()=>action('list'));
          },15000);
        }
      }
      if(started)return;
      started=true;
      if(kind==='visual')run(()=>action('list'));
    });
    el.addEventListener('submit',e=>{
      if(!e.target.dataset.jform)return;
      e.preventDefault();e.stopPropagation();
      run(()=>action(e.target.dataset.jform,'',e.target));
    });
    el.addEventListener('click',e=>{
      const b=e.target.closest('[data-jcmd]');
      if(!b)return;
      e.preventDefault();e.stopPropagation();
      run(()=>action(b.dataset.jcmd,b.dataset.ref));
    });
    if(kind==='visual'){
      q('[data-filter]').oninput=renderPictures;
      q('[data-picture]').onchange=async e=>{
        const seq=++version;
        picture=null;renderPictures();
        const file=e.target.files[0];
        if(!file)return;
        try{
          const candidate=await raster(file);
          if(!alive()||seq!==version)return;
          picture=candidate;renderPictures();status.textContent='Sorted by visual similarity.';
        }catch(err){if(alive()&&seq===version)status.textContent=err.message;}
      };
    }
  }
  return {fleet,visuals,afterRender(){
    if(state.page==='memory'||state.page==='code')document.querySelectorAll('[data-j15]').forEach(attach);
  }};
};
})(globalThis);
