// Assemble a timeline on demand. Only source references, event times and user-supplied
// entity labels persist. Every quoted statement is read from the owner's live store.
import {inspectProposal} from './memory-firewall.mjs';
import {activeProfile, noteTermMatch, openMemory, recallNotes, transaction} from './memory-recall.mjs';

const fail=(status,message)=>Object.assign(Error(message),{status});
const hour=3600000;
const sources=`FROM notes n
  LEFT JOIN memory_origins o ON o.node_id=n.node_id
  LEFT JOIN episode_metadata m ON m.source=n.node_id`;
const current=`n.project=? AND n.text<>'' AND coalesce(m.revoked,0)=0
  AND EXISTS(SELECT 1 FROM memory_applicable eligible WHERE eligible.node_id=n.node_id)`;
const fields=`n.node_id AS sourceId,n.seq,n.project,n.text,n.created_at AS recordedAt,
  coalesce(m.occurred_at,n.created_at) AS occurredAt,coalesce(m.revision,0) AS revision,
  coalesce(o.source_type,'legacy_note') AS kind,coalesce(o.source_id,n.node_id) AS originId,
  o.topic,o.proposal_id AS proposalId`;
function label(s,max,name){
  if(typeof s!=='string'||!s.trim()||s.trim().length>max||/[\u0000-\u001f]/u.test(s))throw fail(400,'Invalid '+name+'.');
  return s.trim();
}
function number(value,min,max,name){
  if(!Number.isSafeInteger(value)||value<min||value>max)throw fail(400,'Invalid '+name+'.');
  return value;
}
function requireKeys(body,keys){
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))throw fail(400,'Unexpected episode fields.');
}
export function initEpisodes(db){
  db.exec(`CREATE TABLE IF NOT EXISTS episode_metadata(
    source TEXT PRIMARY KEY REFERENCES notes(node_id) ON DELETE CASCADE,occurred_at TEXT,revision INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS episode_entities(
      source TEXT REFERENCES episode_metadata(source) ON DELETE CASCADE, entity TEXT NOT NULL,PRIMARY KEY(source,entity));
    CREATE INDEX IF NOT EXISTS episode_entity_lookup ON episode_entities(entity,source);
    CREATE TRIGGER IF NOT EXISTS purge_redacted_episode AFTER UPDATE OF text ON notes WHEN new.text=''
      BEGIN DELETE FROM episode_entities WHERE source=new.node_id; DELETE FROM episode_metadata WHERE source=new.node_id; END;
    CREATE TRIGGER IF NOT EXISTS purge_corrected_episode AFTER INSERT ON notes WHEN new.supersedes IS NOT NULL
      BEGIN DELETE FROM episode_entities WHERE source=new.supersedes; DELETE FROM episode_metadata WHERE source=new.supersedes; END;`);
}
function lookup(db,project,id){
  return db.prepare(`SELECT ${fields} ${sources} WHERE ${current} AND n.node_id=?`).get(project,id);
}
function tags(db,id){
  return db.prepare('SELECT entity FROM episode_entities WHERE source=? ORDER BY entity').all(id).map(x=>x.entity);
}
function sourceAvailable(db,config,uid,n){
  if(!n)return false;
  if(!n.proposalId)return true;
  try{
    const p=inspectProposal(db,config,uid,n.project,n.proposalId);
    return p.status==='approved'&&p.sourceAvailable===true&&p.node_id===n.sourceId&&p.statement===n.text;
  }catch(e){if(e.status===404)return false;throw e;}
}
function normalizedTime(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))throw fail(400,'Use a UTC event timestamp.');
  const ms=Date.parse(value);
  if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,19)!==value.slice(0,19)||ms>Date.now())throw fail(400,'Invalid historical event timestamp.');
  return new Date(ms).toISOString();
}
export function annotateEpisode(db,config,uid,body){
  requireKeys(body,['project','sourceId','expectedRevision','occurredAt','entities']);
  const project=label(body.project,60,'project'),id=label(body.sourceId,64,'source ID');
  const expected=number(body.expectedRevision,0,Number.MAX_SAFE_INTEGER,'expected revision');
  const occurredAt=body.occurredAt==null?null:normalizedTime(body.occurredAt);
  if(!Array.isArray(body.entities)||body.entities.length>8)throw fail(400,'Use up to eight entity labels.');
  const entities=Array.from(new Set(body.entities.map(e=>label(label(e,60,'entity').normalize('NFKC').toLowerCase(),60,'entity')))).sort();
  return transaction(db,()=>{
    const n=lookup(db,project,id);
    if(!sourceAvailable(db,config,uid,n))throw fail(404,'Evidence unavailable in this project.');
    if(n.revision!==expected)throw fail(409,'Episode labels changed. Reopen this timeline before editing.');
    db.prepare(`INSERT INTO episode_metadata(source,occurred_at,revision) VALUES(?,?,1)
      ON CONFLICT(source) DO UPDATE SET occurred_at=excluded.occurred_at,revision=episode_metadata.revision+1`).run(id,occurredAt);
    db.prepare('DELETE FROM episode_entities WHERE source=?').run(id);
    const add=db.prepare('INSERT INTO episode_entities(source,entity) VALUES(?,?)');
    for(const entity of entities)add.run(id,entity);
    return {project,sourceId:id,occurredAt:occurredAt??n.recordedAt,entities,revision:expected+1};
  });
}
export function revokeEpisode(db,body){
  requireKeys(body,['project','sourceId']);
  const project=label(body.project,60,'project'),id=label(body.sourceId,64,'source ID');
  return transaction(db,()=>{
    if(!db.prepare('SELECT 1 FROM notes WHERE project=? AND node_id=?').get(project,id))throw fail(404,'Evidence unavailable in this project.');
    db.prepare(`INSERT INTO episode_metadata(source,revision,revoked) VALUES(?,1,1)
      ON CONFLICT(source) DO UPDATE SET occurred_at=NULL,revision=episode_metadata.revision+1,revoked=1 WHERE episode_metadata.revoked=0`).run(id);
    db.prepare('DELETE FROM episode_entities WHERE source=?').run(id);
    return {project,sourceId:id,revoked:true};
  });
}
function timeline(db,config,uid,body){
  requireKeys(body,['project','episodeId','query','maxBytes','maxItems','windowHours']);
  const project=label(body.project,60,'project'),query=body.query===undefined?'':label(body.query,500,'query');
  const requestedId=body.episodeId===undefined?null:label(body.episodeId,64,'episode ID');
  if(!query&&!requestedId)throw fail(400,'Provide a search query or a source note ID.');
  const budget=number(body.maxBytes??4096,2,16384,'UTF-8 byte budget');
  const limit=number(body.maxItems??8,1,12,'item limit'),window=number(body.windowHours??72,1,720,'time window');
  const now=new Date(),checkedAt=now.toISOString();
  let hits=[];
  if(query){
    const preferred=activeProfile(db,project).profile;
    hits=recallNotes(db,{project,query},preferred);
    if(preferred!=='ranked-three-v1')hits.push(...recallNotes(db,{project,query},'ranked-three-v1'));
  }
  let anchor=requestedId?lookup(db,project,requestedId):null;
  if(requestedId&&!sourceAvailable(db,config,uid,anchor))throw fail(404,'Episode source unavailable in this project.');
  if(query){
    // Explicit owner labels may identify an entity even if it never appears in a
    // quoted statement. Match whole labels, including common multi-word names.
    const key=query.normalize('NFKC').toLowerCase();
    const phrase=' '+key.replace(/[^\p{L}\p{N}]+/gu,' ').trim()+' ';
    const labelled=db.prepare(`SELECT n.node_id,max(e.entity=?) AS exact ${sources} JOIN episode_entities e ON e.source=n.node_id
      WHERE ${current} AND (e.entity=? OR instr(?,' '||e.entity||' ')>0)
      GROUP BY n.node_id ORDER BY exact DESC,coalesce(m.occurred_at,n.created_at) DESC,n.seq DESC LIMIT 24`).all(key,project,key,phrase);
    hits=[...labelled.filter(n=>n.exact),...hits,...labelled.filter(n=>!n.exact)];
  }
  if(!requestedId){
    for(const hit of hits){
      const candidate=lookup(db,project,hit.node_id);
      if(sourceAvailable(db,config,uid,candidate)){anchor=candidate;break;}
    }
  }
  if(!anchor&&query){
    // A profile's top hits can all have been excluded from episodic retrieval.
    // Search the same index with the visibility predicate inside the ranking.
    const match=noteTermMatch(query);
    if(match){
      const liveHits=db.prepare(`SELECT ${fields} ${sources} JOIN note_terms ON note_terms.rowid=n.seq
        WHERE ${current} AND note_terms MATCH ? AND (o.proposal_id IS NULL OR EXISTS(
          SELECT 1 FROM memory_proposals p WHERE p.id=o.proposal_id AND p.status='approved' AND p.node_id=n.node_id))
        ORDER BY note_terms.rank,n.seq DESC LIMIT 24`).all(project,match);
      anchor=liveHits.find(row=>sourceAvailable(db,config,uid,row))??null;
      hits.push(...liveHits.map(row=>({node_id:row.sourceId})));
    }
  }
  const empty={project,episodeId:null,title:'',items:[],usedBytes:2,maxBytes:budget,omitted:0,verified:false,checkedAt};
  if(!anchor)return empty;
  const center=Date.parse(anchor.occurredAt),entities=tags(db,anchor.sourceId),candidates=new Map();
  function link(row,relation,rank){
    if(!row)return;
    const entry=candidates.get(row.sourceId)??{row,rank,links:new Set()};
    entry.rank=Math.max(entry.rank,rank);entry.links.add(relation);candidates.set(row.sourceId,entry);
  }
  link(anchor,'anchor',100);
  const from=new Date(center-window*hour).toISOString(),to=new Date(center+window*hour).toISOString();
  const dateRange=' AND coalesce(m.occurred_at,n.created_at) BETWEEN ? AND ?';
  const nearbyOrder=' ORDER BY abs(julianday(coalesce(m.occurred_at,n.created_at))-julianday(?)),n.seq LIMIT 24';
  function related(condition,params,relation,rank){
    const rows=db.prepare(`SELECT ${fields} ${sources} WHERE ${current}${dateRange} AND ${condition}${nearbyOrder}`).all(project,from,to,...params,anchor.occurredAt);
    for(const row of rows)if(row.sourceId!==anchor.sourceId)link(row,relation,rank);
  }
  if(entities.length){
    related(`EXISTS(SELECT 1 FROM episode_entities e WHERE e.source=n.node_id AND e.entity IN (${entities.map(()=>'?').join(',')}))`,entities,'shared entity',80);
  }
  if(anchor.proposalId&&['user_statement','assistant_proposal'].includes(anchor.kind)){
    const session=anchor.originId.split('/')[0];
    related("o.source_type IN ('user_statement','assistant_proposal') AND o.proposal_id IS NOT NULL AND substr(o.source_id,1,length(?)+1)=?||'/'",[session,session],'same conversation',85);
  }
  for(const hit of hits){
    if(hit.node_id===anchor.sourceId)continue;
    const row=lookup(db,project,hit.node_id);
    if(row&&row.occurredAt>=from&&row.occurredAt<=to)link(row,'query match',70);
  }
  // Adjacent project notes are weaker evidence of an event. Identify the basis explicitly.
  for(const earlier of [true,false]){
    const cmp=earlier?'<':'>',order=earlier?'DESC':'ASC';
    const row=db.prepare(`SELECT ${fields} ${sources} WHERE ${current}
      AND (coalesce(m.occurred_at,n.created_at),n.seq) ${cmp} (?,?)
      ORDER BY coalesce(m.occurred_at,n.created_at) ${order},n.seq ${order} LIMIT 1`).get(project,anchor.occurredAt,anchor.seq);
    if(row&&Math.abs(Date.parse(row.occurredAt)-center)<=hour/2)link(row,'adjacent in project time',20);
  }
  const entries=[...candidates.values()].sort((a,b)=>b.rank-a.rank||Math.abs(Date.parse(a.row.occurredAt)-center)-Math.abs(Date.parse(b.row.occurredAt)-center)||a.row.seq-b.row.seq);
  const items=[];let omitted=0,usedBytes=2,anchorFits=true;
  for(const {row,links} of entries){
    if(row!==anchor&&!sourceAvailable(db,config,uid,row))continue;
    const item={sourceId:row.sourceId,kind:row.kind,originId:row.originId,occurredAt:row.occurredAt,recordedAt:row.recordedAt,
      ageSeconds:Math.max(0,Math.floor((now-Date.parse(row.occurredAt))/1000)),links:[...links],text:row.text};
    const cost=Buffer.byteLength(JSON.stringify(item),'utf8')+(items.length?1:0);
    if(!anchorFits||items.length===limit||usedBytes+cost>budget){
      omitted++;
      if(row===anchor)anchorFits=false;  // Adjacent notes alone cannot establish this episode.
      continue;
    }
    usedBytes+=cost;items.push(item);
  }
  items.sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt)||candidates.get(a.sourceId).row.seq-candidates.get(b.sourceId).row.seq);
  return {project,episodeId:anchor.sourceId,title:'Episode · '+anchor.occurredAt.slice(0,10),checkedAt,verified:items.length>0,
    anchor:{revision:anchor.revision,entities,occurredAt:anchor.occurredAt},items,usedBytes,maxBytes:budget,omitted};
}
export function reconstructEpisode(db,config,uid,body){
  db.exec('BEGIN');
  try{const result=timeline(db,config,uid,body);db.exec('COMMIT');return result;}
  catch(error){db.exec('ROLLBACK');throw error;}
}
// uid is supplied by a trusted authenticated caller, never deserialized from request fields.
export function retrieveEpisode(config,uid,body){
  label(uid,128,'authenticated owner');
  const db=openMemory(config.dataDir,uid);
  try{return reconstructEpisode(db,config,uid,body);}finally{db.close();}
}
