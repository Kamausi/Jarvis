(function(root){
  'use strict';
  root.createModelRegistry=function({state,api,html,examples}){
    const core=root.JarvisRegistry, store=core.storage(()=>root.localStorage);
    const demo=examples.records.map(({report,...r})=>({...r,reports:[report]}));
    const el=id=>document.getElementById(id);
    const connected=()=>!!(state.connected&&state.token);
    const last=a=>a[a.length-1];
    const latest=r=>r&&last(r.reports);
    const title=r=>r.route?r.name+' · '+r.route:r.name.replace(/\.safetensors$/i,'');
    const wins=m=>m.passed.split('1').length-1;
    const score=m=>wins(m)+' / '+m.passed.length;
    const number=n=>Number(n.toPrecision(4)).toLocaleString(undefined,{maximumFractionDigits:6});
    const stamp=m=>new Date(m.at).toLocaleString();
    const desc=m=>score(m)+' · '+m.suite+' · '+stamp(m);
    let mode='examples',id=demo[1].id,vs='',run=-1,draft=null,saved=[],notice='',host=null,busy=false,epoch=0,denied=false;
    function reset(){
      ++epoch;host=null;busy=false;draft=null;mode='examples';id=demo[1].id;vs='';run=-1;notice='';saved=[];
      const out=el('mrAdvice');if(out)out.textContent='';
      redraw();
    }
    function read(){
      try{saved=store.read();denied=false;}
      catch{saved=[];denied=true;notice='Browser storage is unavailable or unreadable. Existing data has been left untouched.';}
    }
    function rows(){return mode==='examples'?demo:mode==='saved'?saved:connected()&&host?host.records:[];}
    function pick(key){id=key;run=-1;vs='';}
    function selected(){return rows().find(r=>r.id===id)||rows()[0];}
    function show(modeName){
      mode=modeName;draft=null;notice='';
      if(mode==='saved')read();
      pick(mode==='examples'?demo[1].id:mode==='host'?host?.selectedId:'');
    }
    function jump(key){el(key)?.scrollIntoView?.({block:'start'});}
    function offer(r,origin){
      if(busy){status('A host review is in progress. Save the checkpoint when it finishes.');jump('modelRegistry');return;}
      show('saved');
      const key=r.checkpointId||r.sha256;
      const old=saved.find(v=>v.id===key);
      if(!denied){
        if(old){pick(key);notice='This fingerprint is already saved.';}
        else draft={id:key,name:r.name,role:'General',family:'Unspecified',origin,parentId:null,
          bytes:r.bytes??null,parameters:r.parameters??null,minimumMiB:null,reports:[]};
      }
      redraw();jump('modelRegistry');
    }
    const btn=(action,text,main=false,disable=false)=>`<button type="button" data-mr="${action}" class="${main?'mr-main':''}" ${disable?'disabled':''}>${html(text)}</button>`;
    const options=(items,key)=>items.map(([value,label])=>`<option value="${html(value)}" ${value===key?'selected':''}>${html(label)}</option>`).join('');
    const list=(key,name,items,value,disabled=false)=>`<label>${html(name)}<select id="mr${key}" ${disabled?'disabled':''}>${options(items,value)}</select></label>`;
    const bar=(name,m,before)=>`<div class="mr-row"><span>${html(name)}</span><b>${score(m)}</b></div><div class="mr-track"><i class="${before?'mr-before':''}" style="width:${100*wins(m)/m.passed.length}%"></i></div>`;
    const help=text=>`<p class="mr-note">${html(text)}</p>`;
    const metrics=m=>`${html(m.hardware)} · ${number(m.p95Ms)} ms p95${m.peakMiB==null?'':' · '+number(m.peakMiB)+' MiB peak RSS'}`;
    function lineage(r){
      const path=[r];
      while(path[0].parentId&&path.length<=rows().length){
        const parent=rows().find(v=>v.id===path[0].parentId);
        if(!parent)break;
        path.unshift(parent);
      }
      return `<details><summary>${r.route?'Route':'Lineage'} &amp; measurements</summary>
        <p>${path.map(v=>html(title(v))).join(' → ')}</p>
        ${help([r.family,r.role,r.origin,r.bytes==null?'':r.bytes.toLocaleString()+' bytes',r.parameters==null?'':r.parameters.toLocaleString()+' parameters',r.minimumMiB==null?'':r.minimumMiB+' MiB minimum RAM'].filter(Boolean).join(' · '))}
        <p class="mr-id">${r.route?'Route ID':'Checkpoint SHA-256'}<br>${html(r.id)}</p>
        ${[...r.reports].reverse().map(m=>`<div class="mr-run"><b>${html(desc(m))}</b><br>${metrics(m)}<p class="mr-id">Suite SHA-256<br>${html(m.suiteHash)}</p></div>`).join('')}
        ${mode==='examples'?help('Peak RSS includes Python and PyTorch. Latency is per example on the test CPU.'):''}</details>`;
    }
    function caseList(positions){
      const names=['Project selection','Follow correction','Direct answer without tools','Use evidence'];
      return positions.slice(0,100).map(n=>mode==='host'?names[n-1]||'#'+n:'#'+n).join(', ')+(positions.length>100?' …':'');
    }
    function result(r){
      const isHost=mode==='host',m=r.reports[run]||latest(r);
      if(!m)return help(isHost?'Evaluate this route to record its first score.':'Import a benchmark report for this checkpoint to compare results.');
      let out='';
      if(!isHost&&r.reports.length>1)out+=list('Run','Evaluation',r.reports.map((a,i)=>[i,desc(a)]).reverse(),r.reports.indexOf(m));
      // Compare with the most recent matching run of each other checkpoint.
      const matches=[];
      for(const v of rows()){
        if(v.id===r.id||(isHost&&v.id!==host.selectedId))continue;
        const prior=last(v.reports.filter(x=>x.suiteHash===m.suiteHash&&x.passed.length===m.passed.length));
        if(prior)matches.push({key:v.id,label:title(v),m:prior});
      }
      const prev=last(r.reports.slice(0,r.reports.indexOf(m)).filter(x=>x.suiteHash===m.suiteHash&&x.passed.length===m.passed.length));
      if(prev&&(!isHost||r.id===host.selectedId))matches.push({key:'previous',label:'Previous run',m:prev});
      const ref=matches.find(o=>o.key===(vs||r.parentId))||matches[0];
      if(ref&&!isHost)out+=list('Base','Compare with',matches.map(o=>[o.key,o.label]),ref.key);
      const c=ref&&core.compare(ref.m,m);
      const label=!c?'Score':c.improved?'Improved':c.regressions?'Hold · '+c.regressions+' regression'+(c.regressions===1?'':'s'):'Hold · no gains';
      const reason=!c?(isHost&&host.selectedId&&host.selectedId!==r.id?'The selected baseline uses different evaluation settings.':'No matching comparison run.'):
        c.improved?'Gained at least one case and kept every previous pass.':c.regressions?'A replacement must keep every previous pass.':'The score did not improve.';
      out+=`<div class="mr-result">
        <div class="mr-row"><strong class="${c&&!c.improved?'mr-warn':''}">${html(label)}</strong><small>${html(m.suite)}</small></div>
        ${ref?bar(ref.label,ref.m,true):''}${bar(title(r),m,false)}
        ${c?`<div class="mr-row mr-delta"><b>${c.gains} gained</b><b class="${c.regressions?'mr-warn':''}">${c.regressions} lost</b><span>${c.cases-c.gains-c.regressions} unchanged</span></div>`:''}
        ${help(reason)}
        ${c&&(c.losses.length||c.fixes.length)?`<details><summary>Changed cases${c.losses.length>0&&c.losses.length<=2?' · lost '+html(caseList(c.losses)):''}</summary>
          ${c.losses.length?`<p class="mr-warn">Lost · ${html(caseList(c.losses))}</p>`:''}
          ${c.fixes.length?`<p>Gained · ${html(caseList(c.fixes))}</p>`:''}</details>`:''}
        </div><p class="mr-note">${metrics(m)}</p>`;
      return out;
    }
    function chooser(){
      const r=selected();
      if(!r)return '';
      return list('Select',mode==='host'?'Host model':'Checkpoint',rows().map(v=>[v.id,title(v)]),r.id,busy)+result(r)+lineage(r);
    }
    function device(){
      if(denied)return btn('reload','Retry storage');
      if(draft){
        const below=new Set([draft.id]);
        for(let prev=0;prev<below.size;) {
          prev=below.size;
          for(const r of saved)if(below.has(r.parentId))below.add(r.id);
        }
        const field=(key,name,value,n=100)=>`<label>${name}<input type="text" maxlength="${n}" id="mr${key}" value="${html(value)}"></label>`;
        return field('Name','Name',draft.name,300)+field('Family','Model family',draft.family)+field('Role','Specialization',draft.role)+
          list('Parent','Derived from',[['','No parent'],...saved.filter(v=>!below.has(v.id)).map(v=>[v.id,title(v)])],draft.parentId||'')+
          `<label>Minimum RAM in MiB (optional)<input id="mrRAM" type="number" min="0" step="1" value="${html(draft.minimumMiB??'')}"></label>
          <p class="mr-id">${html(draft.id)}</p>${help('Saves metadata in this browser profile, visible to anyone using it. Weights and embeddings stay out of the registry.')}
          <div class="mr-actions">${btn('save','Save on device',true)}${btn('cancel','Cancel')}</div>`;
      }
      if(!saved.length)return help('Choose Inspect files or Compare examples in Checkpoint comparison. Then use Save to registry to add a model here.')+btn('theta','Open checkpoint comparison',true);
      return help('Stored in this browser profile. Device records and imported scores are unverified and cannot approve a host model.')+chooser()+
        `<div class="mr-actions">${btn('attach','Import benchmark',true)}${btn('edit','Edit details')}${btn('export','Export saved') }${btn('remove','Remove')}</div>
        <input hidden type="file" accept=".json,application/json" id="mrFile">
        <details><summary>Benchmark file format</summary>${help('Use jarvis.registry.report.v1 JSON with this checkpointId and a report object. Use one bit per ordered case, 1 for pass and 0 for fail. The suite hash must identify the cases, order and scoring rules.')}
        <p class="mr-id">${html(JSON.stringify({format:'jarvis.registry.report.v1',checkpointId:selected().id,report:{suiteHash:'<64 lowercase hex characters>',suite:'My tests',passed:'1011',p95Ms:12,peakMiB:null,hardware:'CPU',at:'2026-12-10T00:00:00Z'}}))}</p></details>`;
    }
    function hostView(){
      if(!connected())return help('Open Training Lab on your connected JARVIS API host to benchmark local llama.cpp models. The private site can compare examples and saved reports offline.');
      let view=help('Owner review for local llama.cpp routes. Recommendations are advisory unless adaptive routing is enabled on the host.')+
        btn('refresh',busy?'Working…':host?'Refresh':'Read host registry',true,busy);
      if(!host)return view;
      const find=key=>rows().find(v=>v.id===key);
      const target=selected(),active=find(host.selectedId);
      if(!target)return view+help('No local llama.cpp routes are configured on this host.');
      const m=latest(target),base=latest(active);
      const allowed=!target.unavailable&&m&&wins(m)>0&&(!active||(target!==active&&base&&base.suiteHash===m.suiteHash&&core.compare(base,m).improved));
      return view+help(active?'Recommended · '+title(active):'No recommendation yet. A first baseline requires at least one passing case.')+
        chooser()+(target.unavailable?help('Last contact failed. Run a new evaluation before approval.'):'')+
        `<div class="mr-actions">${btn('evaluate','Evaluate',true,busy)}${btn('select','Replay & recommend',false,busy||!allowed)}
        ${host.canRollback?btn('rollback','Roll back',false,busy):''}</div>
        <details><summary>Review history · ${host.history.length}</summary>
        ${[...host.history].reverse().map(h=>help(stamp(h)+' · '+h.action+' · '+(find(h.id)?title(find(h.id)):h.id.slice(0,12)))).join('')}</details>`;
    }
    function content(){
      const tabs=[['examples','Examples'],['saved','Saved'],['host','API host']];
      return `<div class="mr-row"><h3>Model registry</h3><small>${mode==='examples'?'6 CHECKPOINTS':mode==='host'?'OWNER':'ON DEVICE'}</small></div>
        <div class="mr-tabs" role="group" aria-label="Registry source">${tabs.map(([k,v])=>`<button type="button" data-mr="${k}" aria-pressed="${mode===k}" ${busy?'disabled':''}>${v}</button>`).join('')}</div>
        <div id="mrStatus" role="status">${html(notice)}</div>
        ${mode==='examples'?help('Frozen results from small classifiers on 160 synthetic test cases per suite.')+chooser():mode==='saved'?device():hostView()}`;
    }
    function redraw(){const node=el('modelRegistry');if(node)node.innerHTML=content();}
    function status(text){notice=text;const node=el('mrStatus');if(node)node.textContent=text;}
    async function request(action){
      if(!connected()||busy||mode!=='host')return;
      const token=state.token,ticket=epoch,r=selected();
      const pending=action!=='refresh';
      const current=()=>connected()&&token===state.token&&epoch===ticket;
      if(pending&&(!r||!host))return;
      if(pending&&!root.confirm(action==='rollback'?'Restore the previous verified recommendation?':
        (action==='evaluate'?'Evaluate ':'Replay and recommend if eligible: ')+title(r)+'? A failed replay can retire a previous recommendation.'))return;
      const key=r?.id;
      const body=pending?{revision:host.revision,confirmed:true,...(action==='rollback'?{}:{id:key})}:undefined;
      busy=true;notice=pending?'Waiting for the host…':'Reading registry…';redraw();
      try{
        const data=await api('/api/model-registry'+(pending?'/'+action:''),pending?'POST':'GET',body);
        if(!current())return;
        if(!Number.isSafeInteger(data.revision)||!Array.isArray(data.records)||!Array.isArray(data.history))throw Error('This host needs the model registry update.');
        host=data;pick(action==='rollback'?host.selectedId:key||host.selectedId);notice=data.message||'';
      }catch(e){if(current()){host=null;notice=e.message;}}
      finally{if(ticket===epoch){busy=false;if(!current()){host=null;notice='';}redraw();}}
    }
    async function advice(){
      const node=el('mrAdvice'),token=state.token,ticket=epoch;
      if(!node||!connected())return;
      const current=()=>connected()&&state.token===token&&epoch===ticket&&el('mrAdvice')===node;
      node.textContent='Reading…';
      try{
        const data=await api('/api/model-registry/recommendation');
        if(current())node.textContent=data.selectedId?data.name+' · '+data.route+' · '+score(data)+' · '+stamp(data)+(data.advisory===false?' · Adaptive routing enabled.':' · Advisory only.'):'No host recommendation saved.';
      }catch(e){if(current())node.textContent=e.message;}
    }
    async function attachFile(file){
      const r=selected(),ticket=epoch;
      if(mode!=='saved'||!r||!file)return;
      if(file.size>65536)throw Error('Choose a benchmark report under 64 KiB.');
      const raw=await file.text();
      if(ticket!==epoch||mode!=='saved'||selected()!==r||draft)return;
      let data;
      try{data=JSON.parse(raw);}catch{throw Error('Unreadable benchmark JSON.');}
      const next=core.attach(saved,r.id,data);
      if(!root.confirm('Save this unverified benchmark for '+title(r)+' in this browser profile?'))return;
      saved=store.write(next);pick(r.id);
      run=selected().reports.findIndex(m=>m.at===new Date(data.report.at).toISOString()&&m.suiteHash===data.report.suiteHash);
      notice='Benchmark recorded on this device.';redraw();
    }
    function act(key){
      if(key==='advice')return void advice();
      if(busy||state.page!=='training')return;
      if(['examples','saved','host'].includes(key))show(key);
      else if(key==='theta')return jump('thetaLab');
      else if(['refresh','select','evaluate','rollback'].includes(key))return void request(key);
      else if(mode==='saved'){
        const r=selected();
        if(key==='reload'){notice='';read();}
        if(key==='attach')return el('mrFile').click();
        if(key==='edit'){notice='';draft=r;}
        if(key==='cancel'){notice='';draft=null;}
        if(key==='save'&&draft){
          const value=k=>el('mr'+k).value.trim();
          if(el('mrRAM').validity?.valid===false)throw Error('Use a whole number of MiB.');
          const item={...draft,name:value('Name'),role:value('Role'),family:value('Family'),parentId:value('Parent')||null,minimumMiB:value('RAM')?Number(value('RAM')):null};
          saved=store.write([...saved.filter(v=>v.id!==item.id),item]);
          pick(item.id);draft=null;notice='Saved in this browser profile.';
        }
        if(key==='remove'&&r){
          if(saved.some(v=>v.parentId===r.id))throw Error('Change the parent on linked checkpoints before removing this one.');
          if(!root.confirm('Remove the device metadata and all saved reports for '+title(r)+'?'))return;
          saved=store.write(saved.filter(v=>v.id!==r.id));pick('');notice='Removed from this browser profile.';
        }
        if(key==='export'){
          const a=document.createElement('a');
          const url=URL.createObjectURL(new Blob([JSON.stringify({format:'jarvis.registry.device.v1',records:saved},null,2)],{type:'application/json'}));
          a.href=url;a.download='jarvis-registry.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);return;
        }
      }
      redraw();
    }
    document.addEventListener('click',e=>{
      const b=e.target.closest('[data-mr]');
      if(b&&!b.disabled)try{act(b.dataset.mr);}catch(err){status(err.message);}
    });
    // Preserve edits when other Training Lab actions redraw the page.
    document.addEventListener('input',e=>{
      if(!draft||state.page!=='training')return;
      const key={mrName:'name',mrFamily:'family',mrRole:'role',mrParent:'parentId',mrRAM:'minimumMiB'}[e.target.id];
      if(typeof key==='string')draft={...draft,[key]:e.target.value};
    });
    document.addEventListener('change',e=>{
      const t=e.target;
      if(state.page!=='training'||busy||!['mrSelect','mrRun','mrBase','mrFile'].includes(t.id))return;
      if(t.id==='mrFile'){
        const file=t.files[0];t.value='';const ticket=epoch;
        void attachFile(file).catch(err=>{if(ticket===epoch&&mode==='saved')status(err.message);});return;
      }
      if(t.id==='mrSelect')pick(t.value);
      if(t.id==='mrRun'){run=Number(t.value);vs='';}
      if(t.id==='mrBase')vs=t.value;
      notice='';redraw();el(t.id)?.focus?.({preventScroll:true});
    });
    return {render:()=>`<section id="modelRegistry" aria-label="Model registry" class="training-card">${content()}</section>`,offer,reset};
  };
})(globalThis);
