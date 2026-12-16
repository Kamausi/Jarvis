// Event-driven local supervision. All supported activities are closed over
// read-only adapters. Neither a goal label nor an observation is executable.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,chmodSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {AgentHandoffStore} from './agent-protocol.js';

const observers=[
  {id:'tasks',label:'Workspace tasks',bit:1},
  {id:'research',label:'Project evidence',bit:2},
  {id:'handoffs',label:'Agent handoffs',bit:4}
];
const masks={clear:1,verified:2,ready:3};
const day=86400000, maxProjects=32, maxGoals=100;
const failure=(status,message)=>Object.assign(new Error(message),{status,code:'supervisor'});
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=value=>hash(JSON.stringify(value));
const file=config=>join(config.dataDir,'supervisor-v15.sqlite');
const field=(value,max)=>{
  if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value))
    throw failure(400,'A valid text field within its size limit is required.');
  return value.trim();
};

function sources(config,store){
  const handoffs=new AgentHandoffStore(config.dataDir);
  return {
    async tasks(uid){
      const {workspace,revision}=await store.getWorkspace(uid);
      const open=workspace.tasks.filter(x=>!x.done).length;
      return {open,total:workspace.tasks.length,revision,
        detail:open+' of '+workspace.tasks.length+' workspace tasks open.',
        fingerprint:digest(workspace.tasks)};
    },
    research(uid,project){
      // Read only source IDs, states and review revisions. No remote search,
      // notes, titles, URLs, excerpts, attachments or borrowed permissions.
      const path=join(config.dataDir,'memory',hash(uid)+'.sqlite');
      let counts={verified:0,unverified:0,retracted:0},refs=[];
      if(existsSync(path)){
        const db=new DatabaseSync(path,{readOnly:true});
        try{
          db.exec('PRAGMA busy_timeout=1000');
          if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='research_sources'").get()){
            for(const {status,n} of db.prepare('SELECT status,count(*) AS n FROM research_sources WHERE project=? GROUP BY status').all(project)){
              if(Object.hasOwn(counts,status))counts[status]=n;
            }
            refs=db.prepare("SELECT sourceId,revision FROM research_sources WHERE project=? AND status='verified' ORDER BY reviewedAt DESC,sourceId LIMIT 4").all(project);
          }
        }finally{db.close();}
      }
      return {...counts,refs,fingerprint:digest([counts,refs]),
        detail:counts.verified+' verified, '+counts.unverified+' pending and '+counts.retracted+' retracted sources.'};
    },
    async handoffs(uid){
      const rows=(await handoffs.list(uid,100)).filter(x=>x.status==='pending_review');
      return {pending:rows.length,detail:rows.length+' pending requests among the last 100 inbound handoffs.',
        fingerprint:digest(rows.map(x=>[x.id,x.createdAt]))};
    }
  };
}

function validate(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw failure(400,'Choose a supervisor action.');
  const {action}=input;
  const fields={watch:['agent','enabled'],refresh:[],goal:['requestId','title','mode'],ack:['id'],cancel:['id','revision']};
  if(typeof action!=='string'||!Object.hasOwn(fields,action)||Object.keys(input).some(k=>!['action','project',...fields[action]].includes(k)))
    throw failure(400,'Unknown supervisor action or field.');
  const project=field(input.project??'JARVIS',60);
  if(action==='watch'&&(!observers.some(o=>o.id===input.agent)||typeof input.enabled!=='boolean'))
    throw failure(400,'Choose an existing observer and a boolean state.');
  if(action==='goal'){
    const mode=input.mode??'ready';
    if(typeof mode!=='string'||!Object.hasOwn(masks,mode)||typeof input.requestId!=='string'||!/^[a-zA-Z0-9_-]{8,90}$/.test(input.requestId))
      throw failure(400,'Choose a supported goal type and stable request ID.');
    return {...input,project,title:field(input.title,120),mode};
  }
  if(action==='ack'||action==='cancel')field(input.id,64);
  if(action==='cancel'&&(!Number.isSafeInteger(input.revision)||input.revision<0))throw failure(400,'A current revision is required.');
  return {...input,project};
}

export class Supervisor {
  constructor(config,store,{clock=Date.now,limit=512,adapters=sources(config,store)}={}){
    this.clock=clock;this.limit=limit;this.read=adapters;
    this.closed=false;this.running=null;
    mkdirSync(config.dataDir,{recursive:true,mode:0o700});
    const db=this.db=new DatabaseSync(file(config));
    chmodSync(file(config),0o600);
    db.exec(`
      PRAGMA busy_timeout=2500;
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS rooms (
        id INTEGER PRIMARY KEY,uid TEXT NOT NULL,project TEXT NOT NULL,UNIQUE(uid,project));
      CREATE TABLE IF NOT EXISTS subscriptions (
        room INTEGER REFERENCES rooms,source TEXT NOT NULL,enabled INTEGER DEFAULT 0,
        runs INTEGER DEFAULT 0,checkpoint TEXT,at INTEGER,PRIMARY KEY(room,source));
      CREATE TABLE IF NOT EXISTS events (
        room INTEGER PRIMARY KEY REFERENCES rooms,token TEXT NOT NULL,bits INTEGER NOT NULL,
        due INTEGER NOT NULL,attempts INTEGER DEFAULT 0,state TEXT NOT NULL DEFAULT 'queued');
      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,room INTEGER REFERENCES rooms,request TEXT NOT NULL,title TEXT NOT NULL,
        mode TEXT NOT NULL,status TEXT NOT NULL,blocker TEXT NOT NULL,summary TEXT NOT NULL,
        revision INTEGER DEFAULT 0,at INTEGER NOT NULL,receipt TEXT,UNIQUE(room,request));
      CREATE TABLE IF NOT EXISTS notices (
        room INTEGER REFERENCES rooms,source TEXT NOT NULL,id TEXT UNIQUE,title TEXT NOT NULL,detail TEXT NOT NULL,
        priority TEXT NOT NULL,at INTEGER NOT NULL,ack INTEGER DEFAULT 0,PRIMARY KEY(room,source));
      CREATE TABLE IF NOT EXISTS costs (uid TEXT PRIMARY KEY,day INTEGER NOT NULL,used INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS turns (id INTEGER PRIMARY KEY AUTOINCREMENT,room INTEGER UNIQUE REFERENCES rooms);
      CREATE INDEX IF NOT EXISTS by_due ON events(due);
      CREATE INDEX IF NOT EXISTS waiting ON goals(room,status);`);
  }
  tx(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=fn();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  query(sql,...params){return this.db.prepare(sql).get(...params);}
  list(sql,...params){return this.db.prepare(sql).all(...params);}
  run(sql,...params){return this.db.prepare(sql).run(...params);}
  room(uid,project,create=false){
    let id=this.query('SELECT id FROM rooms WHERE uid=? AND project=?',uid,project)?.id;
    if(!id&&create){
      if(this.query('SELECT count(*) AS n FROM rooms WHERE uid=?',uid).n>=maxProjects)throw failure(429,'This account has reached its project limit.');
      id=this.run('INSERT INTO rooms(uid,project) VALUES(?,?)',uid,project).lastInsertRowid;
      for(const {id:source} of observers)this.run('INSERT INTO subscriptions(room,source) VALUES(?,?)',id,source);
    }
    return id;
  }
  mask(id){
    const enabled=this.list('SELECT source FROM subscriptions WHERE room=? AND enabled=1',id);
    const goals=this.list("SELECT DISTINCT mode FROM goals WHERE room=? AND status='waiting'",id);
    return goals.reduce((mask,g)=>mask|masks[g.mode],0)|enabled.reduce((mask,s)=>mask|observers.find(a=>a.id===s.source).bit,0);
  }
  queue(id,bits=7){
    const active=this.mask(id);
    const previous=this.query('SELECT bits FROM events WHERE room=?',id);
    // Refresh both predicates of a combined goal from authoritative stores.
    if((bits&3)&&this.query("SELECT 1 FROM goals WHERE room=? AND status='waiting' AND mode='ready'",id))bits|=3;
    const next=((previous?.bits||0)|bits)&active;
    if(!next){
      this.run('DELETE FROM events WHERE room=?',id);
      this.run("DELETE FROM notices WHERE room=? AND source='fault'",id);
      return;
    }
    this.run(`INSERT INTO events(room,token,bits,due) VALUES(?,?,?,?)
      ON CONFLICT(room) DO UPDATE SET token=excluded.token,bits=excluded.bits,due=excluded.due,attempts=0,state='queued'`,
      id,randomUUID(),next,this.clock());
  }
  // Signals contain only an account and a known source. Coalescing changes
  // invalidates a stale in-flight read, even across two host processes.
  signal(uid,source){
    if(this.closed)return;
    const selected=observers.find(o=>o.id===source);
    if(!selected)throw failure(400,'Unknown source.');
    this.tx(()=>{
      for(const {id} of this.list('SELECT id FROM rooms WHERE uid=?',uid)){
        if(this.mask(id)&selected.bit)this.queue(id,selected.bit);
      }
    });
    return this.drain();
  }
  resume(){
    this.tx(()=>{
      for(const {id} of this.list('SELECT id FROM rooms')){
        // Keep deferred budgets and backoff deadlines across restarts.
        if(!this.query('SELECT 1 FROM events WHERE room=?',id))this.queue(id);
        else this.run("UPDATE events SET bits=bits|? WHERE room=? AND state<>'reading'",this.mask(id),id);
      }
    });
    return this.drain();
  }
  change(uid,input){
    const body=validate(input);
    const {action,project}=body;
    this.tx(()=>{
      const id=this.room(uid,project,action==='goal'||action==='watch');
      if(!id){
        if(action==='refresh')return;
        throw failure(404,'Unknown project.');
      }
      if(action==='watch'){
        const enabled=Number(body.enabled);
        this.run('UPDATE subscriptions SET enabled=? WHERE room=? AND source=?',enabled,id,body.agent);
        if(!enabled){
          this.run('DELETE FROM notices WHERE room=? AND source=?',id,body.agent);
          this.run('UPDATE subscriptions SET checkpoint=NULL,at=NULL WHERE room=? AND source=?',id,body.agent);
        }
        this.queue(id,enabled?observers.find(o=>o.id===body.agent).bit:0);
      }else if(action==='goal'){
        const prior=this.query('SELECT title,mode FROM goals WHERE room=? AND request=?',id,body.requestId);
        if(prior){
          if(prior.title!==body.title||prior.mode!==body.mode)throw failure(409,'This request ID belongs to a different goal.');
          return;
        }
        const n=this.query("SELECT count(*) AS total,sum(status='waiting') AS pending FROM goals WHERE room=?",id);
        if(n.pending>=12||n.total>=maxGoals)throw failure(429,'The project has reached its goal limit.');
        this.run(`INSERT INTO goals(id,room,request,title,mode,status,blocker,summary,at)
          VALUES(?,?,?,?,?,'waiting','Checking prerequisites','',?)`,randomUUID(),id,body.requestId,body.title,body.mode,this.clock());
        this.queue(id,masks[body.mode]);
      }else if(action==='cancel'){
        const result=this.run(`UPDATE goals SET status='cancelled',revision=revision+1,at=?,blocker=''
          WHERE room=? AND id=? AND revision=? AND status='waiting'`,this.clock(),id,body.id,body.revision);
        if(!result.changes)throw failure(409,'The goal changed. Refresh before cancelling.');
        this.run('DELETE FROM notices WHERE room=? AND source=?',id,body.id);
        this.queue(id,0);
      }else if(action==='ack'){
        // Delivery state is independent of execution or permission state.
        if(!this.run('UPDATE notices SET ack=1 WHERE room=? AND id=?',id,body.id).changes)throw failure(404,'Notification unavailable.');
      }else this.queue(id);
    });
    return this.drain().then(()=>this.view(uid,project));
  }
  budget(uid){
    const bucket=Math.floor(this.clock()/day);
    const used=this.query('SELECT used FROM costs WHERE uid=? AND day=?',uid,bucket)?.used||0;
    return {used,limit:this.limit,resetAt:(bucket+1)*day};
  }
  claim(){
    return this.tx(()=>{
      const now=this.clock();
      // When several projects share a budget reset, serve the one that last
      // received a turn longest ago. New projects have no recorded turn.
      const e=this.query(`SELECT room,token,bits,uid,project,attempts,state FROM events JOIN rooms ON rooms.id=events.room
        WHERE due<=? ORDER BY due,(SELECT id FROM turns WHERE turns.room=events.room),room LIMIT 1`,now);
      if(!e)return;
      if(e.state==='reading')e.bits=this.mask(e.room);
      const cost=observers.filter(a=>a.bit&e.bits).length;
      const {used,resetAt}=this.budget(e.uid);
      if(used+cost>this.limit){
        this.run("UPDATE events SET state='budget',due=?,bits=? WHERE room=?",resetAt,e.bits,e.room);
        return {deferred:true};
      }
      this.run(`INSERT INTO costs VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET day=excluded.day,used=excluded.used`,
        e.uid,Math.floor(now/day),used+cost);
      e.token=randomUUID();
      this.run('INSERT OR REPLACE INTO turns(room) VALUES(?)',e.room);
      this.run("UPDATE events SET token=?,state='reading',due=?,bits=? WHERE room=?",e.token,now+15000,e.bits,e.room);
      return e;
    });
  }
  notice(room,source,title,detail,priority){
    this.run(`INSERT OR REPLACE INTO notices(room,source,id,title,detail,priority,at)
      VALUES(?,?,?,?,?,?,?)`,room,source,randomUUID(),title,detail,priority,this.clock());
  }
  checkpoint(room,source,snapshot){
    const {enabled,checkpoint}=this.query('SELECT enabled,checkpoint FROM subscriptions WHERE room=? AND source=?',room,source);
    if(!enabled)return;
    const previous=checkpoint&&JSON.parse(checkpoint);
    if(previous?.fingerprint===snapshot.fingerprint)return;
    this.run('UPDATE subscriptions SET runs=runs+1,checkpoint=?,at=? WHERE room=? AND source=?',
      JSON.stringify(snapshot),this.clock(),room,source);
    this.run('DELETE FROM notices WHERE room=? AND source=?',room,source);
    if(source==='tasks'){
      if(snapshot.open)this.notice(room,source,'Open tasks',snapshot.detail,'normal');
      else if(previous?.open)this.notice(room,source,'Task list clear',snapshot.detail,'low');
    }else if(source==='research'){
      if(snapshot.retracted>(previous?.retracted||0))this.notice(room,source,'Evidence retracted',snapshot.detail,'high');
      else if(snapshot.unverified)this.notice(room,source,'Sources awaiting review',snapshot.detail,'normal');
      else if(snapshot.verified)this.notice(room,source,'Verified evidence available',snapshot.detail,'low');
    }else if(snapshot.pending)this.notice(room,source,'Agent review required',snapshot.detail+' Review separately.','high');
  }
  advance(room,observations,bits){
    for(const g of this.list("SELECT * FROM goals WHERE room=? AND status='waiting'",room)){
      const need=masks[g.mode];
      if((need&bits)!==need)continue;
      const {tasks,research}=observations;
      const blockers=[],verified=[],receipt={};
      if(need&1){
        if(tasks.open)blockers.push(tasks.open+' open workspace task'+(tasks.open===1?'':'s'));
        else{verified.push('Workspace clear.');receipt.workspace=tasks.revision;}
      }
      if(need&2){
        if(!research.verified)blockers.push('A verified project source');
        else{verified.push(research.verified+' verified project source'+(research.verified===1?'':'s')+'.');receipt.sources=research.refs;}
      }
      const blocker=blockers.join(' · '),summary=verified.join(' '),proof=JSON.stringify(receipt);
      if(blocker===g.blocker&&summary===g.summary&&
        (g.receipt===proof||!receipt.sources&&blocker))continue;
      this.run('UPDATE goals SET revision=revision+1,status=?,at=?,summary=?,blocker=?,receipt=? WHERE room=? AND id=?',
        blocker?'waiting':'complete',this.clock(),summary,blocker,proof,room,g.id);
      this.notice(room,g.id,g.title,blocker?'Waiting for '+blocker+'.':summary,blocker?'normal':'low');
    }
  }
  async execute(e){
    const snapshots=Object.create(null);
    let failed=0;
    await Promise.all(observers.filter(o=>o.bit&e.bits).map(async o=>{
      let timer;
      try{
        snapshots[o.id]=await Promise.race([this.read[o.id](e.uid,e.project),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Observation timed out')),10000);timer.unref();})]);
      }catch{failed|=o.bit;}
      finally{clearTimeout(timer);}
    }));
    if(this.closed)return;
    this.tx(()=>{
      if(!this.query('SELECT 1 FROM events WHERE room=? AND token=?',e.room,e.token))return;
      for(const [source,snapshot] of Object.entries(snapshots))this.checkpoint(e.room,source,snapshot);
      this.advance(e.room,snapshots,e.bits&~failed);
      if(!failed){
        this.run('DELETE FROM events WHERE room=?',e.room);
        this.run("DELETE FROM notices WHERE room=? AND source='fault'",e.room);
      }else{
        const attempts=e.attempts+1;
        if(attempts===3)this.notice(e.room,'fault','Observation delayed','A local source could not be verified. Check the store and refresh.','high');
        const delay=attempts<3?1000*2**(attempts-1):3600000;
        // Retest both predicates together when one side of a goal failed.
        if((failed&3)&&this.query("SELECT 1 FROM goals WHERE room=? AND status='waiting' AND mode='ready'",e.room))failed|=3;
        this.run("UPDATE events SET state='retry',attempts=?,bits=?,due=? WHERE room=?",attempts,failed,this.clock()+delay,e.room);
      }
    });
  }
  drain(){
    if(this.closed)return Promise.resolve();
    if(this.running)return this.running;
    this.running=Promise.resolve().then(async()=>{
      while(!this.closed){
        const e=this.claim();
        if(!e)break;
        if(!e.deferred)await this.execute(e);
      }
    }).finally(()=>{
      this.running=null;
      clearTimeout(this.timer);
      if(!this.closed){
        const due=this.query('SELECT min(due) AS next FROM events').next;
        if(due!=null){
          this.timer=setTimeout(()=>this.drain().catch(report),Math.max(1,due-this.clock()));
          this.timer.unref();
        }
      }
    });
    return this.running;
  }
  view(uid,project){
    const room=this.room(uid,project)||0;
    const agents=observers.map(({id,label})=>{
      const row=this.query('SELECT enabled,runs,at FROM subscriptions WHERE room=? AND source=?',room,id);
      return {id,label,enabled:!!row?.enabled,runs:row?.runs||0,at:row?.at??null};
    });
    const inbox=this.list(`SELECT id,title,detail,priority,at FROM notices WHERE room=? AND ack=0
      ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,at DESC,rowid DESC LIMIT 32`,room);
    const goals=this.list(`SELECT id,title,mode,status,revision,at,blocker,summary,receipt FROM goals WHERE room=?
      ORDER BY status='waiting' DESC,at DESC,rowid DESC LIMIT 24`,room)
      .map(({receipt,...goal})=>({...goal,proof:receipt?JSON.parse(receipt):null}));
    const context=this.list('SELECT source,checkpoint,at FROM subscriptions WHERE room=? AND enabled=1 AND checkpoint IS NOT NULL ORDER BY at DESC',room)
      .map(({source,checkpoint,at})=>{
        const {detail,refs}=JSON.parse(checkpoint);
        return {source,detail,at,...(refs?{refs}:{})};
      });
    const pending=this.query('SELECT state,due FROM events WHERE room=?',room);
    return {project,agents,goals,inbox,context,budget:this.budget(uid),
      status:pending?.state||'dormant',nextCheck:pending?.due??null};
  }
  close(){
    if(this.closed)return;
    this.closed=true;clearTimeout(this.timer);this.db.close();
  }
}

const hosts=new WeakMap();
function host(config,store){
  if(!hosts.has(config))hosts.set(config,new Supervisor(config,store));
  return hosts.get(config);
}
function report(){console.warn('Supervisor update deferred. Check local storage.');}
export function resumeSupervisor(config,store){
  if(!existsSync(file(config)))return;
  try{host(config,store).resume().catch(report);}catch{report();}
}
export function closeSupervisor(config){
  hosts.get(config)?.close();
  hosts.delete(config);
}
export function observeSupervisor(req,res,url,config,store,uid){
  const source=req.method==='PUT'&&url.pathname==='/api/state'?'tasks':
    req.method==='POST'&&/^\/api\/apps\/[a-z][a-z0-9-]{2,63}\/tasks$/.test(url.pathname)?'tasks':
    req.method==='POST'&&url.pathname==='/api/agent/handoffs'?'handoffs':
    req.method==='POST'&&/^\/api\/research\/(sources|review|search)$/.test(url.pathname)?'research':null;
  if(!source||!hosts.has(config))return;
  const worker=hosts.get(config);
  res.once('finish',()=>{
    if(res.statusCode<200||res.statusCode>=300)return;
    try{worker.signal(uid,source)?.catch(report);}catch{report();}
  });
}
export async function supervisorRoute(req,res,url,config,store,uid,send,read){
  const s=host(config,store);
  if(req.method==='GET'){
    const project=field(url.searchParams.get('project')??'JARVIS',60);
    await s.drain();
    return send(res,200,s.view(uid,project));
  }
  if(req.method==='POST')return send(res,200,await s.change(uid,await read(req,4096)));
  throw failure(405,'Use GET or POST for local supervision.');
}
