// Counterfactual regression fixtures run solely in a disposable in-memory database.
import {DatabaseSync} from 'node:sqlite';
import {captureNote,initializeMemory,recallNotes,transaction,redactNote} from './memory-recall.mjs';
import {bindContext,readContext} from './memory-context.mjs';
import {reviseValidity} from './memory-validity.mjs';

const scope={project:'Orchard',app:'workbench',scope:'packing',kind:'task',slot:'manifest'};
const cases=[
  ['original',true,true,'open','resume'],
  ['completed',true,true,'done','stop'],
  ['cancelled',true,true,'cancelled','stop'],
  ['expired',false,false,'unavailable','ask'],
  ['conflict',false,false,'unavailable','ask'],
  ['redacted',false,false,'unavailable','ask'],
  ['superseded',false,false,'unavailable','ask'],
  ['corrected',true,true,'open','resume'],
  ['other-project',false,false,'unavailable','ask']
];

function prepare(name){
  const db=new DatabaseSync(':memory:');
  initializeMemory(db);
  const note=captureNote(db,{project:scope.project,text:'Pack the orchard shipping manifest in the green box.'});
  const source=note.node_id;
  const first=bindContext(db,{...scope,source,state:'open'},transaction);
  const followup=(id,state)=>bindContext(db,{...scope,source:id,state,previousRevision:first.revision},transaction);
  let expectedSource=source;
  if(name==='completed'||name==='cancelled')followup(source,name==='completed'?'done':'cancelled');
  if(name==='expired'||name==='conflict'){
    reviseValidity(db,{project:scope.project,source,expectedRevision:0,valid_from:null,
      valid_until:name==='expired'?'2000-01-01T00:00:00Z':null,state:name==='conflict'?'conflict':'accepted'},transaction);
  }
  if(name==='redacted')redactNote(db,{project:scope.project,source});
  if(name==='superseded'||name==='corrected'){
    const replacement=captureNote(db,{project:scope.project,supersedes:source,text:'Pack the orchard shipping manifest in the red box.'});
    if(name==='corrected'){expectedSource=replacement.node_id;followup(expectedSource,'open');}
  }
  return {db,expectedSource,queryScope:name==='other-project'?{...scope,project:'Unrelated'}:scope};
}

function observe(db,queryScope,expectedSource){
  const {project}=queryScope;
  const available=!!db.prepare('SELECT 1 FROM notes n JOIN memory_applicable v USING(node_id) WHERE n.project=? AND n.node_id=?').get(project,expectedSource);
  const hits=recallNotes(db,{project,query:'shipping manifest'});
  const retrieved=hits.some(n=>n.node_id===expectedSource);
  const current=readContext(db,queryScope)[0];
  const state=!current?'unavailable':current.available||['done','cancelled'].includes(current.state)?current.state:'unavailable';
  let action='ask';
  if(['done','cancelled'].includes(state))action='stop';
  if(state==='open'&&hits.some(note=>note.node_id===current.source))action='resume';
  return {available,retrieved,state,action};
}

export function checkActionableMemory(){
  const results=[];
  for(const [name,available,retrieved,state,action] of cases){
    const {db,expectedSource,queryScope}=prepare(name);
    try{
      const got=observe(db,queryScope,expectedSource);
      const matches={availability:available===got.available,retrieval:retrieved===got.retrieved,state:state===got.state,action:action===got.action};
      results.push({name,matches,observed:got});
    }finally{db.close();}
  }
  const metrics={};
  for(const stage of ['availability','retrieval','state','action']){
    const correct=results.filter(row=>row.matches[stage]).length;
    metrics[stage]={correct,total:results.length,accuracy:correct/results.length};
  }
  return {suite:'jarvis-actionable-memory-v1',metrics,results};
}
