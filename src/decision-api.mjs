// Local routing receipts cannot grant authority to other endpoints.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {openSync, closeSync, fchmodSync, mkdirSync} from 'node:fs';
import path from 'node:path';

const policies = new Set(['private','local','public']);
const actions = new Set(['none','read','write_file','send','execute','purchase']);
const error = (status,message)=>Object.assign(new Error(message),{status,code:'decision_request'});
const reads = new Set(['/tasks count','count my tasks','how many open tasks do i have','how many tasks are open','show my task counts']);

export function decide({text,privacy,action}) {
  if (typeof text!=='string'||!text.trim()||text.length>2000||!policies.has(privacy)||!actions.has(action)) throw error(400,'Provide a bounded question, privacy setting and action.');
  const normalized=text.trim().toLowerCase().replace(/[?.!]$/,'').replace(/\s+/g,' ');
  if (action==='purchase') return {route:'blocked',reason:'Spending is disabled.',backend:'policy'};
  if (!['none','read'].includes(action)) return {route:'review',reason:'This operation requires its own target, prerequisites and approval in the appropriate tool.',backend:'policy'};
  if (reads.has(normalized)) return {route:'task-counts',reason:'The signed-in workspace can answer this exact read locally.',backend:'workspace'};
  if (action==='read') return {route:'review',reason:'Select an authorized source or tool for this read.',backend:'policy'};
  return {route:'chat',reason:'Open Chat for generation. This evaluation does not send your text to a model.',backend:'chat'};
}

function dbAt(config) {
  mkdirSync(config.dataDir,{recursive:true,mode:0o700});
  const filename=path.join(config.dataDir,'decision-receipts.sqlite');
  const fd=openSync(filename,'a',0o600);
  try { fchmodSync(fd,0o600); } finally { closeSync(fd); }
  const db=new DatabaseSync(filename,{timeout:3000});
  db.exec(`PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS decision(
    id TEXT PRIMARY KEY,uid TEXT NOT NULL,privacy TEXT NOT NULL,action TEXT NOT NULL,
    route TEXT NOT NULL,reason TEXT NOT NULL,backend TEXT NOT NULL,at INTEGER NOT NULL,result TEXT);
    CREATE INDEX IF NOT EXISTS decision_user_time ON decision(uid,at DESC);`);
  return db;
}
function publicReceipt(row) {
  const {uid,result,...data}=row;
  return {...data,execution:result?'completed local read':'not executed',...(result?{counts:JSON.parse(result)}:{})};
}
export async function decisionApi(req,res,url,config,uid,send,read,store,inferenceStatus) {
  const route=url.pathname;
  if (req.method==='GET'&&route==='/api/decide/status')return send(res,200,{inference:await inferenceStatus(config),deterministicActions:['task-counts']});
  const db=dbAt(config);
  try{
    if (req.method==='GET'&&route==='/api/decide/receipts'){
      const limit=Number(url.searchParams.get('limit')??10);
      if(!Number.isSafeInteger(limit)||limit<1||limit>40)throw error(400,'Use a receipt limit between 1 and 40.');
      return send(res,200,{items:db.prepare('SELECT * FROM decision WHERE uid=? ORDER BY at DESC,rowid DESC LIMIT ?').all(uid,limit).map(publicReceipt)});
    }
    if(req.method==='POST'&&route==='/api/decide/route'){
      const body=await read(req);
      if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['privacy','action','text'].includes(k)))throw error(400,'Unexpected decision input.');
      const result=decide(body),id=randomUUID();
      db.exec('BEGIN IMMEDIATE');
      try{
        db.prepare('INSERT INTO decision VALUES(?,?,?,?,?,?,?,?,NULL)').run(id,uid,body.privacy,body.action,result.route,result.reason,result.backend,Date.now());
        db.prepare('DELETE FROM decision WHERE uid=? AND id NOT IN (SELECT id FROM decision WHERE uid=? ORDER BY at DESC,rowid DESC LIMIT 250)').run(uid,uid);
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
      return send(res,200,publicReceipt(db.prepare('SELECT * FROM decision WHERE uid=? AND id=?').get(uid,id)));
    }
    const match=route.match(/^\/api\/decide\/receipts\/([a-f0-9-]{36})\/read$/);
    if(req.method==='POST'&&match){
      const data=await read(req);
      if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).length)throw error(400,'The recorded target cannot be changed.');
      const row=db.prepare('SELECT * FROM decision WHERE uid=? AND id=?').get(uid,match[1]);
      if(!row)throw error(404,'Unknown receipt.');
      if(row.route!=='task-counts'||!['none','read'].includes(row.action))throw error(403,'This receipt does not support a local read.');
      if(!row.result){
        if(Date.now()-row.at>300000)throw error(409,'This read request expired. Evaluate it again.');
        const {workspace}=await store.getWorkspace(uid);
        const done=workspace.tasks.filter(t=>t.done).length;
        const result={open:workspace.tasks.length-done,completed:done,total:workspace.tasks.length};
        db.prepare('UPDATE decision SET result=? WHERE uid=? AND id=? AND result IS NULL').run(JSON.stringify(result),uid,row.id);
      }
      return send(res,200,publicReceipt(db.prepare('SELECT * FROM decision WHERE uid=? AND id=?').get(uid,row.id)));
    }
    throw error(404,'Unknown decision endpoint.');
  }finally{db.close();}
}
