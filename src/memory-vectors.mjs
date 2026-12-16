import {embedMemoryText} from './evidence-api.js';

const fail=(status,message)=>Object.assign(Error(message),{status});
function value(raw,max,label) {
  if(typeof raw!=='string'||!raw.trim()||raw.length>max||raw.includes('\0')) throw fail(400,'Invalid '+label);
  return raw.trim();
}
const live='EXISTS(SELECT 1 FROM memory_applicable a WHERE a.node_id=n.node_id)';
export function initVectors(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS note_vector_grants(source TEXT PRIMARY KEY REFERENCES notes(node_id),generation INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS note_vectors(source TEXT PRIMARY KEY REFERENCES notes(node_id),space TEXT NOT NULL,dimensions INTEGER NOT NULL,unit BLOB NOT NULL,at TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS discard_source_vector AFTER UPDATE OF text ON notes WHEN length(new.text)=0 BEGIN
      DELETE FROM note_vectors WHERE source=old.node_id;
      UPDATE note_vector_grants SET generation=generation+1 WHERE source=old.node_id;
    END;
    CREATE TRIGGER IF NOT EXISTS discard_corrected_vector AFTER INSERT ON notes WHEN new.supersedes IS NOT NULL BEGIN
      DELETE FROM note_vectors WHERE source=new.supersedes;
      UPDATE note_vector_grants SET generation=generation+1 WHERE source=new.supersedes;
    END;`);
}
function claim(db,source) {
  return db.prepare(`INSERT INTO note_vector_grants(source,generation) VALUES(?,1)
    ON CONFLICT(source) DO UPDATE SET generation=generation+1 RETURNING generation`).get(source).generation;
}
function unit(values) {
  const norm=Math.hypot(...values);
  return Float32Array.from(values,v=>v/norm);
}
export async function indexNote(db,config,body,transaction) {
  const project=value(body?.project,60,'project'),source=value(body?.source,64,'source');
  if(body?.consent!=='index-selected-note') throw fail(400,'Authorize indexing this selected note');
  if(!config.evidenceUrl) throw fail(503,'Configure a private embedding service first');
  const read=db.prepare(`SELECT text FROM notes n WHERE node_id=? AND project=? AND ${live}`);
  // Reserve a generation before releasing the transaction for the network request.
  const {text,generation}=transaction(db,()=>{
    const record=read.get(source,project);
    if(!record) throw fail(404,'Current source unavailable in this project');
    return {text:record.text,generation:claim(db,source)};
  });
  const embedded=await embedMemoryText(config,text,'document'),vector=unit(embedded.vector);
  return transaction(db,()=>{
    if(read.get(source,project)?.text!==text || db.prepare('SELECT generation FROM note_vector_grants WHERE source=?').get(source)?.generation!==generation)
      throw fail(409,'Source or index request changed during encoding');
    if(db.prepare('SELECT count(*) AS n FROM note_vectors WHERE source<>?').get(source).n>=512) throw fail(409,'Local note vector index has reached its 512-source limit');
    db.prepare('INSERT OR REPLACE INTO note_vectors VALUES(?,?,?,?,?)').run(source,embedded.space,embedded.dimensions,Buffer.from(vector.buffer),new Date().toISOString());
    return {source,project,space:JSON.parse(embedded.space),dimensions:embedded.dimensions};
  });
}
export function forgetVector(db,body,transaction) {
  const project=value(body?.project,60,'project'),source=value(body?.source,64,'source');
  return transaction(db,()=>{
    if(!db.prepare('SELECT 1 FROM notes WHERE node_id=? AND project=?').get(source,project)) throw fail(404,'Source unavailable in this project');
    claim(db,source);
    return {source,removed:db.prepare('DELETE FROM note_vectors WHERE source=?').run(source).changes>0};
  });
}
export async function searchVectors(db,config,body,recallNotes) {
  const project=value(body?.project,60,'project'),query=value(body?.query,500,'query');
  const limit=body.limit??3, mode=body.mode??'hybrid',minimum=body.minimum??0.25;
  if(body.consent!=='embed-query' || !['semantic','hybrid'].includes(mode) || !Number.isInteger(limit) || limit<1 || limit>20 || !Number.isFinite(minimum) || minimum < -1 || minimum > 1)
    throw fail(400,'Specify query consent, a valid mode, limit and minimum similarity');
  if(!db.prepare(`SELECT 1 FROM note_vectors v JOIN notes n ON n.node_id=v.source WHERE n.project=? AND ${live} LIMIT 1`).get(project)) return {project,mode,space:null,memories:[]};
  const embedded=await embedMemoryText(config,query,'query'),needle=unit(embedded.vector);
  const rows=db.prepare(`SELECT n.node_id,n.text,n.created_at,n.supersedes,v.unit FROM notes n JOIN note_vectors v ON v.source=n.node_id
    WHERE n.project=? AND v.space=? AND v.dimensions=? AND ${live}`).all(project,embedded.space,needle.length);
  const pool=new Map();
  for(const {unit:bytes,...note} of rows) {
    if(bytes.length!==needle.length*4) continue;
    const vector=new Float32Array(Uint8Array.from(bytes).buffer);
    const similarity=vector.reduce((sum,val,i)=>sum+val*needle[i],0);
    if(Number.isFinite(similarity)) pool.set(note.node_id,{...note,similarity:Math.max(-1,Math.min(1,similarity)),rankScore:0});
  }
  const ranked=[...pool.values()].filter(row=>row.similarity>=minimum).sort((a,b)=>b.similarity-a.similarity||a.node_id.localeCompare(b.node_id));
  if(mode==='hybrid') {
    ranked.forEach((row,i)=>{row.rankScore=1/(61+i);});
    const lexical=recallNotes(db,{query,project},'ranked-three-v1').filter(r=>pool.has(r.node_id));
    lexical.forEach((hit,i)=>{pool.get(hit.node_id).rankScore+=1/(61+i);});
  }
  const memories=(mode==='semantic'?ranked:[...pool.values()].filter(r=>r.rankScore>0).sort((a,b)=>b.rankScore-a.rankScore||b.similarity-a.similarity||a.node_id.localeCompare(b.node_id))).slice(0,limit)
    .map(({rankScore,...row})=>mode==='semantic'?row:{...row,rankScore});
  return {project,mode,space:JSON.parse(embedded.space),memories};
}
