// The index lives in this tab only. The backend never receives a browser-selected file.
(function(root){
  'use strict';
  root.createThetaLab=function({state,api,html,samples,registry}){
    const idx=root.JarvisWeightIndex;
    const records=new Map(),origins=new Map();
    const el=id=>document.getElementById(id);
    let selection='',notice='',run=null,host=null,timer=null,session=0;
    const examples=samples.records;
    const encoder=examples[0].encoderId;
    const display=r=>r.name.replace(/\.safetensors$/i,'');
    const selected=()=>records.get(selection);
    const canConnect=()=>!!(state.connected&&state.token);
    function status(s){notice=s;if(el('thetaStatus'))el('thetaStatus').textContent=s;}
    function reset(){
      ++session;
      run?.controller?.abort();
      clearTimeout(timer);run=null;host=null;notice='';selection='';records.clear();origins.clear();
    }
    function redraw(){
      const card=el('thetaLab');
      if(card)card.innerHTML=content();
    }
    function add(rows,origin){
      const fresh=new Set(rows.map(idx.id).filter(k=>!records.has(k)));
      if(records.size+fresh.size>128)throw Error('Export or clear this collection before adding more than 128 reports.');
      for(const r of rows){
        const k=idx.id(r);
        // Imported files may claim an identity. They cannot replace a locally computed measurement.
        if(records.has(k)&&origin==='Import')continue;
        records.set(k,r);origins.set(k,origin);
      }
      selection=idx.id(rows[0]);
      return fresh.size;
    }
    function action(name,label,style='',enabled=true){
      return '<button type="button" class="wt-btn '+style+'" data-wt="'+name+'" '+(enabled?'':'disabled')+'>'+html(label)+'</button>';
    }
    function hostControls(){
      if(!canConnect())return '<p class="wt-help">To encode your own models, open Training Lab on your connected JARVIS host or import a Theta JSON report below.</p>';
      return '<div class="wt-line">'+action('refresh',host?'Refresh host':'Check Theta host','',!run)+
        (host?.configured?'<span class="wt-badge">'+html(host.device.toUpperCase())+' · '+host.files.length+' files</span>':'')+'</div>'+
        (host?.configured===false?'<p class="wt-help">The optional encoder is unavailable. Set the Theta paths on the API host.</p>':'')+
        (host?.files?.length?'<label>Approved host checkpoint<select id="thetaInput" '+(run?'disabled':'')+'>'+
          host.files.map(f=>'<option value="'+html(f.key)+'">'+html(f.name)+' · '+(f.bytes/1048576).toFixed(2)+' MiB</option>').join('')+
          '</select></label>'+action('embed','Encode on host','wt-main',!run):'');
    }
    function sampleTest(){
      if(!examples.every(item=>origins.get(idx.id(item))==='Sample'))return '';
      const m=samples.experiment;
      const row=(label,n)=>'<div class="wt-line"><span>'+html(label)+'</span><b>'+n+' / '+m.total+'</b></div>';
      return '<details><summary>Reconstruction test</summary><p class="wt-help">Correct classifications on the same held-out synthetic examples for the epoch 12 network.</p>'+
        row('Original',m.original)+row('Direct decode',m.direct)+row('After refinement',m.refined)+
        '<p class="wt-help">The best weight match occurred at step '+m.best+' of 10. The original scored highest and was retained.</p></details>';
    }
    function resultView(){
      const r=selected();
      if(!r)return '';
      const learned=!!r.encoderId;
      const matches=idx.nearest([...records.values()],r);
      const effective=origins.get(idx.id(r));
      const mode=learned?(r.encoderId===encoder?'Theta-200M':'Theta · '+r.encoderId.slice(0,8)):'Weight distribution';
      const detail=learned?r.vector.length+' dimensions · '+r.tokens.toLocaleString()+' weight tokens · '+r.windows+' '+(r.windows===1?'window':'windows'):
        r.parameters.toLocaleString()+' values · '+r.tensors.toLocaleString()+' tensors · '+Object.keys(r.dtypes).join(', ');
      const other=records.size-1-matches.length;
      return '<div class="wt-result"><div class="wt-line"><span class="wt-badge">'+html(mode)+'</span><span class="wt-meta">'+html(effective)+'</span></div>'+
        '<label>Compare from<select id="thetaReference">'+[...records].map(([key,row])=>
          '<option value="'+html(key)+'" '+(key===selection?'selected':'')+'>'+html(display(row))+' · '+(row.encoderId?'Theta':'Stats')+' · '+(row.sha256||row.checkpointId).slice(0,6)+'</option>').join('')+'</select></label>'+
        '<p class="wt-meta">'+html(detail)+'</p>'+
        (matches.length?'<div class="wt-line wt-heading"><strong>Closest checkpoints</strong><span>Cosine</span></div>'+
          matches.map(({record:m,score})=>'<button type="button" class="wt-match" data-reference="'+html(idx.id(m))+'"><span>'+html(display(m))+'</span><b>'+score.toFixed(4)+'</b>'+
             '<i><span style="width:'+Math.min(100,Math.max(0,score*100)).toFixed(3)+'%"></span></i>'+
             '<small>'+html(origins.get(idx.id(m)))+(learned?'':m.structureHash===r.structureHash?' · Same tensor layout':' · Different tensor layout')+'</small></button>').join(''):
          '<p class="wt-help">'+(!learned&&!r.summaryVector?'No floating weights to compare.':'Add another '+(learned?'embedding from this encoder.':'checkpoint to compare its weights.'))+'</p>')+
        (other?'<p class="wt-meta">'+other+' incompatible '+(other===1?'report is':'reports are')+' excluded.</p>':'')+
        '<p class="wt-help">'+(learned?'A higher score means closer embeddings. It does not measure accuracy.':'This compares signed weight distributions. Only an exact SHA-256 match identifies identical files.')+'</p>'+
        sampleTest()+(registry?action('register','Save to registry','',!run):'')+'<details><summary>Fingerprint &amp; details</summary><p class="wt-hash">SHA-256<br>'+html(r.checkpointId||r.sha256)+'</p><p class="wt-hash">'+
        (learned?'Encoder<br>'+html(r.encoderId)+'<br>Runtime · '+r.seconds.toFixed(2)+' s':'Layout<br>'+html(r.structureHash)+'<br>'+r.bytes.toLocaleString()+' bytes · '+r.floatParameters.toLocaleString()+' floating values')+
        '</p></details></div>';
    }
    function content(){
      return '<div class="wt-line"><h3>Checkpoint comparison</h3><span class="wt-badge">LOCAL</span></div>'+
        '<p class="wt-help">Search by model weights. Try three real Theta-200M embeddings from small classifiers trained on synthetic data.</p>'+
        '<div class="wt-line">'+action('examples','Compare examples','wt-main',!run)+action('inspect','Inspect files','',!run)+'</div>'+
        '<input hidden id="thetaFiles" type="file" multiple><input hidden id="thetaReports" type="file" accept=".json,application/json" multiple>'+
        '<p class="wt-meta">SafeTensors inspection stays on this device. It computes hashes and statistics only.</p>'+
        '<div id="thetaStatus" role="status">'+html(notice)+'</div>'+
        (run?'<div class="wt-line"><progress id="thetaProgress" max="1" '+(run.kind==='local'?'value="'+(run.progress||0)+'"':'')+'></progress>'+action('stop','Cancel','',!!(run.controller||run.id))+'</div>':'')+
        resultView()+
        '<div class="wt-line wt-tools">'+action('import','Import JSON','',!run)+(records.size?action('export','Export '+records.size)+action('clear','Clear','',!run):'')+'</div>'+
        '<p class="wt-meta">Reports stay in this tab until you clear or close it. Exports contain filenames, hashes and vectors.</p>'+
        '<details class="wt-host" '+(host||run?.kind==='host'?'open':'')+'><summary>Encode with Theta</summary>'+hostControls()+'</details>';
    }
    async function readFiles(files,inspect){
      if(!files.length||run)return;
      if(files.length>128)throw Error('Choose at most 128 files.');
      const active={kind:'local',controller:new AbortController(),progress:0};
      run=active;redraw();
      let added=0,duplicates=0;
      try{
        for(let i=0;i<files.length;i++){
          if(run!==active)return;
          const file=files[i];
          status((inspect?'Inspecting ':'Reading ')+file.name+' ('+(i+1)+' of '+files.length+')');
          let rows;
          if(inspect){
            const raw=await root.CheckpointInspector.inspect(file,{signal:active.controller.signal,onProgress:f=>{
              active.progress=(i+f)/files.length;
              if(el('thetaProgress'))el('thetaProgress').value=active.progress;
            }});
            rows=[idx.record({...raw,format:'jarvis.stats.v1'})];
          }else{
            if(file.size>1024*1024)throw Error('Import a JSON report under 1 MiB.');
            let report;
            try{report=JSON.parse(await file.text());}catch{throw Error('Unreadable report. Choose an exported JSON file.');}
            rows=idx.parse(report);
          }
          if(run!==active||active.controller.signal.aborted)return;
          const count=add(rows,inspect?'This device':'Import');
          added+=count;duplicates+=rows.length-count;
        }
        status(added+' added'+(duplicates?' · '+duplicates+' duplicate '+(duplicates===1?'record':'records'):'')+'.');
      }catch(e){if(run===active)status(e.name==='AbortError'?'Inspection cancelled.':e.message);}
      finally{if(run===active){run=null;redraw();}}
    }
    function jobUpdate(job,epoch){
      if(epoch!==session)return;
      if(job.status==='running'){
        run={kind:'host',id:job.id};status('Encoding '+job.name+' on the host…');
        clearTimeout(timer);
        timer=setTimeout(async()=>{
          if(epoch!==session||run?.id!==job.id)return;
          try{jobUpdate(await api('/api/theta/job?id='+encodeURIComponent(job.id)),epoch);}
          catch{if(epoch===session){run=null;status('Connection lost. Refresh the host to check the job.');redraw();}}
        },1600);
        return;
      }
      run=null;
      if(job.status==='completed'){
        add(idx.parse(job.result),'Host');
        status('Encoded '+job.result.name+'.');
      }else status(job.message||'The host stopped the job.');
      redraw();
    }
    async function handle(actionName){
      const epoch=session;
      if(run&&actionName!=='stop')return;
      try{
        if(actionName==='register'&&registry&&selected())return registry.offer(selected(),origins.get(selection));
        if(actionName==='examples'){
          add(examples.map(idx.record),'Sample');
          status('Epochs 1 and 12 share a network. The linear classifier is independent.');
        }else if(actionName==='inspect')return el('thetaFiles').click();
        else if(actionName==='import')return el('thetaReports').click();
        else if(actionName==='export'){
          const url=URL.createObjectURL(new Blob([JSON.stringify({format:'jarvis.weight-index.v1',records:[...records.values()]})],{type:'application/json'}));
          const a=document.createElement('a');a.href=url;a.download='jarvis-checkpoints.json';document.body.append(a);a.click();a.remove();
          setTimeout(()=>URL.revokeObjectURL(url),30000);return;
        }else if(actionName==='clear'){
          if(!confirm('Clear the comparison reports in this tab? Your checkpoint files stay unchanged.'))return;
          reset();
        }else if(actionName==='stop'){
          if(run?.controller){run.controller.abort();status('Inspection cancelled.');run=null;}
          else if(run?.id){
            const id=run.id;
            await api('/api/theta/cancel','POST',{id});
            if(epoch!==session||run?.id!==id)return;
            status('Cancelling…');
          }
        }else if(actionName==='refresh'&&canConnect()){
          const info=await api('/api/theta');
          if(epoch!==session||run)return;
          host=info;
          if(info.job)jobUpdate(info.job,epoch);
          else status(info.configured?(info.files.length?'Select an approved checkpoint.':'No eligible SafeTensors files on the host.'):'No local Theta encoder configured.');
        }else if(actionName==='embed'&&canConnect()){
          const key=el('thetaInput').value;
          if(!host?.files.some(f=>f.key===key))return;
          run={kind:'host'};status('Preparing a read-only copy…');redraw();
          jobUpdate(await api('/api/theta/embed','POST',{key,confirmed:true}),epoch);
        }
      }catch(e){if(epoch!==session)return;if(actionName==='embed')run=null;status(e.message);}
      redraw();
    }
    document.addEventListener('click',event=>{
      const b=event.target.closest('#thetaLab [data-wt], #thetaLab [data-reference]');
      if(!b||state.page!=='training')return;
      if(b.dataset.reference&&records.has(b.dataset.reference)){selection=b.dataset.reference;redraw();}
      else if(b.dataset.wt)void handle(b.dataset.wt);
    });
    document.addEventListener('change',event=>{
      const input=event.target;
      if(state.page!=='training')return;
      if(input.id==='thetaReference'){selection=input.value;redraw();}
      if(['thetaFiles','thetaReports'].includes(input.id)){
        const files=Array.from(input.files);input.value='';
        void readFiles(files,input.id==='thetaFiles').catch(e=>status(e.message));
      }
    });
    return {render:()=>'<section class="training-card" id="thetaLab" aria-label="Checkpoint comparison">'+content()+'</section>',reset};
  };
})(globalThis);
