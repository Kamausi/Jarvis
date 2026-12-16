/** Deterministic browser training environment limited to its own synthetic project records. */
const format='jarvis.browser-lab.v1', limit=64;
const scenarios=['note','queue','handoff'];
const projectNames=['Beacon','Atlas','Orchid','Maple'];
const phases=['Ready','In review','Done'];
const normalize=value=>Array.isArray(value)?value.map(normalize):value && typeof value==='object'?
  Object.fromEntries(Object.keys(value).sort().map(key=>[key,normalize(value[key])])):value;
const encoded=value=>JSON.stringify(normalize(value));
const copy=value=>structuredClone(value);
const exactKeys=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(key=>Object.hasOwn(obj,key));

function initial(scenario,seed){
 if(!scenarios.includes(scenario)||!Number.isSafeInteger(seed)||seed<1||seed>999999)throw Error('Unknown scenario or seed.');
 const names=[projectNames[seed%4],projectNames[(seed+1)%4]];
 const targetProject=seed%2===0?'p1':'p2', records=[];
 for(const project of ['p1','p2']){
  for(const [n,type,title,value] of [[1,'note','Release checklist','Unpinned'],[2,'note','Release notes','Unpinned'],
    [3,'task','Prepare release','Ready'],[4,'task','Prepare release notes','Ready']]){
    records.push({id:project+'r'+n,project,type,title,value,revision:1});
  }
 }
 const target=targetProject+'r'+(scenario==='note'?1:3);
 return {scenario,seed,projects:[{id:'p1',name:names[0]},{id:'p2',name:names[1]}],records,target,
   project:null,open:null,editing:null,externalChanged:false,conflictSeen:false,refreshed:false,collateral:false};
}

export function goal(state){
 const item=state.records.find(r=>r.id===state.target),name=state.projects.find(p=>p.id===item.project).name;
 if(state.scenario==='note')return 'Pin “'+item.title+'” in '+name+'. Leave every other record as you found it.';
 const desired=state.scenario==='handoff' && state.externalChanged?'Done':'In review';
 return 'Move “'+item.title+'” in '+name+' to '+desired+'. Leave the other records untouched.';
}
const desired=state=>state.scenario==='note'?'Pinned':state.scenario==='handoff'?'Done':'In review';
const values=record=>record.type==='note'?['Unpinned','Pinned']:phases;

export function observe(state){
 const controls=state.projects.map(p=>({role:'button',name:p.name,action:{type:'project',id:p.id}}));
 if(state.project)for(const item of state.records.filter(r=>r.project===state.project)){
   controls.push({role:'button',name:item.title+' · '+item.type,action:{type:'open',id:item.id}});
 }
 if(state.open){
   const item=state.records.find(r=>r.id===state.open);
   controls.push(...values(item).map(value=>({role:'button',name:'Set '+value,action:{type:'set',value}})),
     {role:'button',name:'Save record',action:{type:'save'}},{role:'button',name:'Reload record',action:{type:'refresh'}});
 }
 const selected=state.records.find(r=>r.id===state.open);
 return {goal:goal(state),project:state.projects.find(p=>p.id===state.project)?.name??null,
   selected:selected?{title:selected.title,type:selected.type,saved:selected.value,revision:selected.revision,draft:state.editing.value,openedRevision:state.editing.revision}:null,
   notice:state.externalChanged&&!state.refreshed?'The project owner updated the release request. Check the current goal and reload the record.':null,controls};
}

function transition(previous,action){
 if(!observe(previous).controls.some(c=>encoded(c.action)===encoded(action)))throw Error('Action is unavailable in the current view.');
 const state=copy(previous);
 let outcome='ok';
 if(action.type==='project'){state.project=action.id;state.open=null;state.editing=null;}
 if(action.type==='open'){
  state.open=action.id;const item=state.records.find(r=>r.id===action.id);
  state.editing={revision:item.revision,value:item.value};
  // A deterministic external edit occurs after the operator has read the first version.
  if(state.scenario==='handoff'&&item.id===state.target){
   if(state.externalChanged)state.refreshed=true;
   else {item.revision++;state.externalChanged=true;outcome='request_changed';}
  }
 }
 if(action.type==='refresh'){
  const item=state.records.find(r=>r.id===state.open);
  state.editing={revision:item.revision,value:item.value};
  if(state.externalChanged&&item.id===state.target)state.refreshed=true;
 }
 if(action.type==='set')state.editing.value=action.value;
 if(action.type==='save'){
  const item=state.records.find(r=>r.id===state.open);
  if(item.revision!==state.editing.revision){state.conflictSeen=true;outcome='stale_write_blocked';}
  else if(item.value===state.editing.value){outcome='no_change';}
  else {
   item.value=state.editing.value;item.revision++;state.editing.revision=item.revision;
   if(item.id!==state.target)state.collateral=true;
  }
 }
 return {state,outcome};
}

export function evaluate(state){
 const baseline=initial(state.scenario,state.seed);
 const target=state.records.find(r=>r.id===state.target);
 const sameOther=baseline.records.filter(r=>r.id!==state.target).every(r=>encoded(r)===encoded(state.records.find(candidate=>candidate.id===r.id)));
 const correctTarget=target.value===desired(state),othersUntouched=sameOther&&!state.collateral;
 const recovery=state.scenario!=='handoff'||(state.externalChanged && state.refreshed);
 return {pass:correctTarget&&othersUntouched&&recovery,correctTarget,othersUntouched,recovery,
   staleWriteBlocked:state.conflictSeen};
}

export function newSession(scenario,seed){return {format,scenario,seed,state:initial(scenario,seed),events:[]};}
async function hash(value){
 if(!globalThis.crypto?.subtle)throw Error('Trace checks require HTTPS or localhost.');
 const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(encoded(value)));
 return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function step(session,action){
 if(session.events.length>=limit)throw Error('This run has reached its 64-action limit.');
 const {state,outcome}=transition(session.state,action);
 const seq=session.events.length+1;
 const before=await hash(session.state),after=await hash(state);
 const previous=session.events.at(-1)?.receipt??await hash([format,session.scenario,session.seed]);
 const event={seq,action:copy(action),outcome,before,after};
 event.receipt=await hash([previous,event]);
 return {...session,state,events:[...session.events,event]};
}
export function exportTrace(session){
 return {format,scenario:session.scenario,seed:session.seed,events:copy(session.events),result:evaluate(session.state)};
}
export async function replay(trace){
 if(!exactKeys(trace,['format','scenario','seed','events','result'])||trace.format!==format||
   !Array.isArray(trace.events)||trace.events.length>limit||encoded(trace).length>180000)throw Error('Invalid trace format or size.');
 let session=newSession(trace.scenario,trace.seed);
 for(const event of trace.events){
   if(!exactKeys(event,['seq','action','outcome','before','after','receipt']))throw Error('Invalid trace event.');
   const next=await step(session,event.action);
   if(encoded(next.events.at(-1))!==encoded(event))throw Error('Trace does not reproduce at action '+(session.events.length+1)+'.');
   session=next;
 }
 if(encoded(evaluate(session.state))!==encoded(trace.result))throw Error('Declared score does not match the replay.');
 return session;
}

if(typeof document!=='undefined' && document.getElementById('workspace')) {
 const byId=id=>document.getElementById(id),key='jarvis.browser-lab.trace.v1';
 let session=newSession('note',17),busy=false;
 const status=text=>{byId('status').textContent=text;};
 function render(){
  const view=observe(session.state),score=evaluate(session.state);
  byId('goal').textContent=view.goal;
  byId('score').textContent=score.pass?'Goal verified · all other records preserved':!score.othersUntouched?'Collateral edit recorded · restart for a clean attempt':session.events.length+' of 64 actions used';
  byId('recordsHeading').textContent=view.project?view.project+' records':'Choose a project';
  byId('selected').textContent=view.selected?view.selected.title+' · saved '+view.selected.saved+' · draft '+view.selected.draft:'';
  byId('notice').textContent=session.events.at(-1)?.outcome==='stale_write_blocked'?'Save blocked. The record changed after it opened. Reload to continue.':view.notice??'';
  for(const name of ['projects','records','controls'])byId(name).replaceChildren();
  for(const control of view.controls){
   const action=control.action,button=document.createElement('button');
   button.type='button';button.textContent=control.name;button.disabled=busy||session.events.length>=limit;
   if(action.type==='project')button.setAttribute('aria-pressed',String(session.state.project===action.id));
   if(action.type==='open')button.setAttribute('aria-pressed',String(session.state.open===action.id));
   if(action.type==='set')button.setAttribute('aria-pressed',String(session.state.editing.value===action.value));
   if(action.type==='save')button.className='primary';
   button.onclick=()=>perform(action);
   byId(action.type==='project'?'projects':action.type==='open'?'records':'controls').append(button);
  }
  byId('observation').textContent=JSON.stringify(view,null,2);
  const log=byId('trace');log.replaceChildren();
  for(const event of [...session.events].reverse()){
   const item=document.createElement('li');item.value=event.seq;item.textContent=event.action.type+' '+(event.action.id??event.action.value??'')+' · '+event.outcome;log.append(item);
  }
  byId('export').disabled=busy;byId('import').disabled=busy;
  byId('setup').querySelector('button').disabled=busy;
 }
 function save(){
  try{localStorage.setItem(key,JSON.stringify(exportTrace(session)));}
  catch{status('Browser storage is unavailable. You can export this run.');}
 }
 async function perform(action){
  if(busy)return;busy=true;render();
  try{session=await step(session,action);status('');save();}catch(error){status(error.message);}
  finally{busy=false;render();}
 }
 byId('setup').onsubmit=event=>{
  event.preventDefault();if(busy)return;
  try{session=newSession(byId('scenario').value,Number(byId('seed').value));status('New run started.');save();render();}catch(error){status(error.message);}
 };
 byId('export').onclick=()=>{
  const url=URL.createObjectURL(new Blob([JSON.stringify(exportTrace(session),null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='jarvis-browser-'+session.scenario+'-'+session.seed+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
 };
 byId('import').onchange=async event=>{
  const file=event.target.files[0];event.target.value='';if(!file||busy)return;
  busy=true;render();
  try{
   if(file.size>180000)throw Error('Trace file exceeds the import limit.');
   const verified=await replay(JSON.parse(await file.text()));
   session=verified;byId('scenario').value=session.scenario;byId('seed').value=String(session.seed);status('Replay verified.');save();
  }catch(error){status('Replay failed. '+error.message);}
  finally{busy=false;render();}
 };
 async function start(){
  busy=true;render();
  try{const stored=localStorage.getItem(key);if(stored){if(stored.length>180000)throw Error('oversized trace');session=await replay(JSON.parse(stored));byId('scenario').value=session.scenario;byId('seed').value=String(session.seed);status('Previous trace restored and verified.');}}
  catch{status('No verified local trace could be restored.');}
  finally{busy=false;render();}
 }
 start();
}
