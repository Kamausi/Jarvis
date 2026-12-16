import {SessionHandoff} from './session-handoff.mjs';
import {DatabaseSync} from 'node:sqlite';
import {chmodSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const fail = (status,message)=>Object.assign(new Error(message),{status,code:'session_request'});
const DEFAULT_CONTEXT_BYTES = 12*1024;
const DEFAULT_HOST_BYTES = 128*1024;
export function conversationBudgets(env={}, overrides={}) {
  const read=(input, fallback, maximum)=>{
    const value=input===undefined ? fallback : Number(input);
    if(!Number.isSafeInteger(value)||value<1024||value>maximum)throw Error('Conversation host byte budgets must be positive integers within their documented bounds.');
    return value;
  };
  return {
    contextBytes:read(overrides.sessionContextBytes??env.JARVIS_SESSION_CONTEXT_BYTES,DEFAULT_CONTEXT_BYTES,64*1024),
    hostBytes:read(overrides.sessionHostBytes??env.JARVIS_SESSION_HOST_BYTES,DEFAULT_HOST_BYTES,4*1024*1024),
    maxTurnsPerSession:100,maxSessionsPerUser:32,maxActiveTurns:4
  };
}
const LEASE_MS = 45_000;
const idPattern=/^[A-Za-z0-9_-]{12,96}$/;
const linked = new WeakMap();

function boundedContext(db,uid,session,budget) {
  const rows=db.prepare("SELECT prompt,reply FROM host_turn WHERE uid=? AND session=? AND state='completed' ORDER BY seq DESC LIMIT 12").all(uid,session);
  const messages=[];let bytes=0;
  for(const row of rows){
    // All four adapters accept these whole pairs without trimming or shortening the reported history.
    const prompt=row.prompt.trim(),reply=row.reply.trim();
    if(reply.length>4000)break;
    const size=Buffer.byteLength(prompt)+Buffer.byteLength(reply);
    if(bytes+size>budget)break;
    bytes+=size;messages.unshift({role:'user',content:prompt},{role:'assistant',content:reply});
  }
  return {messages,bytes};
}
function viewTurn(row){
  const usage=row.usage?JSON.parse(row.usage):null;
  return {seq:row.seq,id:row.id,prompt:row.prompt,reply:row.reply,state:row.state,createdAt:row.at,
    error:row.error,contextBytes:row.context_bytes,usage,
    cache:{replayedTextBytes:row.context_bytes,reportedCachedPromptTokens:usage?.cachedPromptTokens??null}};
}
function summary(row) {return {id:row.id,title:row.title,state:row.state,updatedAt:row.updated};}
function txn(db,fn) {db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}
function object(value,keys) {
  if(!value||Array.isArray(value)||typeof value!=='object'||Object.keys(value).some(x=>!keys.includes(x)))throw fail(400,'Unexpected session input.');
}

export class ConversationHost {
  constructor(config,generate){
    this.config=config;this.budgets=config.conversationBudgets||conversationBudgets();this.generate=generate;this.running=new Map();this.closed=false;
    mkdirSync(config.dataDir,{recursive:true,mode:0o700});
    const filename=path.join(config.dataDir,'conversation-host.sqlite');
    this.db=new DatabaseSync(filename);chmodSync(filename,0o600);
    this.db.exec(`PRAGMA busy_timeout=3000;PRAGMA foreign_keys=ON;PRAGMA secure_delete=ON;PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS hosted(uid TEXT,id TEXT,title TEXT,state TEXT,updated INTEGER,PRIMARY KEY(uid,id));
      CREATE TABLE IF NOT EXISTS host_turn(uid TEXT,session TEXT,id TEXT,seq INTEGER,prompt TEXT,state TEXT,
      reply TEXT,error TEXT,at INTEGER,owner TEXT,lease INTEGER,context_bytes INTEGER,usage TEXT,
      PRIMARY KEY(uid,session,id),UNIQUE(uid,session,seq),FOREIGN KEY(uid,session) REFERENCES hosted(uid,id) ON DELETE CASCADE);
      CREATE UNIQUE INDEX IF NOT EXISTS host_running ON host_turn(uid,session) WHERE state='running';`);
    txn(this.db,()=>{
      if(!this.db.prepare('PRAGMA table_info(host_turn)').all().some(col=>col.name==='reserved_bytes')){
        this.db.exec('ALTER TABLE host_turn ADD COLUMN reserved_bytes INTEGER NOT NULL DEFAULT 0');
        this.db.exec("UPDATE host_turn SET reserved_bytes=context_bytes+length(CAST(prompt AS BLOB)) WHERE state='running'");
      }
    });
    this.handoff=new SessionHandoff(config,this.db);
  }
  changeHandoff(uid,id,action,body){
    this.recover();
    object(body,action==='handoff'?['target','allowLan']:['ticketId']);
    return txn(this.db,()=>{
      const session=this.require(uid,id);
      if(session.state!=='active' || this.db.prepare("SELECT 1 FROM host_turn WHERE uid=? AND session=? AND state='running'").get(uid,id))
        throw fail(409,'Resume this conversation and wait for the active turn before changing its model.');
      const history=boundedContext(this.db,uid,id,this.budgets.contextBytes);
      return action==='handoff'?this.handoff.prepare(uid,id,body,history.messages):this.handoff.apply(uid,id,body.ticketId,history.messages);
    });
  }
  recover(){
    this.db.prepare("UPDATE host_turn SET state='interrupted',error='Host stopped during generation.',owner=NULL,lease=NULL WHERE state='running' AND (lease IS NULL OR lease<=?)").run(Date.now());
  }
  require(uid,id){
    const r=this.db.prepare('SELECT * FROM hosted WHERE uid=? AND id=?').get(uid,id);
    if(!r)throw fail(404,'Unknown hosted conversation.');return r;
  }
  open(uid,body){
    object(body,['id','title']);
    if(typeof body.id!=='string'||!idPattern.test(body.id)||typeof body.title!=='string'||!body.title.trim()||body.title.length>90)throw fail(400,'Provide a request ID and a title up to 90 characters.');
    return txn(this.db,()=>{
      const title=body.title.trim(),old=this.db.prepare('SELECT * FROM hosted WHERE uid=? AND id=?').get(uid,body.id);
      if(old){if(old.title!==title)throw fail(409,'This ID already identifies a different conversation.');return summary(old);}
      if(this.db.prepare('SELECT count(*) n FROM hosted WHERE uid=?').get(uid).n>=32)throw fail(409,'The host retains up to 32 conversations per user. Remove a finished session first.');
      this.db.prepare("INSERT INTO hosted VALUES (?,?,?,'active',?)").run(uid,body.id,title,Date.now());return summary(this.require(uid,body.id));
    });
  }
  list(uid){this.recover();return this.db.prepare('SELECT * FROM hosted WHERE uid=? ORDER BY updated DESC LIMIT 32').all(uid).map(summary);}
  read(uid,id,after){
    this.recover();const meta=summary(this.require(uid,id));
    if(!Number.isSafeInteger(after)||after<0)throw fail(400,'Invalid turn cursor.');
    const turns=this.db.prepare('SELECT * FROM host_turn WHERE uid=? AND session=? AND seq>? ORDER BY seq LIMIT 100').all(uid,id,after).map(viewTurn);
    return {session:meta,turns,budgets:this.budgets,handoff:this.handoff.inspect(uid,id)};
  }
  setState(uid,id,desired){
    if(!['active','suspended','removed'].includes(desired))throw fail(400,'Unknown conversation state.');
    this.recover();
    return txn(this.db,()=>{
      this.require(uid,id);
      if(this.db.prepare("SELECT 1 FROM host_turn WHERE uid=? AND session=? AND state='running'").get(uid,id))throw fail(409,'Wait for the active turn to finish.');
      if(desired==='removed'){this.db.prepare('DELETE FROM hosted WHERE uid=? AND id=?').run(uid,id);return {removed:true};}
      this.db.prepare('UPDATE session_handoff SET ticket=NULL WHERE uid=? AND session=?').run(uid,id);
      this.db.prepare('UPDATE hosted SET state=?,updated=? WHERE uid=? AND id=?').run(desired,Date.now(),uid,id);
      return summary(this.require(uid,id));
    });
  }
  start(uid,id,body,retry=false) {
    this.recover();object(body,retry?['id']:['id','message']);
    if(typeof body.id!=='string'||!idPattern.test(body.id))throw fail(400,'Use a stable turn ID.');
    if(!retry && (typeof body.message!=='string'||!body.message.trim()||body.message.length>4000))throw fail(400,'Provide 1 to 4,000 characters.');
    const db=this.db,owner=randomUUID(),now=Date.now();
    let submission;
    const receipt=txn(db,()=>{
      const session=this.require(uid,id),prior=db.prepare('SELECT * FROM host_turn WHERE uid=? AND session=? AND id=?').get(uid,id,body.id);
      if(prior&&!retry){if(prior.prompt!==body.message.trim())throw fail(409,'Turn ID refers to different input.');return viewTurn(prior);}
      if(retry&&(!prior||!['interrupted','failed'].includes(prior.state)))throw fail(409,'Only a failed or interrupted turn can be retried.');
      if(session.state!=='active')throw fail(409,'Resume the conversation first.');
      const recent=db.prepare('SELECT MAX(seq) last FROM host_turn WHERE uid=? AND session=?').get(uid,id).last||0;
      if(retry&&recent!==prior.seq)throw fail(409,'A later turn already exists. Start a new turn.');
      if(!retry&&recent>=100)throw fail(409,'This session has 100 turns. Start a new session.');
      if(db.prepare("SELECT 1 FROM host_turn WHERE uid=? AND session=? AND state='running'").get(uid,id) ||
        db.prepare("SELECT count(*) n FROM host_turn WHERE state='running'").get().n>=4)throw fail(429,'The host is busy. Try again after the current turn finishes.');
      const prompt=retry?prior.prompt:body.message.trim(), promptBytes=Buffer.byteLength(prompt);
      if(promptBytes>this.budgets.hostBytes)throw fail(413,'This turn exceeds the configured host text budget.');
      const active=db.prepare("SELECT COALESCE(SUM(reserved_bytes),0) bytes FROM host_turn WHERE state='running'").get().bytes;
      const available=this.budgets.hostBytes-active-promptBytes;
      if(available<0)throw fail(429,'Other active turns have reserved the host text budget. Try again shortly.');
      const context=boundedContext(db,uid,id,Math.min(this.budgets.contextBytes,available));
      const generation=this.handoff.generation(uid,id,context.messages);
      db.prepare('UPDATE session_handoff SET ticket=NULL WHERE uid=? AND session=?').run(uid,id);
      const reserved=promptBytes+context.bytes;
      if(retry) db.prepare("UPDATE host_turn SET state='running',owner=?,lease=?,error=NULL,context_bytes=?,reserved_bytes=? WHERE uid=? AND session=? AND id=?").run(owner,now+LEASE_MS,context.bytes,reserved,uid,id,body.id);
      else db.prepare("INSERT INTO host_turn(uid,session,id,seq,prompt,state,at,owner,lease,context_bytes,reserved_bytes) VALUES (?,?,?,?,?,'running',?,?,?,?,?)")
        .run(uid,id,body.id,recent+1,prompt,now,owner,now+LEASE_MS,context.bytes,reserved);
      db.prepare('UPDATE hosted SET updated=? WHERE uid=? AND id=?').run(now,uid,id);
      submission={uid,id,turnId:body.id,owner,prompt,messages:context.messages,generation};
      return viewTurn(db.prepare('SELECT * FROM host_turn WHERE uid=? AND session=? AND id=?').get(uid,id,body.id));
    });
    if(submission){
      const ctl=new AbortController();this.running.set(owner,ctl);
      void this.finish(submission,ctl).catch(()=>{}).finally(()=>this.running.delete(owner));
    }
    return receipt;
  }
  async finish({uid,id,turnId,owner,prompt,messages,generation},ctl){
    const heartbeat=setInterval(()=>{
      if(this.closed)return;
      try{if(!this.db.prepare("UPDATE host_turn SET lease=? WHERE owner=? AND state='running' AND lease>?").run(Date.now()+LEASE_MS,owner,Date.now()).changes)ctl.abort();}catch{ctl.abort();}
    },10000);heartbeat.unref();
    let reply=null,error=null,usage=null;
    try{
      const value=await this.generate(generation.config,{message:prompt,messages,generate:true,maxTokens:512},{signal:ctl.signal,onDelta:()=>{},...generation.options});
      if(typeof value.reply!=='string'||!value.reply.trim()||Buffer.byteLength(value.reply)>64*1024)throw fail(502,'Reply exceeded the host budget.');
      reply=value.reply;
      const metrics=value.usage??{},handoff=this.handoff.record(generation,metrics,messages,prompt,reply);
      usage=JSON.stringify(handoff?{...metrics,handoff}:metrics);
    }catch(e){error=String(e.code||'generation_unavailable').slice(0,96);}
    finally{clearInterval(heartbeat);}
    if(this.closed)return;
    txn(this.db,()=>{
      this.recover();
      const done=this.db.prepare("UPDATE host_turn SET state=?,reply=?,usage=?,error=?,owner=NULL,lease=NULL WHERE uid=? AND session=? AND id=? AND owner=? AND state='running'")
        .run(error?'failed':'completed',reply,usage,error,uid,id,turnId,owner);
      if(done.changes)this.db.prepare('UPDATE hosted SET updated=? WHERE uid=? AND id=?').run(Date.now(),uid,id);
    });
  }
  close(){
    if(this.closed)return;this.closed=true;
    for(const [owner,ctl] of this.running){
      ctl.abort();
      this.db.prepare("UPDATE host_turn SET state='interrupted',error='Generation stopped at host shutdown.',owner=NULL,lease=NULL WHERE owner=? AND state='running'").run(owner);
    }
    this.db.close();
  }
}
export function closeConversationHost(config){linked.get(config)?.close();linked.delete(config);}
export async function conversationRoute(req,res,url,config,uid,send,read,generate){
  let host=linked.get(config);if(!host){host=new ConversationHost(config,generate);linked.set(config,host);}
  const match=url.pathname.match(/^\/api\/sessions(?:\/([a-zA-Z0-9_-]{12,96})(?:\/(turns|retry|suspend|resume|handoff|handoff-apply))?)?$/);
  if(!match)throw fail(404,'Unknown session endpoint.');
  const [,id,action]=match;
  if(req.method==='GET'&&!action)return send(res,200,id?host.read(uid,id,Number(url.searchParams.get('after')??0)):{items:host.list(uid),budgets:host.budgets});
  if(req.method==='POST'){
    const body=await read(req);
    if(!id)return send(res,200,host.open(uid,body));
    if(action==='handoff'||action==='handoff-apply')return send(res,200,host.changeHandoff(uid,id,action,body));
    if(action==='turns'||action==='retry')return send(res,202,host.start(uid,id,body,action==='retry'));
    if(action==='suspend'||action==='resume'){object(body,[]);return send(res,200,host.setState(uid,id,action==='suspend'?'suspended':'active'));}
  }
  if(req.method==='DELETE'&&id&&!action)return send(res,200,host.setState(uid,id,'removed'));
  throw fail(405,'Unsupported hosted conversation operation.');
}
