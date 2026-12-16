// Candidate text is held outside the searchable notes table until an owner reviews the write.
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const fail=(status,message)=>Object.assign(Error(message),{status,code:'memory_write'});
const digest=text=>createHash('sha256').update(text).digest('hex');
const terminal=['approved','rejected'];
const imported=['external_report','system_inference'];
const speakers=['user_statement','assistant_proposal'];
const idPattern=/^[a-zA-Z0-9_-]{12,96}$/;
function exactKeys(value,allowed) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw fail(400,'Unexpected memory write fields.');
}
function bounded(text,max,label) {
  if(typeof text!=='string'||!text.trim()||text.length>max||text.includes('\0'))throw fail(400,'Invalid '+label+'.');
  return text.trim();
}
export function intakeConfig(env,overrides,authMode) {
  const supplied=overrides.memoryIntake;
  const token=supplied?.token??env.JARVIS_MEMORY_INTAKE_TOKEN;
  if(!token)return null;
  if(typeof token!=='string'||token.length<32||token.length>256||/\s/.test(token)||token===(overrides.devToken??env.JARVIS_DEV_TOKEN))throw Error('Use an independent 32–256 character memory intake token.');
  return {token,uid:bounded(supplied?.uid??env.JARVIS_MEMORY_INTAKE_UID??(authMode==='development'?'local-dev':''),128,'intake owner'),
    project:bounded(supplied?.project??env.JARVIS_MEMORY_INTAKE_PROJECT,60,'intake project')};
}
export function requireIntake(config,header) {
  const intake=config.memoryIntake;
  if(!intake)throw fail(404,'Memory intake is disabled.');
  const actual=typeof header==='string'&&header.startsWith('Bearer ')?header.slice(7):'';
  if(!actual||!timingSafeEqual(Buffer.from(digest(actual)),Buffer.from(digest(intake.token))))throw fail(401,'Invalid intake credential.');
  return intake;
}

export function initFirewall(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS memory_origins(
    node_id TEXT PRIMARY KEY REFERENCES notes(node_id),operation TEXT NOT NULL,source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,verification_status TEXT NOT NULL,topic TEXT,proposal_id TEXT);
    CREATE INDEX IF NOT EXISTS memory_origin_topic ON memory_origins(topic);
    CREATE TABLE IF NOT EXISTS memory_proposals(
      id TEXT PRIMARY KEY, project_scope TEXT NOT NULL, topic TEXT NOT NULL, operation TEXT NOT NULL,
      statement TEXT NOT NULL,source_type TEXT NOT NULL,source_id TEXT NOT NULL,source_hash TEXT,
      external_evidence TEXT,supersedes TEXT,status TEXT NOT NULL,verification_status TEXT NOT NULL,
      reason TEXT NOT NULL,created_at TEXT NOT NULL,node_id TEXT REFERENCES notes(node_id));
    CREATE INDEX IF NOT EXISTS proposal_review ON memory_proposals(project_scope,status);
    CREATE TRIGGER IF NOT EXISTS scrub_reviewed_copy AFTER UPDATE OF text ON notes WHEN length(new.text)=0
      BEGIN UPDATE memory_proposals SET statement='',external_evidence=NULL,source_hash=NULL,
        verification_status='redacted',reason='Approved memory was redacted.' WHERE node_id=new.node_id; END;`);
}
export function noteOrigin(db,node) {
  return db.prepare('SELECT operation,source_type,source_id,verification_status,topic,proposal_id FROM memory_origins WHERE node_id=?').get(node.node_id)
    ?? {operation:node.supersedes?'update':'write',source_type:'legacy_note',source_id:node.node_id,verification_status:'legacy_unclassified'};
}
export function addOrigin(db,node,origin) {
  db.prepare('INSERT INTO memory_origins VALUES(?,?,?,?,?,?,?)')
    .run(node.node_id,node.supersedes?'update':'write',origin.source_type,origin.source_id,origin.verification_status,origin.topic??null,origin.proposal_id??null);
}
function fromSnapshot(file,sql,args) {
  if(!existsSync(file))return null;
  const db=new DatabaseSync(file,{readOnly:true});
  try {return db.prepare(sql).get(...args);} finally {db.close();}
}
function sourceText(config,uid,body) {
  if(imported.includes(body.source_type))return bounded(body.external_evidence,4000,'external evidence');
  if(body.external_evidence!==undefined&&body.external_evidence!==null)throw fail(400,'Recorded sources supply their own evidence.');
  if(speakers.includes(body.source_type)) {
    const ids=body.source_id.split('/');
    if(ids.length!==2||!ids.every(id=>idPattern.test(id)))throw fail(400,'Use a hosted session ID and turn ID separated by a slash.');
    const turn=fromSnapshot(join(config.dataDir,'conversation-host.sqlite'),'SELECT prompt,reply,state FROM host_turn WHERE uid=? AND session=? AND id=?',[uid,...ids]);
    if(!turn||(body.source_type==='assistant_proposal'&&turn.state!=='completed'))throw fail(404,'Recorded turn unavailable.');
    return body.source_type==='user_statement'?turn.prompt:turn.reply;
  }
  if(body.source_type==='tool_result'){
    const row=fromSnapshot(join(config.dataDir,'decision-receipts.sqlite'),"SELECT result FROM decision WHERE uid=? AND id=? AND route='task-counts' AND result IS NOT NULL",[uid,body.source_id]);
    if(!row)throw fail(404,'Completed task-count receipt unavailable.');
    return row.result;
  }
  throw fail(400,'Unknown source type.');
}
export function currentTopic(db,p) {
  const head=db.prepare(`SELECT n.node_id FROM notes n JOIN memory_origins o USING(node_id)
    WHERE n.project=? AND o.topic=? AND length(n.text)>0
    AND NOT EXISTS(SELECT 1 FROM notes child WHERE child.supersedes=n.node_id) ORDER BY seq DESC LIMIT 1`).get(p.project_scope,p.topic);
  return head?.node_id??null;
}
function topicConflict(db,p) {
  const head=currentTopic(db,p);
  if(p.operation==='write')return !!head;
  if(p.operation==='update'){
    const target=db.prepare(`SELECT n.node_id,o.topic FROM notes n LEFT JOIN memory_origins o USING(node_id)
      WHERE n.project=? AND n.node_id=? AND length(n.text)>0 AND NOT EXISTS(SELECT 1 FROM notes c WHERE c.supersedes=n.node_id)`).get(p.project_scope,p.supersedes);
    return !target || (target.topic!==null&&target.topic!==p.topic) || (head!==null&&head!==p.supersedes);
  }
  return false;
}
// Accept only intact source statements. Human review supplies contextual and semantic judgment.
function quoted(statement,source) {
  if(statement===source.trim())return true;
  return [...new Intl.Segmenter(undefined,{granularity:'sentence'}).segment(source)].some(x=>x.segment.trim()===statement);
}
function evaluate(db,p,source) {
  if(p.operation==='reject')return ['rejected','explicit_rejection','The proposed operation was rejection.'];
  if(!quoted(p.statement,source))return ['rejected','unsupported','The statement is absent as a complete sentence in the recorded source.'];
  if(topicConflict(db,p))return ['conflict','conflicting_record','The current topic or correction target conflicts with this operation.'];
  if(imported.includes(p.source_type)||p.source_type==='assistant_proposal')return ['quarantined','unconfirmed_source','The source supplies a proposal. Owner confirmation is required to adopt it as a decision.'];
  return ['pending_review','source_matched','The statement matches its recorded source. Review its meaning and scope.'];
}
function view(row) {
  const {source_hash,external_evidence,...out}=row;
  return out;
}
function lookup(db,project,id) {
  const p=db.prepare('SELECT * FROM memory_proposals WHERE id=? AND project_scope=?').get(id,project);
  if(!p)throw fail(404,'Unknown memory proposal in this project.');
  return p;
}
export function proposeMemory(db,config,uid,body,transaction,intake=false) {
  exactKeys(body,['project_scope','topic','operation','statement','source_type','source_id','external_evidence','supersedes']);
  const project_scope=bounded(body.project_scope,60,'project'), topic=bounded(body.topic,80,'topic').normalize('NFKC').toLowerCase().trim();
  if(!topic||/[\u0000-\u001f]/.test(topic))throw fail(400,'Invalid topic.');
  if(!['write','update','reject'].includes(body.operation))throw fail(400,'Choose write, update or reject.');
  if(intake&&!imported.includes(body.source_type))throw fail(403,'An intake cannot assert a recorded speaker or tool.');
  const statement=bounded(body.statement,4000,'statement'), source_id=bounded(body.source_id,200,'source ID');
  const supersedes=body.operation==='update'?bounded(body.supersedes,64,'correction target'):null;
  if(body.operation!=='update'&&body.supersedes!=null)throw fail(400,'Only updates may name a correction target.');
  const p={project_scope,topic,operation:body.operation,statement,source_type:body.source_type,source_id,supersedes,external_evidence:body.external_evidence??null};
  const source=sourceText(config,uid,p);
  return transaction(db,()=>{
    const hash=digest(source);
    const duplicate=db.prepare(`SELECT * FROM memory_proposals WHERE project_scope=? AND topic=? AND operation=?
      AND statement=? AND source_type=? AND source_id=? AND source_hash=? AND supersedes IS ?
      ORDER BY rowid DESC LIMIT 1`).get(project_scope,topic,p.operation,statement,p.source_type,source_id,hash,supersedes);
    if(duplicate)return view(duplicate);
    if(intake&&db.prepare("SELECT count(*) n FROM memory_proposals WHERE project_scope=? AND source_type IN ('external_report','system_inference')").get(project_scope).n>=256)throw fail(429,'Project intake is full. Review or remove previous items.');
    // Restrict each external project independently. Approval or dismissal frees a review slot.
    if(db.prepare("SELECT count(*) n FROM memory_proposals WHERE project_scope=? AND status NOT IN ('rejected','approved')").get(project_scope).n>=192)throw fail(429,'This project has 192 unreviewed proposals.');
    if(db.prepare('SELECT count(*) n FROM memory_proposals').get().n>=12000)throw fail(409,'Memory proposal storage is full. Remove completed reviews.');
    const [status,verification,reason]=evaluate(db,p,source),id=randomUUID();
    db.prepare('INSERT INTO memory_proposals VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)').run(id,project_scope,topic,p.operation,statement,p.source_type,source_id,hash,
      imported.includes(p.source_type)?source:null,supersedes,status,verification,reason,new Date().toISOString());
    return view(lookup(db,project_scope,id));
  });
}
export function listProposals(db,project,group,offset=0) {
  const scope=bounded(project,60,'project');
  if(!['open','history'].includes(group)||!Number.isSafeInteger(offset)||offset<0||offset>12000)throw fail(400,'Invalid review page.');
  const where=group==='open'?"status NOT IN ('approved','rejected')":"status IN ('approved','rejected')";
  const rows=db.prepare('SELECT * FROM memory_proposals WHERE project_scope=? AND '+where+' ORDER BY rowid DESC LIMIT 21 OFFSET ?').all(scope,offset);
  return {items:rows.slice(0,20).map(view),nextOffset:rows.length===21?offset+20:null};
}
export function inspectProposal(db,config,uid,project,id) {
  const p=lookup(db,project,id);
  if(p.verification_status==='redacted')return {...view(p),evidence:null};
  let evidence=null;
  try {evidence=sourceText(config,uid,p);}catch(e){if(e.status!==404)throw e;}
  const available=evidence!==null&&digest(evidence)===p.source_hash, effective=view(p);
  if(available&&!terminal.includes(p.status)){
    const [status,verification,reason]=evaluate(db,p,evidence);
    if(status==='conflict'){effective.status=status;effective.verification_status=verification;effective.reason=reason;}
  }
  return {...effective,evidence,sourceAvailable:available,currentTopicNode:currentTopic(db,p)};
}
export function reviewMemory(db,config,uid,id,input,transaction,insertNote) {
  exactKeys(input,['project_scope','decision','confirmation']);
  const project=bounded(input.project_scope,60,'project'),decision=input.decision;
  if(!['approve','confirm','reject'].includes(decision))throw fail(400,'Unknown review action.');
  if(decision!=='confirm'&&input.confirmation!==undefined)throw fail(400,'Unexpected confirmation.');
  return transaction(db,()=>{
    const p=lookup(db,project,id);
    if(terminal.includes(p.status)){
      const same=p.status==='rejected'?decision==='reject':decision===(p.verification_status==='owner_confirmed'?'confirm':'approve');
      if(!same)throw fail(409,'A different decision has already been recorded.');
      return view(p);
    }
    if(decision==='reject'){
      db.prepare("UPDATE memory_proposals SET status='rejected',verification_status='owner_rejected',reason='Rejected by owner.' WHERE id=?").run(id);
      return view(lookup(db,project,id));
    }
    const source=sourceText(config,uid,p);
    if(digest(source)!==p.source_hash)throw fail(409,'Source changed. Submit a fresh proposal.');
    const [status,,reason]=evaluate(db,p,source);
    if(status==='conflict'||status==='rejected'||p.status==='conflict')throw fail(409,reason);
    if(status==='quarantined'&&(decision!=='confirm'||input.confirmation!==p.statement))throw fail(409,'Confirm the exact statement as your own decision, or reject it.');
    if(status==='pending_review'&&decision!=='approve')throw fail(409,'Review the recorded statement before approval.');
    const verification=decision==='confirm'?'owner_confirmed':'verified_source';
    const body={project,text:p.statement,...(p.supersedes?{supersedes:p.supersedes}:{})};
    const node=insertNote(db,body,{source_type:p.source_type,source_id:p.source_id,verification_status:verification,topic:p.topic,proposal_id:id});
    db.prepare("UPDATE memory_proposals SET status='approved',verification_status=?,reason='Reviewed by owner.',node_id=? WHERE id=?")
      .run(verification,node.node_id,id);
    return view(lookup(db,project,id));
  });
}
export function forgetProposal(db,project,id) {
  const p=lookup(db,bounded(project,60,'project'),id);
  if(!terminal.includes(p.status))throw fail(409,'Review or reject the proposal first.');
  db.prepare('DELETE FROM memory_proposals WHERE project_scope=? AND id=?').run(project,id);
  return {removed:true};
}
