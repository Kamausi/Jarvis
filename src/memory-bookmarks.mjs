import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {inspectProposal} from './memory-firewall.mjs';
import {noteValidity} from './memory-validity.mjs';

const fail=(status,message)=>Object.assign(Error(message),{status});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isHash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const format='jarvis.context.v1';

export function initBookmarks(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS context_bookmarks (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, created_at TEXT NOT NULL, manifest TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS bookmark_project ON context_bookmarks(project,created_at DESC);
    CREATE TABLE IF NOT EXISTS bookmark_sources (
      id TEXT REFERENCES context_bookmarks(id) ON DELETE CASCADE, source TEXT REFERENCES notes(node_id),
      PRIMARY KEY(id,source));
    CREATE INDEX IF NOT EXISTS bookmarked_source ON bookmark_sources(source);
    CREATE INDEX IF NOT EXISTS bookmark_context_source ON context_events(project,source,revision);
    CREATE TRIGGER IF NOT EXISTS purge_redacted_bookmarks AFTER UPDATE OF text ON notes WHEN new.text=''
      BEGIN DELETE FROM context_bookmarks WHERE id IN (SELECT id FROM bookmark_sources WHERE source=new.node_id); END;
    CREATE TRIGGER IF NOT EXISTS purge_replaced_bookmarks AFTER INSERT ON notes WHEN new.supersedes IS NOT NULL
      BEGIN DELETE FROM context_bookmarks WHERE id IN (SELECT id FROM bookmark_sources WHERE source=new.supersedes); END;
    CREATE TRIGGER IF NOT EXISTS purge_revised_bookmarks AFTER INSERT ON memory_validity
      BEGIN DELETE FROM context_bookmarks WHERE id IN (SELECT id FROM bookmark_sources WHERE source=new.source); END;`);
}

function makeBundle(db,config,uid,project,ids){
  if(!Array.isArray(ids)||ids.length<1||ids.length>8||ids.some(id=>typeof id!=='string'||id.length>64)||new Set(ids).size!==ids.length)throw fail(400,'Select one to eight distinct project notes.');
  const read=db.prepare(`SELECT n.node_id,n.text,n.created_at,o.source_type,o.source_id,o.proposal_id
    FROM notes n JOIN memory_applicable a ON a.node_id=n.node_id LEFT JOIN memory_origins o ON o.node_id=n.node_id
    LEFT JOIN episode_metadata e ON e.source=n.node_id WHERE n.project=? AND n.node_id=? AND coalesce(e.revoked,0)=0`);
  const records=ids.map(id=>{
    const note=read.get(project,id);
    if(!note)throw fail(404,'A bookmark source is unavailable in this project.');
    if(note.proposal_id){
      const p=inspectProposal(db,config,uid,project,note.proposal_id);
      if(!p.sourceAvailable||p.status!=='approved'||p.node_id!==id||p.statement!==note.text)throw fail(409,'A bookmark source can no longer be verified.');
    }
    const validity=noteValidity(db,note);
    if(validity.status!=='current')throw fail(409,'The validity of this reference changed.');
    return {node_id:id,text:note.text,created_at:note.created_at,source_type:note.source_type??'legacy_note',
      source_id:note.source_id??id,validity};
  });
  // Pin the last revision associated with each source and slot. Keep a replacement
  // marker so a once-unbound bookmark cannot become valid again after a rebind.
  const bindings=db.prepare(`SELECT e.app,e.scope,e.kind,e.slot,e.revision,e.state,
      EXISTS(SELECT 1 FROM context_events h WHERE h.project=e.project AND h.app=e.app
        AND h.scope=e.scope AND h.kind=e.kind AND h.slot=e.slot AND h.revision>e.revision) AS replaced
    FROM context_events e WHERE e.project=? AND e.source=?
      AND e.revision=(SELECT max(t.revision) FROM context_events t WHERE t.project=e.project
        AND t.app=e.app AND t.scope=e.scope AND t.kind=e.kind AND t.slot=e.slot AND t.source=e.source)
    ORDER BY e.revision LIMIT 129`);
  const sources=records.map(record=>{
    const ref={source:record.node_id,sha256:hash(record)};
    const linked=bindings.all(project,record.node_id);
    if(linked.length>128)throw fail(413,'This note has too many context bindings to export.');
    if(linked.length)ref.bindings=linked.map(row=>({
      slotSha256:hash([project,row.app,row.scope,row.kind,row.slot]),kind:row.kind,
      revision:row.revision,state:row.replaced?'replaced':row.state
    }));
    return ref;
  });
  const manifest={format,project,sources};
  const bundle={id:hash(manifest),manifest,records};
  if(Buffer.byteLength(JSON.stringify(bundle))>24576)throw fail(413,'Select fewer notes to fit the 24 KiB context limit.');
  return bundle;
}

function storeBundle(db,bundle) {
  const {id,manifest}=bundle;
  if(db.prepare('SELECT 1 FROM context_bookmarks WHERE id=?').get(id))return {id,project:manifest.project,count:manifest.sources.length};
  if(db.prepare('SELECT count(*) n FROM context_bookmarks').get().n>=512)throw fail(409,'Remove a bookmark to make room.');
  db.prepare('INSERT INTO context_bookmarks VALUES(?,?,?,?)').run(id,manifest.project,new Date().toISOString(),JSON.stringify(manifest));
  const add=db.prepare('INSERT INTO bookmark_sources VALUES(?,?)');
  for(const {source} of manifest.sources)add.run(id,source);
  return {id,project:manifest.project,count:manifest.sources.length};
}

// Every restore, including inference, resolves live originals. The saved manifest has no quotes.
export function restoreBookmark(db,config,uid,project,id){
  if(!isHash(id))throw fail(400,'Invalid context bookmark ID.');
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='context_bookmarks' AND type='table'").get())throw fail(404,'Context bookmark unavailable.');
  const saved=db.prepare('SELECT manifest FROM context_bookmarks WHERE project=? AND id=?').get(project,id);
  if(!saved)throw fail(404,'Context bookmark unavailable in this project.');
  const manifest=JSON.parse(saved.manifest);
  if(hash(manifest)!==id)throw fail(409,'Bookmark integrity check failed.');
  const bundle=makeBundle(db,config,uid,project,manifest.sources.map(s=>s.source));
  if(bundle.id!==id)throw fail(409,'This context has changed. Review the current notes.');
  return bundle;
}

export function handleBookmark(db,config,uid,action,body,transaction){
  if(!body||typeof body.project!=='string'||!body.project.trim()||body.project.length>60)throw fail(400,'Supply the bookmark project.');
  const project=body.project.trim();
  const fields={create:['sources'],list:['offset'],restore:['id'],import:['bundle'],remove:['id']};
  if(!Object.hasOwn(fields,action)||Object.keys(body).some(k=>k!=='project'&&!fields[action].includes(k)))throw fail(400,'Unsupported bookmark request.');
  return transaction(db,()=>{
    if(action==='list'){
      const offset=body.offset??0;
      if(!Number.isSafeInteger(offset)||offset<0||offset>512)throw fail(400,'Invalid bookmark offset.');
      const list=db.prepare(`SELECT b.id,b.created_at,count(s.source) AS count FROM context_bookmarks b
        JOIN bookmark_sources s ON s.id=b.id WHERE b.project=? GROUP BY b.id ORDER BY b.created_at DESC,b.id LIMIT 21 OFFSET ?`).all(project,offset);
      return {project,items:list.slice(0,20),nextOffset:list.length>20?offset+20:null};
    }
    if(action==='create')return storeBundle(db,makeBundle(db,config,uid,project,body.sources));
    if(action==='restore')return restoreBookmark(db,config,uid,project,body.id);
    if(action==='remove'){
      if(!isHash(body.id))throw fail(400,'Invalid context bookmark ID.');
      return {removed:db.prepare('DELETE FROM context_bookmarks WHERE project=? AND id=?').run(project,body.id).changes>0};
    }
    const bundle=body.bundle,manifest=bundle?.manifest;
    if(!isHash(bundle?.id)||manifest?.format!==format||manifest.project!==project||!Array.isArray(manifest.sources))throw fail(400,'Check the file format, project and bookmark digest.');
    // An exported file carries evidence for other clients, never authority to write new facts.
    const live=makeBundle(db,config,uid,project,manifest.sources.map(item=>item?.source));
    if(!isDeepStrictEqual(live,bundle))throw fail(409,'The imported context differs from the approved originals.');
    return storeBundle(db,live);
  });
}
