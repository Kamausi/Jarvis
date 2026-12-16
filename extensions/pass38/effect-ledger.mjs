// One immutable operation identity follows a write through approval, dispatch and reconciliation.
import {DatabaseSync} from 'node:sqlite';
import {chmodSync,mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {contractFingerprint,digest} from '../../src/workflow-contract.mjs';
import {policyForTool,sanitizeToolResult} from './gateway-core.mjs';

const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status});};
export const validRequest=id=>typeof id==='string' && /^[a-zA-Z0-9_-]{12,96}$/.test(id);
const legacy={AUTHORIZED:'pending',PENDING:'pending',IN_FLIGHT:'dispatching',COMMITTED:'confirmed',
 UNCERTAIN:'uncertain',FAILED:'failed',ESCALATED:'uncertain'};
function keySchema(tool,key) {
 if(tool?.inputSchema?.properties?.[key]?.type!=='string')fail('Configured effect key must be an advertised string argument.');
}
function live(pid){
 if(!pid)return false;
 try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}
}
function contract({connection,tool,tools,args}){
 const rule=connection.effectContracts?.find(r=>r.tool===tool.name);
 let reader=null;
 if(rule){
  if(Object.hasOwn(args,rule.keyArgument))fail('The gateway owns the operation key.',400);
  keySchema(tool,rule.keyArgument);
  if(rule.receiptTool){
   reader=tools.find(t=>t.name===rule.receiptTool);
   if(!reader||policyForTool(reader,connection.allowReadOnlyTools)!=='read')fail('Effect receipt lookup must be a currently allowlisted read.');
   keySchema(reader,rule.keyArgument);
  }
 }
 const spec=digest({contract:contractFingerprint(connection,tool),credential:connection.tokenEnv?digest(process.env[connection.tokenEnv]??null):null,
  args,rule:rule??null,reader:reader?contractFingerprint(connection,reader):null});
 return {rule,reader,spec};
}

export class EffectLedger {
 constructor(filename=':memory:'){
  if(filename!==':memory:')mkdirSync(dirname(filename),{recursive:true,mode:0o700});
  this.db=new DatabaseSync(filename,{timeout:3000});
  if(filename!==':memory:')chmodSync(filename,0o600);
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
   CREATE TABLE IF NOT EXISTS effects(id TEXT PRIMARY KEY, spec TEXT NOT NULL, operation TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL, attempts INTEGER NOT NULL, started INTEGER NOT NULL, result TEXT);
   CREATE TABLE IF NOT EXISTS effect_phases(id TEXT PRIMARY KEY, phase TEXT NOT NULL, owner INTEGER);
   CREATE TABLE IF NOT EXISTS effect_events(sequence INTEGER PRIMARY KEY, id TEXT NOT NULL, phase TEXT NOT NULL,
    at INTEGER NOT NULL, reason TEXT NOT NULL, attempt INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS gateway_calls(sequence INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL,
    server TEXT NOT NULL,tool TEXT NOT NULL,started INTEGER NOT NULL,finished INTEGER,argumentsHash TEXT NOT NULL,
    resultHash TEXT,outcome TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS effect_trace ON effect_events(id,sequence);`);
  this.atomic(()=>{
   // Upgrade old receipts conservatively. An interrupted send may already have changed external state.
   for(const row of this.db.prepare('SELECT e.id,e.state FROM effects e LEFT JOIN effect_phases p ON p.id=e.id WHERE p.id IS NULL').all()){
    this.db.prepare("INSERT INTO effect_phases VALUES(?,'UNCERTAIN',NULL)").run(row.id);
    this.phase(row.id,row.state==='confirmed'?'COMMITTED':'UNCERTAIN','legacy_receipt');
   }
   for(const row of this.db.prepare('SELECT * FROM effect_phases WHERE owner IS NOT NULL').all()){
    if(!live(row.owner))this.recover(row.id,row.phase);
   }
  });
 }
 atomic(fn){
  this.db.exec('BEGIN IMMEDIATE');
  try{const value=fn();this.db.exec('COMMIT');return value;}
  catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 close(){this.db.close();}
 load(id){return this.db.prepare('SELECT e.*,p.phase,p.owner FROM effects e JOIN effect_phases p ON e.id=p.id WHERE e.id=?').get(id);}
 phase(id,phase,reason){
  this.db.prepare('UPDATE effects SET state=? WHERE id=?').run(legacy[phase],id);
  this.db.prepare('UPDATE effect_phases SET phase=? WHERE id=?').run(phase,id);
  this.db.prepare('INSERT INTO effect_events(id,phase,at,reason,attempt) SELECT id,?,?,?,attempts FROM effects WHERE id=?').run(phase,Date.now(),reason,id);
 }
 recover(id,phase){
  if(phase==='IN_FLIGHT')this.phase(id,'UNCERTAIN','worker_lost');
  if(phase==='PENDING'||phase==='AUTHORIZED')this.phase(id,this.load(id).attempts?'UNCERTAIN':'FAILED','interrupted_before_dispatch');
  this.db.prepare('UPDATE effect_phases SET owner=NULL WHERE id=?').run(id);
 }
 // Each actual MCP invocation gets a local record before I/O. An interrupted call keeps its open outcome.
 instrument(adapter,scope){
  return {
   inspect:id=>adapter.inspect(id),
   close:()=>adapter.close?.(),
   execute:async(server,tool,args)=>{
    const name=typeof tool==='string'&&/^[a-zA-Z0-9_.:/-]{1,120}$/.test(tool)?tool:'unclassified';
    const entry=this.db.prepare("INSERT INTO gateway_calls(scope,server,tool,started,argumentsHash,outcome) VALUES(?,?,?,?,?,'unresolved')")
     .run(scope,server,name,Date.now(),digest(args));
    if(entry.lastInsertRowid%128===0)this.db.prepare('DELETE FROM gateway_calls WHERE sequence<=?').run(entry.lastInsertRowid-4096);
    let outcome='transport_error',resultHash=null;
    try{
     const reply=await adapter.execute(server,tool,args);
     outcome=reply?.isError?'tool_error':'returned';
     resultHash=digest(sanitizeToolResult(reply));
     return reply;
    }finally{
     this.db.prepare('UPDATE gateway_calls SET finished=?,outcome=?,resultHash=? WHERE sequence=?')
      .run(Date.now(),outcome,resultHash,entry.lastInsertRowid);
    }
   }
  };
 }
 recentCalls(before){
  if(!Number.isSafeInteger(before)||before<1)fail('Invalid call cursor.',400);
  return this.db.prepare('SELECT * FROM gateway_calls WHERE sequence < ? ORDER BY sequence DESC LIMIT 100').all(before);
 }
 history(id){
  return this.db.prepare('SELECT sequence,phase,at,reason,attempt FROM effect_events WHERE id=? ORDER BY sequence').all(id);
 }
 receipt(id){
  const row=this.load(id);
  if(!row)return null;
  return {operation:row.operation,state:row.state,phase:row.phase,attempts:row.attempts,
   firstDispatchAt:row.attempts?new Date(row.started).toISOString():null,
   ...(row.result?{result:JSON.parse(row.result)}:{})};
 }
 claim(id,spec,readOnly){
  return this.atomic(()=>{
   let row=this.load(id);
   if(row){
    if(row.spec!==spec)fail('This effect ID belongs to different arguments, authority or tool contracts.');
    if(row.owner){
     if(live(row.owner))fail('This effect is in progress. Inspect its receipt.');
     this.recover(id,row.phase);
    }
   }else{
    if(readOnly)fail('Unknown operation.',404);
    if(this.db.prepare('SELECT COUNT(*) AS n FROM effects').get().n>=20000)fail('Effect history is full. The gateway cannot safely reserve another operation.',507);
    this.db.prepare("INSERT INTO effects VALUES(?,?,?,'pending',0,0,NULL)").run(id,spec,randomUUID());
    this.db.prepare("INSERT INTO effect_phases VALUES(?,'AUTHORIZED',NULL)").run(id);
   }
   this.db.prepare('UPDATE effect_phases SET owner=? WHERE id=?').run(process.pid,id);
   return this.load(id);
  });
 }
 // This entry point can query an allowlisted receipt reader. It cannot dispatch the original write.
 reconcile(params){return this.execute(params,true);}
 invoke(params,beforeDispatch=async()=>{}){return this.execute(params,false,beforeDispatch);}
 async execute(params,readOnly,beforeDispatch){
  const {id,connection,tool,args,adapter}=params;
  const {rule,reader,spec}=contract(params);
  const row=this.claim(id,spec,readOnly);
  const mark=(phase,reason)=>this.atomic(()=>this.phase(id,phase,reason));
  const escalate=(reason,message)=>{mark('ESCALATED',reason);if(readOnly)return this.receipt(id);fail(message);};
  try{
   if(row.phase==='COMMITTED')return this.receipt(id);
   if(row.attempts&&reader){
    let observed;
    try{observed=await adapter.execute(connection.id,reader.name,{[rule.keyArgument]:row.operation});}
    catch{mark('UNCERTAIN','receipt_unavailable');fail('Receipt check unavailable. Replay is blocked.',502);}
    const result=observed?.structuredContent;
    if(observed?.isError||result?.operationId!==row.operation||typeof result.applied!=='boolean')
     return escalate('invalid_receipt','The application did not return an authoritative effect receipt. Replay is blocked.');
    if(result.applied){
     this.confirm(id,{isError:false,content:[{type:'text',text:'Application confirmed this operation ID.'}],hasStructuredContent:false},'receipt_applied');
     return this.receipt(id);
    }
    mark('FAILED','receipt_not_applied');
   }
   if(readOnly){
    if(row.attempts&&!reader)return escalate('no_receipt_reader','No receipt reader configured.');
    return this.receipt(id);
   }
   if(row.attempts>=3)return escalate('dispatch_limit','This operation reached its three-dispatch limit. Inspect its external record.');
   const expired=()=>row.attempts&&(!rule||Date.now()-row.started>=rule.retentionSeconds*1000);
   if(expired())return escalate('dedupe_unavailable','Outcome uncertain. The tool has no live idempotency guarantee. Inspect its external record. Replay is blocked.');
   this.atomic(()=>{this.phase(id,'AUTHORIZED','authority_checked');this.phase(id,'PENDING','dispatch_reserved');});
   try{await beforeDispatch();}
   catch(error){mark(row.attempts&&!reader?'UNCERTAIN':'FAILED','precondition_failed');throw error;}
   if(expired())return escalate('dedupe_expired','Operation key retention expired before dispatch.');
   this.atomic(()=>{
    this.db.prepare('UPDATE effects SET started=CASE WHEN attempts=0 THEN ? ELSE started END,attempts=attempts+1 WHERE id=?').run(Date.now(),id);
    this.phase(id,'IN_FLIGHT','dispatch_started');
   });
   try{
    const supplied=rule?{...args,[rule.keyArgument]:row.operation}:args;
    const result=await adapter.execute(connection.id,tool.name,supplied);
    const structured=result?.structuredContent;
    const hasPayload=Array.isArray(result?.content)||(structured!==null&&typeof structured==='object'&&!Array.isArray(structured));
    if(!hasPayload||(result.isError!==undefined&&result.isError!==false))
     fail('The tool did not confirm the effect. Inspect its receipt before authorizing another dispatch.',502);
    this.confirm(id,sanitizeToolResult(result),'dispatch_acknowledged');
   }catch(error){mark('UNCERTAIN','reply_unverified');throw error;}
   return this.receipt(id);
  }finally{this.db.prepare('UPDATE effect_phases SET owner=NULL WHERE id=?').run(id);}
 }
 confirm(id,result,reason){
  this.atomic(()=>{
   this.db.prepare('UPDATE effects SET result=? WHERE id=?').run(JSON.stringify(result),id);
   this.phase(id,'COMMITTED',reason);
  });
 }
}
