// Only reviewed host adapters may use the network. Retrieved prose is always data.
import {investigate} from './research-planner.mjs';
import {createHash} from 'node:crypto';
import {openMemory,transaction} from './memory-recall.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure=(status,message)=>Object.assign(new Error(message),{status,code:'research_index'});
function checked(value,max){
  if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x08\x0b-\x1f]/.test(value))throw failure(400,'Supply valid research text within the field limit.');
  return value.trim();
}
function sourceLink(value) {
  let url;
  try{url=new URL(checked(value,2048));}catch{throw failure(400,'A source needs its HTTPS address.');}
  if(url.protocol!=='https:'||url.username||url.password||url.port)throw failure(400,'Use an HTTPS source without credentials or custom ports.');
  url.hash='';return url.href;
}
function withIndex(config,uid,fn){
  const db=openMemory(config.dataDir,uid);
  try{
    db.exec(`CREATE TABLE IF NOT EXISTS research_sources(
      sourceId TEXT PRIMARY KEY,project TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL,
      excerpt TEXT NOT NULL,publishedAt TEXT,capturedAt TEXT NOT NULL,provider TEXT NOT NULL,
      status TEXT DEFAULT 'unverified',reviewedAt TEXT,revision INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS research_cache(key TEXT PRIMARY KEY, expires INTEGER, ids TEXT);
      CREATE TABLE IF NOT EXISTS research_budget(day TEXT PRIMARY KEY,used INTEGER);
      CREATE TABLE IF NOT EXISTS research_reviews(sourceId TEXT,revision INTEGER,status TEXT,reviewedAt TEXT,
        PRIMARY KEY(sourceId,revision));`);
    return fn(db);
  }finally{db.close();}
}
function readSources(db,project,ids){
  const get=db.prepare('SELECT * FROM research_sources WHERE sourceId=? AND project=?');
  return ids.map(id=>get.get(id,project)).filter(s=>s&&s.status!=='retracted');
}
function save(db,project,source,provider){
  const url=sourceLink(source.url),title=checked(source.title,240),excerpt=checked(source.excerpt,2000);
  let publishedAt=null;
  if(source.publishedAt){
    if(typeof source.publishedAt!=='string'||source.publishedAt.length>48||!Number.isFinite(Date.parse(source.publishedAt)))throw failure(400,'Use a valid publication date.');
    publishedAt=new Date(source.publishedAt).toISOString();
  }
  const sourceId=digest([project,url,excerpt,publishedAt]);
  db.prepare('INSERT OR IGNORE INTO research_sources(sourceId,project,title,url,excerpt,publishedAt,capturedAt,provider) VALUES(?,?,?,?,?,?,?,?)')
    .run(sourceId,project,title,url,excerpt,publishedAt,new Date().toISOString(),provider);
  return sourceId;
}
function localSearch(db,project,query,limit,includeRetracted=false){
  const terms=[...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))].slice(0,12);
  const scores=terms.map(()=>"CASE WHEN instr(lower(title||' '||excerpt),?)>0 THEN 1 ELSE 0 END").join('+')||'1';
  return db.prepare(`SELECT *,(${scores}) AS score FROM research_sources
    WHERE project=? AND (? OR status<>'retracted') AND score>0
    ORDER BY score DESC,status='verified' DESC,capturedAt DESC LIMIT ?`).all(...terms,project,includeRetracted?1:0,limit);
}
async function exa(query,limit,key,request){
  const response=await request('https://api.exa.ai/search',{method:'POST',redirect:'error',signal:AbortSignal.timeout(9000),
    headers:{'content-type':'application/json','x-api-key':key},
    body:JSON.stringify({query,numResults:limit,contents:{highlights:true}})});
  if(!response.ok || !response.body){await response.body?.cancel();throw failure(502,'Research service unavailable.');}
  let bytes=0;const chunks=[];
  for await(const part of response.body){bytes+=part.length;if(bytes>512*1024)throw failure(502,'Research response too large.');chunks.push(part);}
  const obj=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!Array.isArray(obj.results))throw failure(502,'Unexpected research response.');
  return obj.results.slice(0,limit).map(hit=>({url:hit?.url,title:hit?.title?.slice?.(0,240),excerpt:hit?.highlights?.find?.(x=>typeof x==='string'&&x.trim())?.slice(0,2000),publishedAt:hit?.publishedDate}));
}

export async function researchSearch(config,uid,body,request=fetch) {
  const {provider='local',limit=5}=body;
  if(!['local','exa'].includes(provider)||!Number.isSafeInteger(limit)||limit<1||limit>8)throw failure(400,'Choose local search or Exa and a limit of one to eight.');
  const project=checked(body.project,60),query=checked(body.query,500);
  const local=reason=>withIndex(config,uid,db=>({provider:'local',reason,results:localSearch(db,project,query,limit),trust:'external_data'}));
  if(provider==='local')return local('offline');
  if(body.authorizeExternal!==true)throw failure(403,'Approve sending this query to Exa.');
  if(!config.exaApiKey)return local('unconfigured');
  const key=digest([provider,project,query,limit]);
  const decision=withIndex(config,uid,db=>transaction(db,()=>{
    const cached=db.prepare('SELECT ids FROM research_cache WHERE key=? AND expires>?').get(key,Date.now());
    if(cached)return {results:readSources(db,project,JSON.parse(cached.ids)),cache:true,provider,trust:'external_data'};
    const day=new Date().toISOString().slice(0,10);
    const budget=db.prepare('INSERT INTO research_budget VALUES(?,1) ON CONFLICT(day) DO UPDATE SET used=used+1 WHERE used<? RETURNING used').get(day,config.exaDailyLimit??10);
    return budget?null:{blocked:true};
  }));
  if(decision?.blocked)return local('daily_limit');
  if(decision)return decision;
  let found;
  try{found=await exa(query,limit,config.exaApiKey,request);}
  catch{return local('service_unavailable');}
  return withIndex(config,uid,db=>transaction(db,()=>{
    const ids=new Set();
    for(const hit of found){
      try{ids.add(save(db,project,hit,provider));}catch(error){if(error.status!==400)throw error;}
    }
    db.prepare('DELETE FROM research_cache WHERE expires<=?').run(Date.now());
    db.prepare('INSERT OR REPLACE INTO research_cache VALUES(?,?,?)').run(key,Date.now()+3600000,JSON.stringify([...ids]));
    return {results:readSources(db,project,[...ids]),provider,cache:false,trust:'external_data'};
  }));
}

function investigateIndex(db,project,body){
  const query=checked(body.query,400);
  // Lazily migrate existing sources in the same transaction as the first search.
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='research_fts'").get()){
    db.exec(`CREATE VIRTUAL TABLE research_fts USING fts5(title,excerpt,content='research_sources',content_rowid='rowid');
      INSERT INTO research_fts(research_fts) VALUES ('rebuild');
      CREATE TRIGGER research_add AFTER INSERT ON research_sources BEGIN
        INSERT INTO research_fts(rowid,title,excerpt) VALUES(new.rowid,new.title,new.excerpt);
      END;
      CREATE TRIGGER research_remove AFTER DELETE ON research_sources BEGIN
        INSERT INTO research_fts(research_fts,rowid,title,excerpt) VALUES('delete',old.rowid,old.title,old.excerpt);
      END;
      CREATE TRIGGER research_edit AFTER UPDATE OF title,excerpt ON research_sources BEGIN
        INSERT INTO research_fts(research_fts,rowid,title,excerpt) VALUES('delete',old.rowid,old.title,old.excerpt);
        INSERT INTO research_fts(rowid,title,excerpt) VALUES(new.rowid,new.title,new.excerpt);
      END;`);
  }
  const match=db.prepare(`SELECT s.* FROM research_fts JOIN research_sources s ON s.rowid=research_fts.rowid
    WHERE research_fts MATCH ? AND s.project=? AND s.status!='retracted' AND (?=0 OR s.status='verified')
    ORDER BY bm25(research_fts,3,1),s.capturedAt DESC LIMIT ?`);
  try{
    return investigate(query,body.mode??'standard',(terms,all,verified,limit)=>
      match.all(terms.map(t=>'"'+t+'"').join(all?' AND ':' OR '),project,Number(verified),limit));
  }catch(e){if(e.code)throw e;throw failure(400,e.message);}
}

export async function researchRoute(req,res,url,config,uid,send,read) {
  if(req.method!=='POST')throw failure(405,'Research requests use POST.');
  const body=await read(req,16000);
  if(!body||typeof body!=='object')throw failure(400,'A research request is required.');
  const project=checked(body.project,60);
  if(url.pathname==='/api/research/search')return send(res,200,await researchSearch(config,uid,body));
  const result=withIndex(config,uid,db=>transaction(db,()=>{
    if(url.pathname==='/api/research/investigate')return investigateIndex(db,project,body);
    if(url.pathname==='/api/research/sources'){
      const id=save(db,project,body,'manual');
      return db.prepare('SELECT * FROM research_sources WHERE sourceId=?').get(id);
    }
    if(url.pathname==='/api/research/list')return {results:localSearch(db,project,'',50,true)};
    if(url.pathname!=='/api/research/review')throw failure(404,'Unknown research operation.');
    if(!['unverified','verified','retracted'].includes(body.status)||!Number.isSafeInteger(body.revision))throw failure(400,'Choose a review status and revision.');
    const now=new Date().toISOString();
    const row=db.prepare(`UPDATE research_sources SET status=?,reviewedAt=?,revision=revision+1
      WHERE project=? AND sourceId=? AND revision=? RETURNING *`).get(body.status,now,project,checked(body.sourceId,64),body.revision);
    if(!row)throw failure(409,'Source unavailable or changed. Refresh the source list.');
    db.prepare('INSERT INTO research_reviews VALUES(?,?,?,?)').run(row.sourceId,row.revision,row.status,now);
    return row;
  }));
  return send(res,200,result);
}
