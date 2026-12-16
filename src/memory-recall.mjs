import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {initVectors,indexNote,forgetVector,searchVectors} from './memory-vectors.mjs';
import {initFirewall,addOrigin,noteOrigin,currentTopic,proposeMemory,listProposals,inspectProposal,reviewMemory,forgetProposal,requireIntake} from './memory-firewall.mjs';
import {checkActionableMemory} from './memory-action-checks.mjs';
import {initValidity,currentNoteClause,noteValidity,saveValidity,reviseValidity,validityReport} from './memory-validity.mjs';
import {initBookmarks,handleBookmark,restoreBookmark} from './memory-bookmarks.mjs';
import {initEpisodes,reconstructEpisode,annotateEpisode,revokeEpisode} from './memory-episodes.mjs';
import {initContext,bindContext,readContext,contextHistory} from './memory-context.mjs';

const bad = (status, message) => Object.assign(new Error(message), { status });
export const DEFAULT_PROFILE = 'recent-v1';
// Versioned names identify the ranking and result budgets used by both recall and evaluation.
export const PROFILES = Object.freeze({
  'recent-v1': { order: 'recent', results: 8 },
  'ranked-three-v1': { order: 'relevance', results: 3 },
  'ranked-one-v1': { order: 'relevance', results: 1 }
});

export const PROJECT_PROFILES = Object.freeze({...PROFILES,
  'structured-v1': {order:'structured', results:3}, 'hybrid-v1': {order:'hybrid', results:3}
});

export function initializeMemory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes(
      seq INTEGER PRIMARY KEY, node_id TEXT NOT NULL UNIQUE, project TEXT NOT NULL, text TEXT NOT NULL,
      created_at TEXT NOT NULL, supersedes TEXT UNIQUE REFERENCES notes(node_id));
    CREATE INDEX IF NOT EXISTS project_notes ON notes(project,seq);
    CREATE VIRTUAL TABLE IF NOT EXISTS note_terms USING fts5(text,content='notes',content_rowid='seq');
    CREATE TRIGGER IF NOT EXISTS note_insert AFTER INSERT ON notes BEGIN
      INSERT INTO note_terms(rowid,text) VALUES(new.seq,new.text);
    END;
    CREATE TRIGGER IF NOT EXISTS note_revise_text AFTER UPDATE OF text ON notes BEGIN
      INSERT INTO note_terms(note_terms,rowid,text) VALUES('delete',old.seq,old.text);
      INSERT INTO note_terms(rowid,text) VALUES(new.seq,new.text);
    END;
    CREATE TABLE IF NOT EXISTS redactions(node_id TEXT PRIMARY KEY REFERENCES notes(node_id),at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS note_summaries(id TEXT PRIMARY KEY,project TEXT NOT NULL,after_seq INTEGER NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS summary_terms USING fts5(id UNINDEXED,text);
    CREATE TABLE IF NOT EXISTS summary_sources(id TEXT REFERENCES note_summaries(id) ON DELETE CASCADE,source TEXT REFERENCES notes(node_id),PRIMARY KEY(id,source));
    CREATE INDEX IF NOT EXISTS summary_note ON summary_sources(source,id);
    CREATE TRIGGER IF NOT EXISTS discard_summary AFTER DELETE ON note_summaries BEGIN DELETE FROM summary_terms WHERE id=old.id; END;
    CREATE TABLE IF NOT EXISTS memory_casebooks(hash TEXT PRIMARY KEY,project TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS casebook_sources(hash TEXT REFERENCES memory_casebooks(hash) ON DELETE CASCADE,source TEXT REFERENCES notes(node_id),PRIMARY KEY(hash,source));
    CREATE INDEX IF NOT EXISTS casebook_source ON casebook_sources(source,hash);
    CREATE TABLE IF NOT EXISTS project_profiles(revision INTEGER PRIMARY KEY,project TEXT NOT NULL,profile TEXT,previous_revision INTEGER,
      action TEXT NOT NULL,at TEXT NOT NULL,suite_hash TEXT);
    CREATE INDEX IF NOT EXISTS project_revisions ON project_profiles(project,revision);
    CREATE TABLE IF NOT EXISTS memory_profiles(
      revision INTEGER PRIMARY KEY, profile TEXT NOT NULL, previous_revision INTEGER, action TEXT NOT NULL,
      at TEXT NOT NULL, suite_hash TEXT, report TEXT);
    INSERT OR IGNORE INTO memory_profiles(revision,profile,action,at) VALUES(1,'recent-v1','initial',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
  `);
  initFirewall(db);
  initContext(db);
  initEpisodes(db);
  initVectors(db);
  initValidity(db);
  initBookmarks(db);
}

function memoryFile(dataDir, uid) {
  return join(dataDir, 'memory', createHash('sha256').update(uid).digest('hex') + '.sqlite');
}

export function openMemory(dataDir, uid) {
  const folder = join(dataDir, 'memory');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const filename = memoryFile(dataDir, uid);
  const db = new DatabaseSync(filename);
  try {
    chmodSync(filename, 0o600);
    db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL;');
    initializeMemory(db);
    return db;
  } catch (error) { db.close(); throw error; }
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function textField(raw, max, label) {
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > max || raw.includes('\0')) throw bad(400, 'Invalid ' + label);
  return raw.trim();
}
function projectName(value) { return textField(value === undefined ? 'JARVIS' : value, 60, 'project'); }
const stopWords = new Set('a an and are as at be by do does did for from how i in into is it its of on or our should that the this to was we what when where which who why with'.split(' '));
export function activeProfile(db, project) {
  // A read-only Chat can open a database created before per-project profiles existed.
  if (project && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_profiles'").get()) {
    const scoped=db.prepare('SELECT revision,profile,previous_revision,action,at,suite_hash,project FROM project_profiles WHERE project=? ORDER BY revision DESC LIMIT 1').get(project);
    if (scoped?.profile) return scoped;
  }
  return db.prepare('SELECT revision,profile,previous_revision,action,at,suite_hash FROM memory_profiles ORDER BY revision DESC LIMIT 1').get();
}

// Call inside the same transaction as the proposal decision when applying a reviewed write.
function insertNote(db, body, origin) {
  const project=projectName(body?.project), text=textField(body?.text,4000,'note');
  const previous=body?.supersedes;
  if(previous!==undefined && (typeof previous!=='string'||previous.length>64))throw bad(400,'Invalid source reference');
  if(db.prepare('SELECT count(*) AS count FROM notes').get().count>=10000)throw bad(409,'This local memory store has reached its 10,000-note capacity');
  let topic=body.topic===undefined?null:textField(body.topic,80,'topic').normalize('NFKC').toLowerCase();
  if(topic && /[\u0000-\u001f]/.test(topic))throw bad(400,'Invalid topic.');
  const topicHead=topic?currentTopic(db,{project_scope:project,topic}):null;
  if(topicHead!==null && topicHead!==previous)throw bad(409,'This topic already has a current note. Submit a correction against that note.');
  if(previous!==undefined){
    const target=db.prepare('SELECT o.topic FROM notes n LEFT JOIN memory_origins o USING(node_id) WHERE n.node_id=? AND n.project=? AND length(n.text)>0').get(previous,project);
    if(!target)throw bad(404,'Source note not found in this project');
    if(db.prepare('SELECT 1 FROM notes WHERE supersedes=?').get(previous))throw bad(409,'Source already has a correction');
    if(target.topic&&topic&&target.topic!==topic)throw bad(409,'Keep the same topic when correcting a note.');
    topic=target.topic??topic;
  }
  const note={node_id:randomUUID(),tier:'L0',project,text,created_at:new Date().toISOString(),supersedes:previous??null};
  db.prepare('INSERT INTO notes(node_id,project,text,created_at,supersedes) VALUES(?,?,?,?,?)').run(note.node_id,project,text,note.created_at,note.supersedes);
  addOrigin(db,note,origin??{source_type:'user_statement',source_id:note.node_id,verification_status:'explicit_user',topic});
  if (body.valid_from!==undefined || body.valid_until!==undefined) {
    note.validity=saveValidity(db,note,{valid_from:body.valid_from,valid_until:body.valid_until,state:'accepted',expectedRevision:0},note.created_at);
  }
  return note;
}

export function captureNote(db,body) {
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['text','project','role','supersedes','topic','valid_from','valid_until'].includes(k))||
    (body.role!==undefined&&!['note','user'].includes(body.role)))throw bad(400,'Use the review queue for imported, extracted or generated statements.');
  return transaction(db,()=>insertNote(db,body));
}

export function noteTermMatch(query) {
  const terms = textField(query, 500, 'query').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const unique = [...new Set(terms.filter(term => !stopWords.has(term)))].slice(0,32);
  return unique.map(word => '"' + word + '"').join(' OR ');
}

export function recallNotes(db, {query, project, limit = 10}, profile = activeProfile(db,project).profile) {
  if (!Object.hasOwn(PROJECT_PROFILES,profile)) throw new Error('Unrecognized memory configuration');
  const plan = PROJECT_PROFILES[profile];
  if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw bad(400, 'Limit must be from 1 to 30');
  const scope = projectName(project);
  const match = noteTermMatch(query);
  if (!match) return [];
  const count = Math.min(limit,plan.results);
  const order = plan.order === 'recent' ? 'n.seq DESC' : 'note_terms.rank, n.seq DESC';
  const fields = "n.node_id,'L0' AS tier,n.project,n.text,n.created_at,n.supersedes";
  const visible = currentNoteClause(db);
  const raw = plan.order === 'structured' ? [] : db.prepare(`SELECT ${fields} FROM note_terms JOIN notes n ON n.seq=note_terms.rowid
    WHERE note_terms MATCH ? AND n.project=? AND ${visible} ORDER BY ${order} LIMIT ?`).all(match,scope,count);
  if (plan.order !== 'structured' && plan.order !== 'hybrid') return raw;
  // The derived index is a retrieval hint. Return the underlying originals only. Any superseded citation invalidates the whole summary.
  const derived=db.prepare(`WITH hits AS (SELECT s.id,summary_terms.rank AS score FROM summary_terms JOIN note_summaries s ON s.id=summary_terms.id
    WHERE summary_terms MATCH ? AND s.project=? AND NOT EXISTS(SELECT 1 FROM summary_sources refs JOIN notes cited ON cited.node_id=refs.source
      WHERE refs.id=s.id AND NOT (${currentNoteClause(db,'cited')})))
    SELECT ${fields} FROM hits JOIN summary_sources refs ON refs.id=hits.id JOIN notes n ON n.node_id=refs.source
    WHERE n.project=? AND ${visible} GROUP BY n.seq ORDER BY MIN(hits.score), n.seq DESC LIMIT ?`).all(match,scope,scope,count);
  if (plan.order === 'structured') return derived;
  const byId = new Map();
  for(const ranking of [raw,derived]) ranking.forEach((note,i)=>{
    const hit=byId.get(note.node_id) || {note,score:0}; hit.score+=1/(60+i+1); byId.set(note.node_id,hit);
  });
  return [...byId.values()].sort((a,b)=>b.score-a.score || a.note.node_id.localeCompare(b.note.node_id)).slice(0,count).map(hit=>hit.note);
}

export function recordSummary(db,{project:requested,text,sources}) {
  const project=projectName(requested), summary=textField(text,2000,'summary');
  if (!Array.isArray(sources) || !sources.length || sources.length>12 || new Set(sources).size!==sources.length) throw bad(400,'A summary needs one to twelve distinct source IDs');
  return transaction(db,()=>{
    const exists=db.prepare('SELECT 1 FROM notes n WHERE node_id=? AND project=? AND '+currentNoteClause(db));
    for(const source of sources) if(typeof source!=='string' || !exists.get(source,project)) throw bad(400,'Summary citation is unavailable in this project');
    const id=randomUUID();
    db.prepare('INSERT INTO note_summaries VALUES(?,?,?)').run(id,project,db.prepare('SELECT max(seq) AS seq FROM notes WHERE project=?').get(project).seq);
    db.prepare('INSERT INTO summary_terms(id,text) VALUES(?,?)').run(id,summary);
    const cite=db.prepare('INSERT INTO summary_sources VALUES(?,?)'); sources.forEach(source=>cite.run(id,source));
    return {id,project,sources};
  });
}

export function redactNote(db,{project:requested,source}) {
  const project=projectName(requested);
  if(typeof source!=='string' || !source.length || source.length>64) throw bad(400,'Invalid source ID');
  return transaction(db,()=>{
    const row=db.prepare('SELECT length(text) AS size FROM notes WHERE node_id=? AND project=?').get(source,project);
    if(!row) throw bad(404,'Source note not found in this project');
    if(!row.size) return {redacted:false,casebooksRemoved:0,summariesRemoved:0};
    const books=db.prepare('DELETE FROM memory_casebooks WHERE hash IN (SELECT hash FROM casebook_sources WHERE source=?)').run(source);
    const sums=db.prepare('DELETE FROM note_summaries WHERE id IN (SELECT id FROM summary_sources WHERE source=?)').run(source);
    db.prepare('UPDATE notes SET text=\'\' WHERE node_id=?').run(source);
    db.prepare('INSERT INTO redactions VALUES(?,?)').run(source,new Date().toISOString());
    return {redacted:true,casebooksRemoved:books.changes,summariesRemoved:sums.changes};
  });
}

// Chat never creates or migrates memory. Read only the authenticated user's store.
export function recallForChat(dataDir, uid, requestedProject, userMessage,bookmark,config={dataDir}) {
  const project = textField(requestedProject, 60, 'memory project');
  const query = textField(userMessage, 4000, 'recall message').slice(0,500);
  const filename = memoryFile(dataDir, uid);
  if(bookmark!==undefined&&!existsSync(filename))throw bad(404,'Context bookmark unavailable.');
  if (!existsSync(filename)) return {project, profile:DEFAULT_PROFILE, revision:1, notes:[]};
  const db = new DatabaseSync(filename,{readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN');
    const active = activeProfile(db,project);
    if(bookmark!==undefined){
      const bundle=restoreBookmark(db,config,uid,project,bookmark);
      return {project,profile:'bookmark-v1',revision:1,notes:bundle.records};
    }
    const notes = recallNotes(db,{query,project,limit:3},active.profile);
    return {project,profile:active.profile,revision:active.revision,notes};
  } finally { db.close(); }
}

export function memoryNode(db,id) {
  const node = db.prepare("SELECT node_id,'L0' AS tier,project,text,created_at,supersedes FROM notes WHERE node_id=?").get(id);
  if (!node) throw bad(404,'Evidence not found');
  const next = db.prepare('SELECT node_id FROM notes WHERE supersedes=?').get(id);
  return {...node,...(node.text?{validity:noteValidity(db,node)}:{}), provenance:noteOrigin(db,node), ...(node.text ? {} : {redacted:true}), superseded_by:next?.node_id ?? null};
}

export async function memoryApiRoute(req,res,url,config,user,sendJson,readJson) {
  const pathname = url.pathname;
  // Read a POST's body before acquiring a database handle.
  const body = req.method === 'POST' ? await readJson(req,32768) : null;
  if(req.method==='POST' && pathname==='/api/memory/action-checks')return sendJson(res,200,checkActionableMemory());
  const db = openMemory(config.dataDir,user.uid);
  try {
    if(req.method==='POST'&&pathname==='/api/memory/validity/revise')return sendJson(res,200,reviseValidity(db,body,transaction));
    if(req.method==='POST'&&pathname==='/api/memory/validity/query')return sendJson(res,200,validityReport(db,body));
    if(req.method==='POST'&&pathname.startsWith('/api/memory/bookmarks/')){
      return sendJson(res,200,handleBookmark(db,config,user.uid,pathname.slice('/api/memory/bookmarks/'.length),body,transaction));
    }
    const reviews='/api/memory/proposals';
    const ownerReview=pathname.match(/^\/api\/memory\/proposals\/([0-9a-f-]{36})$/);
    if(req.method==='POST' && pathname===reviews)return sendJson(res,201,proposeMemory(db,config,user.uid,body,transaction));
    if(req.method==='GET' && pathname===reviews)return sendJson(res,200,listProposals(db,url.searchParams.get('project'),url.searchParams.get('group')??'open',Number(url.searchParams.get('offset')??0)));
    if(ownerReview){
      if(req.method==='GET')return sendJson(res,200,inspectProposal(db,config,user.uid,url.searchParams.get('project'),ownerReview[1]));
      if(req.method==='POST')return sendJson(res,200,reviewMemory(db,config,user.uid,ownerReview[1],body,transaction,insertNote));
      if(req.method==='DELETE')return sendJson(res,200,forgetProposal(db,url.searchParams.get('project'),ownerReview[1]));
    }
    if (req.method === 'GET' && pathname === '/api/memory/status') {
      return sendJson(res,200,{counts:{L0:db.prepare('SELECT count(*) AS n FROM notes').get().n},profile:activeProfile(db),capture:'explicit_notes'});
    }
    if (req.method === 'POST' && pathname === '/api/memory/episodes/retrieve') return sendJson(res,200,reconstructEpisode(db,config,user.uid,body));
    if (req.method === 'POST' && pathname === '/api/memory/episodes/annotate') return sendJson(res,200,annotateEpisode(db,config,user.uid,body));
    if (req.method === 'POST' && pathname === '/api/memory/episodes/revoke') return sendJson(res,200,revokeEpisode(db,body));
    if (req.method === 'POST' && pathname === '/api/memory/capture') return sendJson(res,201,captureNote(db,body));
    if (req.method === 'POST' && pathname === '/api/memory/vectors/index') return sendJson(res,201,await indexNote(db,config,body,transaction));
    if (req.method === 'POST' && pathname === '/api/memory/vectors/query') return sendJson(res,200,await searchVectors(db,config,body,recallNotes));
    if (req.method === 'POST' && pathname === '/api/memory/vectors/forget') return sendJson(res,200,forgetVector(db,body,transaction));
    if (req.method === 'POST' && pathname === '/api/memory/context/history') return sendJson(res,200,contextHistory(db,body || {}));
    if (req.method === 'POST' && pathname === '/api/memory/context/bind') return sendJson(res,201,bindContext(db,body || {},transaction));
    if (req.method === 'POST' && pathname === '/api/memory/context/query') return sendJson(res,200,{items:readContext(db,body || {})});
    if (req.method === 'POST' && pathname === '/api/memory/summary') return sendJson(res,201,recordSummary(db,body || {}));
    if (req.method === 'POST' && pathname === '/api/memory/redact') return sendJson(res,200,redactNote(db,body || {}));
    if (req.method === 'POST' && pathname === '/api/memory/recall') {
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad(400,'Expected a recall request');
      const profile = activeProfile(db,projectName(body.project));
      return sendJson(res,200,{memories:recallNotes(db,body,profile.profile),profile:profile.profile,revision:profile.revision});
    }
    if (req.method === 'GET' && pathname.startsWith('/api/memory/nodes/')) return sendJson(res,200,memoryNode(db,pathname.slice('/api/memory/nodes/'.length)));
    if (req.method === 'GET' && pathname === '/api/memory/export') {
      const rows=db.prepare("SELECT node_id,'L0' AS tier,project,text,created_at,supersedes FROM notes ORDER BY seq").all();
      const origins=new Map(db.prepare('SELECT * FROM memory_origins').all().map(({node_id,...record})=>[node_id,record]));
      return sendJson(res,200,{version:1,notes:rows.map(n=>({...n,...(n.text?{validity:noteValidity(db,n)}:{}),provenance:origins.get(n.node_id)??noteOrigin(db,n)}))});
    }
    throw bad(404,'Unknown local memory route');
  } finally { db.close(); }
}

export async function memoryIntakeRoute(req,res,config,sendJson,readJson) {
  if(req.method!=='POST')throw bad(405,'Use POST to submit an external proposal.');
  const intake=requireIntake(config,req.headers.authorization),body=await readJson(req,32768);
  if(!body||typeof body!=='object'||Array.isArray(body)||('project_scope' in body && body.project_scope!==intake.project))throw bad(403,'This intake is bound to one project.');
  const db=openMemory(config.dataDir,intake.uid);
  try {
    const result=proposeMemory(db,config,intake.uid,{...body,project_scope:intake.project},transaction,true);
    return sendJson(res,202,{id:result.id,received:true});
  } finally {db.close();}
}
