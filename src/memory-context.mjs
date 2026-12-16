// Thin, source-backed projections of the local history. A caller names a project and an application.
const invalid=message=>Object.assign(Error(message),{status:400});
function name(value,max,label) {
  if(typeof value!=='string' || !value.trim() || value.trim().length>max || /[\u0000-\u001f]/.test(value)) throw invalid('Invalid '+label);
  return value.trim();
}
function scope(input) {
  return [name(input.project,60,'project'),name(input.app,64,'app'),name(input.scope,80,'context scope')];
}
export function initContext(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS context_events(
    revision INTEGER PRIMARY KEY,project TEXT NOT NULL,app TEXT NOT NULL,scope TEXT NOT NULL,kind TEXT NOT NULL,
    slot TEXT NOT NULL,source TEXT NOT NULL REFERENCES notes(node_id),state TEXT NOT NULL,confidence REAL,
    previous_revision INTEGER,at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS context_slots ON context_events(project,app,scope,kind,slot,revision DESC);`);
}
export function bindContext(db,input,transaction) {
  const [project,app,part]=scope(input);
  const kind=input.kind,slot=name(input.slot,64,'slot'),source=name(input.source,64,'source');
  const preference=kind==='preference';
  if(!preference && kind!=='task') throw invalid('Choose preference or task');
  if(!(preference?['active','withdrawn']:['open','done','cancelled']).includes(input.state)) throw invalid('Invalid working state');
  if(preference && (!Number.isFinite(input.confidence) || input.confidence<0 || input.confidence>1)) throw invalid('Provide preference confidence between zero and one');
  if(!preference && input.confidence!==undefined) throw invalid('Confidence applies to preference evidence');
  return transaction(db,()=>{
    if(!db.prepare('SELECT 1 FROM notes n WHERE n.node_id=? AND n.project=? AND EXISTS(SELECT 1 FROM memory_applicable x WHERE x.node_id=n.node_id)').get(source,project)) throw invalid('Source unavailable in this project');
    const previous=db.prepare('SELECT revision FROM context_events WHERE project=? AND app=? AND scope=? AND kind=? AND slot=? ORDER BY revision DESC LIMIT 1').get(project,app,part,kind,slot)?.revision??null;
    if((input.previousRevision??null)!==previous) throw Object.assign(Error('The slot changed. Read its latest revision before overriding it.'),{status:409});
    const at=new Date().toISOString();
    const saved=db.prepare('INSERT INTO context_events(project,app,scope,kind,slot,source,state,confidence,previous_revision,at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(project,app,part,kind,slot,source,input.state,preference?input.confidence:null,previous,at);
    return {revision:Number(saved.lastInsertRowid),previousRevision:previous,source,at};
  });
}
export function readContext(db,input) {
  const [project,app,part]=scope(input), kind=input.kind;
  if(kind!=='preference' && kind!=='task') throw invalid('Choose preference or task');
  const limit=input.limit??20;
  if(!Number.isSafeInteger(limit)||limit<1||limit>50) throw invalid('Limit must be 1 to 50');
  const slot=input.slot===undefined ? null : name(input.slot,64,'slot');
  // Query the latest event first, including closed, superseded and redacted sources. Earlier decisions never resurface.
  const rows=db.prepare(`WITH heads AS (SELECT slot,max(revision) AS last FROM context_events
    WHERE project=? AND app=? AND scope=? AND kind=? AND (? IS NULL OR slot=?) GROUP BY slot)
    SELECT e.slot,e.state,e.revision,e.previous_revision,e.at,e.confidence,e.source,n.created_at AS source_at,n.text,
      NOT EXISTS(SELECT 1 FROM memory_applicable live WHERE live.node_id=n.node_id) AS superseded
    FROM heads h JOIN context_events e ON e.revision=h.last JOIN notes n ON n.node_id=e.source
    WHERE (? IS NOT NULL OR (e.state IN ('active','open') AND EXISTS(SELECT 1 FROM memory_applicable live WHERE live.node_id=n.node_id)))
    ORDER BY e.revision DESC LIMIT ?`).all(project,app,part,kind,slot,slot,slot,limit);
  return rows.map(({text,superseded,...r})=>({...r,available:!!text&&!superseded&&['active','open'].includes(r.state),
    ...(text&&!superseded&&['active','open'].includes(r.state)?{text}: {})}));
}

export function contextHistory(db,input) {
  const [project,app,part]=scope(input);
  const after=input.after??0, limit=input.limit??20;
  if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>50) throw invalid('Invalid history cursor or limit');
  const events=db.prepare(`SELECT e.revision,e.kind,e.slot,e.source,e.state,e.confidence,e.previous_revision,e.at,n.created_at AS source_at,n.text
    FROM context_events e JOIN notes n ON e.source=n.node_id
    WHERE e.project=? AND e.app=? AND e.scope=? AND e.revision>? ORDER BY e.revision LIMIT ?`).all(project,app,part,after,limit+1);
  const rows=events.slice(0,limit).map(({text,...e})=>({...e,redacted:!text,...(text?{text}: {})}));
  return {events:rows,next:events.length>limit ? rows.at(-1).revision : null};
}
