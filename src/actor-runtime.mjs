import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync, chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {ActorHandoff} from './actor-handoff.mjs';

const error = (status, message) => Object.assign(new Error(message), {status});
const definitions = [
  {id:'job-monitor', name:'Job queue monitor', topic:'jobs.changed'},
  {id:'procedure-monitor', name:'Procedure review monitor', topic:'procedures.changed'},
];
const maxAttempts = 3;
const historyLimit = 128;

export function workbenchObservers(jobs, procedures) {
  return {
    'job-monitor': async () => {
      const rows = await jobs.list();
      const needsAttention = rows.filter(row => ['failed','blocked','interrupted','awaiting_approval'].includes(row.status));
      return {
        totalJobs:rows.length,
        running:rows.filter(row => ['running','queued'].includes(row.status)).length,
        needsAttention:needsAttention.map(({id,status}) => ({id,status})),
      };
    },
    'procedure-monitor': () => {
      const rows = procedures.list();
      return {totalProcedures:rows.length, reviewRequired:rows.filter(row => row.requiresReview).map(({id,project,policyVersion}) => ({id,project,policyVersion}))};
    },
  };
}

// Only the two compiled-in observers can be invoked. A message carries a reason
// to reread authoritative local state, never a command, address or tool argument.
export class ActorRuntime {
  constructor(file, observers, {clock=Date.now, cadence=60_000, lease=10_000, retry=1000, autoStart=true}={}) {
    mkdirSync(dirname(file), {recursive:true, mode:0o700});
    this.db = new DatabaseSync(file);
    chmodSync(file,0o600);
    this.db.exec(`
      PRAGMA busy_timeout=2500;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS actor (
        id TEXT PRIMARY KEY, mode TEXT NOT NULL DEFAULT 'paused',
        next_sample INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0,
        last_ok INTEGER, snapshot TEXT, fault TEXT, generation INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS mailbox (
        id INTEGER PRIMARY KEY, actor TEXT NOT NULL, key TEXT NOT NULL, source TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
        available INTEGER NOT NULL, claimed_by TEXT, claimed_until INTEGER, finished INTEGER,
        UNIQUE(actor,key)
      );
      CREATE INDEX IF NOT EXISTS mailbox_actor_status ON mailbox(actor,status,id);
    `);
    this.clock=clock; this.cadence=cadence; this.lease=lease; this.retry=retry; this.observers=observers;
    this.inflight=new Map(); this.closed=false; this.owner=randomUUID();
    this.storageFault=null;
    for (const {id} of definitions) this.db.prepare('INSERT OR IGNORE INTO actor(id) VALUES(?)').run(id);
    this.handoff=new ActorHandoff(this);
    if (autoStart) {
      this.timer=setInterval(() => this.supervise(),1000);
      this.timer.unref();
      this.supervise();
    }
  }

  supervise() {
    try { this.tick(); } catch { this.storageFault='Monitor store unavailable. The supervisor will retry.'; }
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); this.db.exec('COMMIT'); return result; }
    catch (cause) { this.db.exec('ROLLBACK'); throw cause; }
  }

  find(id) {
    const row=this.db.prepare('SELECT * FROM actor WHERE id=?').get(id);
    if (!row) throw error(404,'Unknown actor.');
    return row;
  }

  inspect(id) {
    const row=this.find(id);
    const events=this.db.prepare('SELECT id,source,status,attempts,available,claimed_until AS leaseUntil,finished FROM mailbox WHERE actor=? ORDER BY id DESC LIMIT 12').all(id);
    const {name,topic}=definitions.find(item => item.id===id);
    const transfer=this.db.prepare('SELECT id,direction,state FROM actor_transfer WHERE actor=? ORDER BY rowid DESC LIMIT 1').get(id)||null;
    return {id,name,topic,transfer,mode:row.mode,completed:row.completed,lastOk:row.last_ok,nextSample:row.mode==='active'?row.next_sample:null,
      snapshot:row.snapshot===null?null:JSON.parse(row.snapshot),fault:this.storageFault||row.fault,events};
  }

  list() { return definitions.map(({id}) => this.inspect(id)); }

  setMode(id, operation) {
    this.transaction(() => {
      const row=this.find(id);
      const now=this.clock();
      if(!['active','paused','faulted'].includes(row.mode))throw error(409,'Ownership is locked by a handoff. Complete or cancel that transfer.');
      if (operation==='pause') {
        // Revoke an outstanding lease, so a late read cannot advance this checkpoint.
        if (row.mode==='active') {
          this.db.prepare("UPDATE actor SET mode='paused',generation=generation+1 WHERE id=?").run(id);
          this.db.prepare("UPDATE mailbox SET status='queued',claimed_by=NULL,claimed_until=NULL,available=? WHERE actor=? AND status='running'").run(now,id);
        }
      } else if (operation==='resume') {
        if (row.mode!=='active') {
          this.db.prepare("UPDATE actor SET mode='active',next_sample=?,generation=generation+1,fault=NULL WHERE id=?").run(now,id);
          // Resume after retry exhaustion starts a fresh authoritative read. The failed event is retained.
        }
      } else throw error(400,'Unknown actor operation.');
    });
    this.tick();
    return this.inspect(id);
  }

  insert(id,key,source,when) {
    return this.db.prepare('INSERT OR IGNORE INTO mailbox(actor,key,source,available) VALUES(?,?,?,?)').run(id,key,source,when);
  }

  observe(id, requestId) {
    if (typeof requestId!=='string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) throw error(400,'Supply an observation request ID of 8–80 letters, digits, underscores or hyphens.');
    let event;
    this.transaction(() => {
      const row=this.find(id);
      const key='request/'+requestId;
      event=this.db.prepare('SELECT id FROM mailbox WHERE actor=? AND key=?').get(id,key);
      if (event) return;
      if (row.mode!=='active') throw error(409,'Resume the actor before requesting a read.');
      const {pending}=this.db.prepare("SELECT COUNT(*) AS pending FROM mailbox WHERE actor=? AND status IN ('queued','running')").get(id);
      if (pending>=32) throw error(429,'Actor queue is full. Wait for outstanding observations.');
      this.insert(id,key,'operator',this.clock());
      event=this.db.prepare('SELECT id FROM mailbox WHERE actor=? AND key=?').get(id,key);
    });
    this.tick();
    return {eventId:event.id,actor:this.inspect(id)};
  }

  signal(topic) {
    if (this.closed) return;
    const actor=definitions.find(item => item.topic===topic);
    if (!actor) return;
    this.transaction(() => {
      if (this.find(actor.id).mode!=='active') return;
      // Coalesce changes awaiting a read. A change during a running read gets
      // a separate queued message, so a newer state can never be missed.
      const queued=this.db.prepare("SELECT id FROM mailbox WHERE actor=? AND source=? AND status='queued'").get(actor.id,topic);
      if (!queued) this.insert(actor.id,'change/'+randomUUID(),topic,this.clock());
    });
    this.tick();
  }

  claim(id) {
    return this.transaction(() => {
      const row=this.find(id), now=this.clock();
      if (row.mode!=='active') return;
      const running=this.db.prepare("SELECT * FROM mailbox WHERE actor=? AND status='running' ORDER BY id LIMIT 1").get(id);
      if (running) {
        if (running.claimed_until>now) return;
        if (running.attempts>=maxAttempts) { this.fail(id,running.id,now); return; }
        this.db.prepare("UPDATE mailbox SET status='queued',available=?,claimed_by=NULL,claimed_until=NULL WHERE id=?").run(now,running.id);
      }
      if (row.next_sample<=now) {
        const queued=this.db.prepare("SELECT id FROM mailbox WHERE actor=? AND source='schedule' AND status='queued'").get(id);
        if (!queued) this.insert(id,'schedule/'+row.generation+'/'+row.next_sample,'schedule',now);
        this.db.prepare('UPDATE actor SET next_sample=? WHERE id=?').run(now+this.cadence,id);
      }
      // Keep FIFO through transient failures instead of overtaking a waiting retry.
      const event=this.db.prepare("SELECT * FROM mailbox WHERE actor=? AND status='queued' ORDER BY id LIMIT 1").get(id);
      if (!event || event.available>now) return;
      const token=this.owner+'/'+randomUUID();
      this.db.prepare("UPDATE mailbox SET status='running',attempts=attempts+1,claimed_by=?,claimed_until=? WHERE id=?").run(token,now+this.lease,event.id);
      return {id:event.id,token,attempts:event.attempts+1};
    });
  }

  fail(id,eventId,now) {
    this.db.prepare("UPDATE mailbox SET status='failed',finished=?,claimed_by=NULL,claimed_until=NULL WHERE id=?").run(now,eventId);
    this.db.prepare("UPDATE actor SET mode='faulted',fault='Local observation failed three times. Check the workbench store, then resume.' WHERE id=?").run(id);
  }

  async execute(id,event) {
    let result,ok=false,deadline;
    try {
      // Only built-in state readers run here. A stalled reader releases the
      // supervisor after one lease, and a late return has no commit authority.
      const expired=new Promise((_,reject) => {
        deadline=setTimeout(() => reject(new Error('Observation timed out')),this.lease);
        deadline.unref();
      });
      result=JSON.stringify(await Promise.race([this.observers[id](),expired])); ok=true;
    } catch {} finally { clearTimeout(deadline); }
    if (this.closed) return;
    this.transaction(() => {
      // Another worker may have reclaimed the message, or the operator paused
      // it while the read was in flight. Only the current lease can commit.
      const owned=this.db.prepare("SELECT id FROM mailbox WHERE id=? AND status='running' AND claimed_by=?").get(event.id,event.token);
      if (!owned) return;
      const now=this.clock();
      if (ok) {
        this.db.prepare("UPDATE mailbox SET status='done',finished=?,claimed_by=NULL,claimed_until=NULL WHERE id=?").run(now,event.id);
        this.db.prepare('UPDATE actor SET completed=completed+1,last_ok=?,snapshot=?,fault=NULL WHERE id=?').run(now,result,id);
        this.storageFault=null;
      } else if (event.attempts>=maxAttempts) this.fail(id,event.id,now);
      else {
        this.db.prepare("UPDATE mailbox SET status='queued',available=?,claimed_by=NULL,claimed_until=NULL WHERE id=?").run(now+this.retry*2**(event.attempts-1),event.id);
        this.db.prepare("UPDATE actor SET fault='Local observation failed. Retry scheduled.' WHERE id=?").run(id);
      }
      this.db.prepare("DELETE FROM mailbox WHERE actor=? AND status IN ('done','failed','retired') AND id NOT IN (SELECT id FROM mailbox WHERE actor=? AND status IN ('done','failed','retired') ORDER BY id DESC LIMIT ?)").run(id,id,historyLimit);
    });
  }

  tick() {
    if (this.closed) return;
    // Paused actors consume no scheduling writes.
    const active=this.db.prepare("SELECT id FROM actor WHERE mode='active'").all();
    for (const {id} of active) {
      if (this.inflight.has(id)) continue;
      const event=this.claim(id);
      if (event) {
        const pending=this.execute(id,event)
          .catch(() => { this.storageFault='Monitor checkpoint unavailable. The supervisor will retry.'; })
          .finally(() => this.inflight.delete(id));
        this.inflight.set(id,pending);
      }
    }
  }

  async close() {
    this.closed=true;
    clearInterval(this.timer);
    await Promise.allSettled([...this.inflight.values()]);
    this.db.close();
  }
}

export async function actorRoute(req,res,url,actors,{json,getBody}) {
  if (!/^\/api\/actors(?:\/|$)/.test(url.pathname)) return false;
  if (!actors) { json(res,503,{error:'Actors require a private gateway token and a durable job store.'}); return true; }
  try {
    if (url.pathname==='/api/actors/identity' && req.method==='GET') json(res,200,{node:actors.handoff.node});
    else if (url.pathname==='/api/actors' && req.method==='GET') json(res,200,{items:actors.list()});
    else {
      const match=/^\/api\/actors\/(job-monitor|procedure-monitor)(?:\/(pause|resume|observe|handoff-prepare|handoff-stage|handoff-release|handoff-activate|handoff-cancel))?$/.exec(url.pathname);
      if (!match) throw error(404,'Unknown actor endpoint.');
      const [,id,action]=match;
      if (req.method==='GET' && !action) json(res,200,{actor:actors.inspect(id)});
      else if (req.method==='POST' && action) {
        const body=await getBody(req);
        const keys={observe:['requestId'],'handoff-prepare':['target'],'handoff-stage':['manifest'],'handoff-release':['transfer','receipt'],
          'handoff-activate':['transfer','release'],'handoff-cancel':['transfer','cancellation']}[action]||[];
        if (!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(key => !keys.includes(key))) throw error(400,'Unexpected actor parameters.');
        if (action==='observe') json(res,202,actors.observe(id,body.requestId));
        else if(action==='handoff-prepare'){
          const result=actors.handoff.prepare(id,body.target);
          // Let an already-running read finish or reach its deadline. Its lease is revoked.
          await actors.inflight.get(id);
          json(res,200,result);
        } else if(action==='handoff-stage')json(res,200,actors.handoff.stage(id,body.manifest));
        else if(action==='handoff-release')json(res,200,actors.handoff.release(id,body.transfer,body.receipt));
        else if(action==='handoff-activate')json(res,200,actors.handoff.activate(id,body.transfer,body.release));
        else if(action==='handoff-cancel')json(res,200,actors.handoff.cancel(id,body.transfer,body.cancellation));
        else json(res,200,{actor:actors.setMode(id,action)});
      } else throw error(405,'Method not allowed.');
    }
  } catch (cause) { json(res,cause.status||400,{error:cause.message}); }
  return true;
}
