import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {activeProfile, initializeMemory, PROJECT_PROFILES, recallNotes, transaction} from './memory-recall.mjs';

const hashOf = text => createHash('sha256').update(text).digest('hex');
function string(value,max,label) {
  if(typeof value!=='string' || !value.trim() || value.length>max || value.includes('\0')) throw Error('Invalid '+label);
  return value.trim();
}
function ids(list,max,label) {
  if(!Array.isArray(list) || list.length>max || new Set(list).size!==list.length) throw Error('Invalid '+label);
  return list.map(v=>string(v,64,label));
}
const latestRevision = (db,project) => db.prepare('SELECT * FROM project_profiles WHERE project=? ORDER BY revision DESC LIMIT 1').get(project);

export function freezeCases(db,project,input) {
  project=string(project,60,'project');
  const title=string(input?.title,80,'suite title');
  const sources=ids(input.sources,160,'selected sources');
  const summaryIds=ids(input.summaries??[],40,'selected summaries');
  if(!sources.length || !Array.isArray(input.cases) || input.cases.length<2 || input.cases.length>60) throw Error('Select evidence and two to sixty cases');
  return transaction(db,()=>{
    const readNote=db.prepare('SELECT seq,node_id,project,text,created_at,supersedes FROM notes WHERE node_id=? AND project=? AND length(text)>0');
    const notes=sources.map(id=>{
      const row=readNote.get(id,project);
      if(!row) throw Error('Selected source unavailable in this project');
      // Require visible successors so a frozen current case cannot resurrect an old decision.
      const next=db.prepare('SELECT node_id,length(text) AS size FROM notes WHERE supersedes=?').get(id);
      if(next && (!next.size || !sources.includes(next.node_id))) throw Error('Select the current correction or remove the retired source');
      return row;
    }).sort((a,b)=>a.seq-b.seq);
    const summaries=summaryIds.map(id=>{
      const item=db.prepare('SELECT s.id,s.after_seq,f.text FROM note_summaries s JOIN summary_terms f ON f.id=s.id WHERE s.project=? AND s.id=?').get(project,id);
      if(!item) throw Error('Selected summary unavailable in this project');
      const references=db.prepare('SELECT source FROM summary_sources WHERE id=? ORDER BY source').all(id).map(r=>r.source);
      if(!references.length || !references.every(source=>sources.includes(source))) throw Error('Select every original cited by the selected summary');
      return {...item,sources:references};
    }).sort((a,b)=>a.id.localeCompare(b.id));
    const topics=new Map(), caseIds=new Set();
    const cases=input.cases.map(c=>{
      const id=string(c.id,64,'case ID'), query=string(c.query,500,'query'), split=c.split;
      if(caseIds.has(id) || !['development','holdout'].includes(split)) throw Error('Use distinct case IDs and a valid split');
      caseIds.add(id);
      const topic=query.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
      if(!topic || (topics.has(topic) && topics.get(topic)!==split)) throw Error('A query cannot occur on both sides of the split');
      topics.set(topic,split);
      const required=ids(c.required,12,'required evidence'), exclude=ids(c.exclude??[],32,'forbidden evidence');
      if([...required,...exclude].some(id=>!sources.includes(id)) || required.some(id=>exclude.includes(id))) throw Error('Expectations must name selected, nonconflicting source IDs');
      const cutoff=c.asOfNote===undefined ? null : notes.find(n=>n.node_id===c.asOfNote);
      if(c.asOfNote!==undefined && !cutoff) throw Error('Select the evidence marking the historical cutoff');
      const visible=notes.filter(n=>!cutoff || n.seq<=cutoff.seq);
      if(required.some(id=>!visible.some(n=>n.node_id===id) || visible.some(n=>n.supersedes===id))) throw Error('Expected evidence was superseded or did not yet exist');
      const maxBytes=c.maxBytes??4096;
      if(!Number.isSafeInteger(maxBytes) || maxBytes<2 || maxBytes>65536) throw Error('Case context budget must be 2 to 65536 bytes');
      return {id,query,split,required,exclude,maxBytes,asOfNote:cutoff?.node_id??null};
    });
    for(const split of ['development','holdout']) if(!cases.some(c=>c.split===split && c.required.length)) throw Error('Each split needs a case with required evidence');
    const body=JSON.stringify({version:1,project,title,notes,summaries,cases});
    const hash=hashOf(body);
    db.prepare('INSERT OR IGNORE INTO memory_casebooks VALUES(?,?,?,?)').run(hash,project,title,body);
    const save=db.prepare('INSERT OR IGNORE INTO casebook_sources VALUES(?,?)'); sources.forEach(id=>save.run(hash,id));
    return {hash,project,title,selected:notes.length,summaries:summaries.length,cases:cases.length};
  });
}

function snapshot(suite,asOf) {
  const db=new DatabaseSync(':memory:');
  try {
    initializeMemory(db);
    const cutoff=asOf ? suite.notes.find(n=>n.node_id===asOf).seq : Infinity;
    const put=db.prepare('INSERT INTO notes(seq,node_id,project,text,created_at,supersedes) VALUES(?,?,?,?,?,?)');
    for(const n of suite.notes) if(n.seq<=cutoff) put.run(n.seq,n.node_id,n.project,n.text,n.created_at,suite.notes.some(other=>other.node_id===n.supersedes)?n.supersedes:null);
    const cite=db.prepare('INSERT INTO summary_sources VALUES(?,?)');
    for(const s of suite.summaries) {
      // A summary created immediately after the cutoff note was not yet known at that instant.
      if(s.after_seq>=cutoff) continue;
      db.prepare('INSERT INTO note_summaries VALUES(?,?,?)').run(s.id,suite.project,s.after_seq);
      db.prepare('INSERT INTO summary_terms(id,text) VALUES(?,?)').run(s.id,s.text);
      s.sources.forEach(id=>cite.run(s.id,id));
    }
    return db;
  } catch(error) {db.close();throw error;}
}
function measure(rows,c) {
  const ids=rows.map(r=>r.node_id);
  const memoryBytes=rows.length ? Buffer.byteLength(JSON.stringify(rows.map(r=>({id:r.node_id,text:r.text})))) : 0;
  const correct=c.required.length ? c.required.includes(ids[0]) && c.required.every(id=>ids.includes(id)) && !c.exclude.some(id=>ids.includes(id)) : !ids.length;
  return {id:c.id,pass:Boolean(correct && memoryBytes<=c.maxBytes),correct:Boolean(correct),bytes:memoryBytes,overBudget:memoryBytes>c.maxBytes,sourceIds:ids};
}
function scoreSplit(suite,split,profiles) {
  const output=Object.fromEntries(profiles.map(p=>[p,{passed:0,count:0,contextBytes:0,cases:[]}]));
  // Process one snapshot at a time so historical cases cannot read future FTS statistics or future summaries.
  const cases=suite.cases.filter(c=>c.split===split);
  for(const cutoff of new Set(cases.map(c=>c.asOfNote))) {
    const db=snapshot(suite,cutoff);
    try {
      for(const c of cases.filter(c=>c.asOfNote===cutoff)) for(const profile of profiles) {
        const rows=profile==='full-current-context'
          ? db.prepare('SELECT node_id,text FROM notes n WHERE NOT EXISTS(SELECT 1 FROM notes x WHERE x.supersedes=n.node_id) ORDER BY seq DESC').all()
          : recallNotes(db,{project:suite.project,query:c.query},profile);
        const row=measure(rows,c), score=output[profile];
        score.cases.push(row);score.count++;score.passed+=Number(row.pass);score.contextBytes+=row.bytes;
      }
    } finally { db.close(); }
  }
  return output;
}
function eligible(test,base) {
  return test.passed===test.count && test.contextBytes<=base.contextBytes && (test.passed>base.passed || test.contextBytes<base.contextBytes);
}

export function evaluateCases(db,project,hash) {
  const row=db.prepare('SELECT body FROM memory_casebooks WHERE project=? AND hash=?').get(project,hash);
  if(!row || hashOf(row.body)!==hash) throw Error('Frozen casebook unavailable for this project');
  const suite=JSON.parse(row.body), baseline=activeProfile(db,project).profile;
  const development=scoreSplit(suite,'development',[...Object.keys(PROJECT_PROFILES),'full-current-context']);
  const candidate=Object.keys(PROJECT_PROFILES).filter(p=>p!==baseline && eligible(development[p],development[baseline]))
    .sort((a,b)=>development[a].contextBytes-development[b].contextBytes || a.localeCompare(b))[0]??null;
  const holdout=scoreSplit(suite,'holdout',[baseline,...(candidate?[candidate]:[]),'full-current-context']);
  const tracked=new Set(suite.notes.map(n=>n.node_id));
  const stale=suite.notes.some(n=>{
    const next=db.prepare('SELECT node_id FROM notes WHERE supersedes=?').get(n.node_id);
    return next && !tracked.has(next.node_id);
  });
  return {project,hash,baseline,candidate,stale,eligible:!!candidate && !stale && eligible(holdout[candidate],holdout[baseline]),development,holdout};
}

export function promoteCases(db,project,hash) {
  return transaction(db,()=>{
    const result=evaluateCases(db,project,hash);
    if(!result.eligible) return {changed:false,result};
    const rev=latestRevision(db,project);
    db.prepare('INSERT INTO project_profiles(project,profile,previous_revision,action,at,suite_hash) VALUES(?,?,?,\'promoted\',?,?)')
      .run(project,result.candidate,rev?.revision??null,new Date().toISOString(),hash);
    return {changed:true,active:activeProfile(db,project),result};
  });
}
export function rollbackCases(db,project) {
  return transaction(db,()=>{
    const rev=latestRevision(db,project);
    if(!rev?.profile) return {changed:false,active:activeProfile(db,project)};
    const prior=rev.previous_revision ? db.prepare('SELECT * FROM project_profiles WHERE project=? AND revision=?').get(project,rev.previous_revision) : null;
    db.prepare('INSERT INTO project_profiles(project,profile,previous_revision,action,at,suite_hash) VALUES(?,?,?,\'rolled_back\',?,?)')
      .run(project,prior?.profile??null,prior?.previous_revision??null,new Date().toISOString(),prior?.suite_hash??null);
    return {changed:true,active:activeProfile(db,project)};
  });
}
