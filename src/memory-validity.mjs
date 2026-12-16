// Valid time belongs to the fact. Recorded time belongs to the host and is append-only.
const invalid = (status,message) => Object.assign(new Error(message),{status});
function timestamp(value,field) {
  if (typeof value!=='string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString()!==value.replace(/(T\d\d:\d\d:\d\d)Z$/,'$1.000Z')) {
    throw invalid(400,'Use a UTC timestamp for '+field+', such as 2026-12-01T00:00:00Z.');
  }
  return new Date(value).toISOString();
}

export function initValidity(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS memory_validity (
      source TEXT NOT NULL REFERENCES notes(node_id), revision INTEGER NOT NULL, recorded_at TEXT NOT NULL,
      valid_from TEXT, valid_until TEXT, state TEXT NOT NULL CHECK(state IN ('accepted','conflict')),
      PRIMARY KEY(source,revision));
    CREATE VIEW IF NOT EXISTS memory_applicable AS SELECT n.node_id FROM notes n
      LEFT JOIN memory_validity v ON v.source=n.node_id AND v.revision=(SELECT max(revision) FROM memory_validity WHERE source=n.node_id)
      WHERE length(n.text)>0 AND NOT EXISTS (SELECT 1 FROM notes newer WHERE newer.supersedes=n.node_id)
      AND (v.source IS NULL OR (v.state='accepted'
        AND (v.valid_from IS NULL OR v.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        AND (v.valid_until IS NULL OR v.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now'))));
    CREATE TRIGGER IF NOT EXISTS purge_source_validity AFTER UPDATE OF text ON notes WHEN new.text=''
      BEGIN DELETE FROM memory_validity WHERE source=new.node_id; END;`);
}

export function currentNoteClause(db,alias='n') {
  // Older read-only Chat stores are migrated only when the owner opens Memory.
  const available=db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='memory_applicable'").get();
  if(!['n','cited'].includes(alias))throw invalid(400,'Invalid memory source alias.');
  return available ? `EXISTS(SELECT 1 FROM memory_applicable eligible WHERE eligible.node_id=${alias}.node_id)`
    : `length(${alias}.text)>0 AND NOT EXISTS(SELECT 1 FROM notes newer WHERE newer.supersedes=${alias}.node_id)`;
}

function timing(row,when){
  if(row.state==='conflict')return 'conflict';
  if(row.valid_from&&row.valid_from>when)return 'scheduled';
  if(row.valid_until&&row.valid_until<=when)return 'expired';
  return 'current';
}

export function noteValidity(db,note) {
  const row=db.prepare('SELECT revision,recorded_at,valid_from,valid_until,state FROM memory_validity WHERE source=? ORDER BY revision DESC LIMIT 1').get(note.node_id)
    ?? {revision:0,recorded_at:note.created_at,valid_from:null,valid_until:null,state:'accepted'};
  return {...row,status:timing(row,new Date().toISOString())};
}

// Called inside the writer's existing transaction. Event timestamps are supplied by the host.
export function saveValidity(db,note,input,recorded_at=new Date().toISOString()) {
  const previous=noteValidity(db,note);
  if(previous.revision!==input.expectedRevision)throw invalid(409,'This note changed. Reload its validity before editing.');
  const valid_from=input.valid_from==null?null:timestamp(input.valid_from,'valid_from');
  const valid_until=input.valid_until==null?null:timestamp(input.valid_until,'valid_until');
  if(valid_from&&valid_until&&valid_until<=valid_from)throw invalid(400,'The end must follow the start.');
  if(!['accepted','conflict'].includes(input.state))throw invalid(400,'Select accepted or conflict.');
  db.prepare('INSERT INTO memory_validity(source,revision,recorded_at,valid_from,valid_until,state) VALUES(?,?,?,?,?,?)')
    .run(note.node_id,previous.revision+1,recorded_at,valid_from,valid_until,input.state);
  return noteValidity(db,note);
}

function requireForm(input,keys) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k))||
     typeof input.project!=='string'||!input.project.trim()||input.project.length>60)throw invalid(400,'Provide a project and supported validity fields.');
}

export function reviseValidity(db,input,transaction) {
  requireForm(input,['project','source','expectedRevision','valid_from','valid_until','state']);
  if(typeof input.source!=='string'||input.source.length>64||!Number.isSafeInteger(input.expectedRevision)
    ||!Object.hasOwn(input,'valid_from')||!Object.hasOwn(input,'valid_until'))throw invalid(400,'Supply a source, revision and both validity boundaries.');
  return transaction(db,()=>{
    const note=db.prepare(`SELECT node_id,created_at FROM notes n WHERE project=? AND node_id=? AND length(text)>0
      AND NOT EXISTS(SELECT 1 FROM notes newer WHERE newer.supersedes=n.node_id)`).get(input.project,input.source);
    if(!note)throw invalid(404,'The current note is unavailable in this project.');
    return saveValidity(db,note,input);
  });
}

export function validityReport(db,input) {
  requireForm(input,['project','recordedAt','validAt','source','offset']);
  const now=new Date().toISOString();
  const recordedAt=input.recordedAt===undefined?now:timestamp(input.recordedAt,'recordedAt');
  const validAt=input.validAt===undefined?now:timestamp(input.validAt,'validAt');
  const offset=input.offset??0;
  if(!Number.isSafeInteger(offset)||offset<0||offset>10000||recordedAt>now||
    (input.source!==undefined&&(typeof input.source!=='string'||input.source.length>64)))throw invalid(400,'Check the record cutoff, source and cursor.');
  const source=input.source??null;
  // The historical view is for owner inspection. A redacted record is never reconstructed.
  const rows=db.prepare(`SELECT n.node_id AS source,n.created_at,n.text,coalesce(v.revision,0) AS revision,
      coalesce(v.recorded_at,n.created_at) AS recorded_at,v.valid_from,v.valid_until,coalesce(v.state,'accepted') AS state
    FROM notes n LEFT JOIN memory_validity v ON v.source=n.node_id AND v.revision=
      (SELECT max(revision) FROM memory_validity WHERE source=n.node_id AND recorded_at<=?)
    WHERE n.project=? AND n.created_at<=? AND n.text<>'' AND (? IS NULL OR n.node_id=?)
      AND NOT EXISTS (SELECT 1 FROM notes x WHERE x.supersedes=n.node_id AND x.created_at<=?)
    ORDER BY n.seq DESC LIMIT 21 OFFSET ?`).all(recordedAt,input.project,recordedAt,source,source,recordedAt,offset);
  return {project:input.project,recordedAt,validAt,items:rows.slice(0,20).map(row=>({...row,status:timing(row,validAt)})),
    nextOffset:rows.length>20?offset+20:null};
}
