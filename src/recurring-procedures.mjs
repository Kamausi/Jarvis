import {randomUUID} from 'node:crypto';
import {canonical} from './workflow-contract.mjs';
import {fault} from './workflow-compiler.mjs';

const pastStates=['completed','cancelled','failed','blocked','interrupted'];
function samePin(row,ref){return row.procedure===ref.id&&row.revision===ref.revision&&row.version===ref.version&&row.policy===ref.policyVersion;}
function validatePin(body,ref){
 if(body.version!==ref.version || body.revision!==ref.revision || body.policy!==ref.policyVersion)throw fault('Refresh and select the currently promoted procedure and policy.',409);
}

export class RecurringProcedures {
 constructor(procedures,{clock=Date.now,autoStart=true}={}){
  this.procedures=procedures;this.db=procedures.db;this.clock=clock;this.inflight=new Set();this.closed=false;
  this.db.exec(`CREATE TABLE IF NOT EXISTS recurring_procedure(
   id TEXT PRIMARY KEY, procedure TEXT NOT NULL, revision INTEGER NOT NULL, version INTEGER NOT NULL, policy INTEGER NOT NULL,
   input TEXT NOT NULL, minutes INTEGER NOT NULL, budget INTEGER NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, epoch INTEGER NOT NULL DEFAULT 1,
   mode TEXT NOT NULL, next INTEGER NOT NULL, claim INTEGER NOT NULL DEFAULT 0, job TEXT, last_job TEXT, reason TEXT,
   predecessor TEXT NOT NULL DEFAULT '', UNIQUE(procedure,revision,input,minutes,budget,predecessor)
  )`);
  procedures.schedules=this;
  if(autoStart){this.timer=setInterval(()=>this.tick().catch(()=>{}),1000);this.timer.unref();}
 }
 get(id){
  const row=this.db.prepare('SELECT * FROM recurring_procedure WHERE id=?').get(id);
  if(!row)throw fault('Unknown recurring procedure.',404);
  return {...row,input:JSON.parse(row.input)};
 }
 list(){return this.db.prepare('SELECT id FROM recurring_procedure ORDER BY rowid DESC').all().map(row=>this.get(row.id));}
 async create(body){
  if(!body || Object.keys(body).some(k=>!['procedure','version','revision','policy','input','minutes','budget','after'].includes(k)))throw fault('Unexpected recurring procedure option.');
  if(typeof body.procedure!=='string'||!Number.isInteger(body.minutes)||body.minutes<1||body.minutes>10080||
     !Number.isInteger(body.budget)||body.budget<1||body.budget>60)throw fault('Choose a 1–10080 minute interval and 1–60 occurrences.');
  const {ref}=await this.procedures.prepareRun(body.procedure,body.input??{});
  validatePin(body,ref);
  const input=canonical(body.input??{}),after=body.after??'';
  if(after){
   if(typeof after!=='string'||!/^[a-f0-9-]{36}$/.test(after))throw fault('Invalid predecessor schedule.');
   const previous=this.get(after);
   if(!['finished','revoked'].includes(previous.mode)||!samePin(previous,ref)||canonical(previous.input)!==input||
      previous.minutes!==body.minutes||previous.budget!==body.budget)throw fault('Only an ended schedule with the same reviewed settings can be renewed.',409);
  }
  const prior=this.db.prepare('SELECT id FROM recurring_procedure WHERE procedure=? AND revision=? AND input=? AND minutes=? AND budget=? AND predecessor=?')
   .get(ref.id,ref.revision,input,body.minutes,body.budget,after);
  if(prior)return this.get(prior.id);
  const count=this.db.prepare("SELECT COUNT(*) AS n, SUM(mode IN ('active','paused','review')) AS live FROM recurring_procedure").get();
  if(count.n>=256||count.live>=12)throw fault('Recurring procedure limit reached.',409);
  const id=randomUUID();
  this.db.prepare("INSERT INTO recurring_procedure(id,procedure,revision,version,policy,input,minutes,budget,mode,next,predecessor) VALUES(?,?,?,?,?,?,?,?,'active',?,?)")
    .run(id,ref.id,ref.revision,ref.version,ref.policyVersion,input,body.minutes,body.budget,this.clock()+body.minutes*60000,after);
  return this.get(id);
 }
 authorize(ref){
  const t=ref.automation,row=this.get(t.schedule);
  if(row.mode!=='active'||row.epoch!==t.epoch||row.cursor!==t.slot||row.claim!==1||!samePin(row,ref))throw fault('The recurring procedure was stopped or its pinned revision changed.',409);
 }
 attach(ref,jobId){
  this.authorize(ref);
  this.db.prepare('UPDATE recurring_procedure SET job=?,last_job=? WHERE id=?').run(jobId,jobId,ref.automation.schedule);
 }
 async control(id,action,body){
  const row=this.get(id);
  if(!Number.isSafeInteger(body?.epoch)||body.epoch!==row.epoch)throw fault('Schedule changed. Refresh before applying this action.',409);
  if(action==='pause'||action==='revoke'){
   if(row.mode==='revoked')return row;
   this.db.prepare('UPDATE recurring_procedure SET mode=?,epoch=epoch+1,claim=0,reason=NULL WHERE id=?').run(action==='pause'?'paused':'revoked',id);
   if(row.job)await this.procedures.jobs.cancel(row.job);
  }else if(action==='resume'){
   if(!['paused','review'].includes(row.mode)||row.cursor>=row.budget)throw fault('Schedule cannot resume.',409);
   if(row.job && !pastStates.includes((await this.procedures.jobs.get(row.job)).status))throw fault('Review and finish the outstanding job first.',409);
   const {ref}=await this.procedures.prepareRun(row.procedure,row.input);
   if(!samePin(row,ref))throw fault('Review the current procedure and activate a new schedule.',409);
   const result=this.db.prepare("UPDATE recurring_procedure SET mode='active',next=?,epoch=epoch+1,claim=0,job=NULL,reason=NULL WHERE id=? AND epoch=? AND mode IN ('paused','review')")
    .run(this.clock()+row.minutes*60000,id,body.epoch);
   if(!result.changes)throw fault('Schedule changed during review.',409);
  }else throw fault('Unknown schedule operation.');
  return this.get(id);
 }
 review(row,reason){
  this.db.prepare("UPDATE recurring_procedure SET mode='review',epoch=epoch+1,reason=? WHERE id=? AND epoch=? AND mode='active'").run(reason.slice(0,200),row.id,row.epoch);
 }
 async visit(id){
  let row=this.get(id);if(row.mode!=='active')return;
  if(row.claim){
   if(!row.job){this.review(row,'Dispatch was interrupted before a job checkpoint was recorded. Review before continuing.');return;}
   const job=await this.procedures.jobs.get(row.job);
   if(job.status==='completed'){
    this.db.prepare("UPDATE recurring_procedure SET job=NULL,claim=0,mode=CASE WHEN cursor>=budget THEN 'finished' ELSE 'active' END WHERE id=? AND epoch=?").run(id,row.epoch);
   }else if(!['running','queued'].includes(job.status))this.review(row,'Review the prior job ('+job.status+') before continuing.');
   return;
  }
  const now=this.clock();
  if(row.next>now || row.cursor>=row.budget)return;
  const claimed=this.db.prepare("UPDATE recurring_procedure SET cursor=cursor+1,claim=1,job=NULL,next=? WHERE id=? AND epoch=? AND cursor=? AND claim=0 AND mode='active'")
    .run(now+row.minutes*60000,id,row.epoch,row.cursor);
  if(!claimed.changes)return;
  row=this.get(id);
  try{
   await this.procedures.run(row.procedure,{input:row.input},{schedule:id,epoch:row.epoch,slot:row.cursor});
  }catch(error){this.review(row,String(error.message||'Dispatch failed.'));}
 }
 async tick(){
  if(this.closed)return;
  const rows=this.db.prepare("SELECT id FROM recurring_procedure WHERE mode='active' AND (claim=1 OR next<=?)").all(this.clock());
  const pending=[];
  for(const row of rows){
   if(this.inflight.has(row.id))continue;this.inflight.add(row.id);
   const task=this.visit(row.id).catch(error=>this.review(this.get(row.id),String(error.message||'Job unavailable.'))).finally(()=>this.inflight.delete(row.id));
   (this.pending??=new Set()).add(task);task.finally(()=>this.pending.delete(task)).catch(()=>{});pending.push(task);
  }
  await Promise.allSettled(pending);
 }
 async close(){this.closed=true;clearInterval(this.timer);await Promise.allSettled([...(this.pending??[])]);}
}
export async function recurringRoute(req,res,url,schedules,{json,getBody}){
 if(!/^\/api\/recurring-procedures(?:\/|$)/.test(url.pathname))return false;
 if(!schedules){json(res,503,{error:'Recurring procedures require an authenticated durable gateway.'});return true;}
 try{
  if(url.pathname==='/api/recurring-procedures'&&req.method==='GET')json(res,200,{items:schedules.list()});
  else if(url.pathname==='/api/recurring-procedures'&&req.method==='POST')json(res,201,{item:await schedules.create(await getBody(req))});
  else{
   const m=/^\/api\/recurring-procedures\/([a-f0-9-]{36})\/(pause|resume|revoke)$/.exec(url.pathname);
   if(!m||req.method!=='POST')throw fault('Unknown recurring procedure operation.',404);
   json(res,200,{item:await schedules.control(m[1],m[2],await getBody(req))});
  }
 }catch(error){json(res,error.status||400,{error:String(error.message).slice(0,220)});}
 return true;
}
