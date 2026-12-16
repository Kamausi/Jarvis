import {spawn} from 'node:child_process';
import {randomUUID, createHash} from 'node:crypto';
import {mkdirSync, existsSync, chmodSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {normalizeDataTask, verifyDataTask, validTaskId, taskError} from './data-task-contract.mjs';

const workerPath = fileURLToPath(new URL('../runtime/data-tasks/worker.py', import.meta.url));
const hosts = new WeakMap();
const dbPath = config => path.join(config.dataDir, 'data-tasks.sqlite');
const workerMs = 2500;
const admissionMs = 30_000;
const terminal = "('completed','cancelled','failed')";

function runWorker(config, input, probe = false) {
  const python = config.dataTaskPython || 'python3';
  const child = spawn(python, ['-I','-B',workerPath,...(probe?['--probe']:[])], {
    env: {PATH: process.env.PATH || '/usr/bin:/bin', LC_ALL:'C'},
    stdio:['pipe','pipe','ignore'], cwd:path.dirname(workerPath), windowsHide:true
  });
  const promise = new Promise(resolve => {
    let text = '', bytes = 0, error = '';
    const abort = code => { error ||= code; child.kill('SIGKILL'); };
    const timeout = setTimeout(()=>abort('deadline_exceeded'),workerMs);
    child.stdout.on('data', chunk=>{
      bytes+=chunk.length;
      if (bytes>131072) abort('output_limit');
      else text+=chunk.toString('ascii'); // worker writes ASCII JSON (Unicode escaped)
    });
    child.on('error',()=>{error='engine_unavailable';});
    child.stdin.on('error',()=>{}); // SIGKILL may race the initial pipe write.
    child.once('close', code=>{
      clearTimeout(timeout);
      if (error || code!==0) return resolve({error:error || 'worker_failed'});
      try { const result=JSON.parse(text); resolve(result && typeof result==='object' ? result : {error:'invalid_output'}); }
      catch { resolve({error:'invalid_output'}); }
    });
    child.stdin.end(probe ? '' : input);
  });
  return {promise, kill:()=>child.kill('SIGKILL')};
}

function receipt(row) {
  if (!row) throw taskError(404,'task_not_found','Data task not found.');
  return {id:row.id, revision:row.hash, operation:row.op, status:row.status, engine:'QuickJS', verified:row.status==='completed' && row.verified===1,
    result:row.result===null?null:JSON.parse(row.result), error:row.error, attempts:row.attempt, createdAt:new Date(row.created).toISOString(), updatedAt:new Date(row.updated).toISOString()};
}

class DataTaskHost {
  constructor(config) {
    this.config = config;
    mkdirSync(config.dataDir,{recursive:true,mode:0o700});
    this.db = new DatabaseSync(dbPath(config));
    chmodSync(dbPath(config),0o600);
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS jobs(uid TEXT NOT NULL, id TEXT NOT NULL, op TEXT NOT NULL, hash TEXT NOT NULL, payload TEXT,
        status TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, expires INTEGER NOT NULL, lease INTEGER,
        owner TEXT, attempt INTEGER NOT NULL DEFAULT 0, result TEXT, verified INTEGER NOT NULL DEFAULT 0, error TEXT,
        PRIMARY KEY(uid,id)); CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(status,created);`);
    this.active = null;
    this.closed = false;
    this.probe = null;
    this.timer = setInterval(()=>this.pump(),500);
    this.timer.unref();
    this.pump();
  }
  submit(uid, body) {
    const data = normalizeDataTask(body);
    const id = body.id ?? randomUUID();
    const input = JSON.stringify(data), hash = createHash('sha256').update(input).digest('hex');
    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT hash FROM jobs WHERE uid=? AND id=?').get(uid,id);
      if (previous && previous.hash!==hash) throw taskError(409,'task_id_conflict','This ID belongs to a different task.');
      if (!previous) {
        const counts=this.db.prepare("SELECT count(*) as total, count(CASE WHEN uid=? THEN 1 END) as own FROM jobs WHERE status IN ('queued','running')").get(uid);
        if (counts.total>=64 || counts.own>=8) throw taskError(429,'data_task_quota','The task queue is full.');
        this.db.prepare(`DELETE FROM jobs WHERE uid=? AND status IN ${terminal} AND id IN (SELECT id FROM jobs WHERE uid=? AND status IN ${terminal} ORDER BY updated DESC,id LIMIT -1 OFFSET 99)`).run(uid,uid);
        this.db.prepare("INSERT INTO jobs(uid,id,op,hash,payload,status,created,updated,expires) VALUES(?,?,?,?,?,'queued',?,?,?)").run(uid,id,data.operation,hash,input,now,now,now+admissionMs);
      }
      this.db.exec('COMMIT');
    } catch (error) {this.db.exec('ROLLBACK');throw error;}
    this.pump();
    return this.get(uid,id);
  }
  get(uid,id) {return receipt(this.db.prepare('SELECT * FROM jobs WHERE uid=? AND id=?').get(uid,id));}
  async list(uid) {
    if (!this.probe || Date.now()>=this.probe.expires) {
      const execution = runWorker(this.config,'',true);
      this.probe={expires:Date.now()+60000, availability:execution.promise.then(x=>x.engine==='QuickJS')};
    }
    const available = await this.probe.availability;
    if (this.closed) throw taskError(503,'host_closed','Task host stopped.');
    return {engine:'QuickJS', available, operations:['sum','filter','sort','group-count'], tasks:this.db.prepare('SELECT * FROM jobs WHERE uid=? ORDER BY created DESC,id LIMIT 30').all(uid).map(receipt)};
  }
  revise(uid,id,revision,body) {
    const data=normalizeDataTask(body);
    if(typeof revision!=='string'||revision.length!==64)throw taskError(400,'invalid_revision','Inspect the current revision first.');
    const input=JSON.stringify(data),now=Date.now();
    // A replacement keeps its original deadline. Changing the lease fences the superseded worker's reply.
    const hash=createHash('sha256').update(revision).update(input).digest('hex');
    const changed=this.db.prepare(`UPDATE jobs SET op=?,hash=?,payload=?,status='queued',updated=?,lease=NULL,owner=NULL,attempt=0,error=NULL
      WHERE uid=? AND id=? AND hash=? AND expires>? AND status IN ('queued','running')`)
      .run(data.operation,hash,input,now,uid,id,revision,now);
    if(!changed.changes)throw taskError(409,'stale_task','This task changed or finished. Inspect its current status.');
    if(this.active?.uid===uid && this.active.id===id)this.active.kill();
    this.pump();
    return this.get(uid,id);
  }
  cancel(uid,id,revision=null) {
    const changed=this.db.prepare("UPDATE jobs SET status='cancelled',updated=?,payload=NULL,lease=NULL,owner=NULL WHERE uid=? AND id=? AND (? IS NULL OR hash=?) AND status IN ('queued','running')").run(Date.now(),uid,id,revision,revision);
    if(revision!==null&&!changed.changes&&this.get(uid,id).revision!==revision)throw taskError(409,'stale_task','Task revision changed.');
    if (changed.changes && this.active?.uid===uid && this.active.id===id) this.active.kill();
    return this.get(uid,id);
  }
  pump() {
    if (this.closed || this.active) return;
    const now=Date.now();
    this.db.prepare("UPDATE jobs SET status='failed',error='deadline_exceeded',payload=NULL,owner=NULL,lease=NULL,updated=? WHERE status IN ('queued','running') AND expires<=?").run(now,now);
    this.db.prepare("UPDATE jobs SET status=CASE WHEN attempt>=2 THEN 'failed' ELSE 'queued' END,error=CASE WHEN attempt>=2 THEN 'worker_interrupted' ELSE NULL END,payload=CASE WHEN attempt>=2 THEN NULL ELSE payload END,owner=NULL,lease=NULL,updated=? WHERE status='running' AND lease<=?").run(now,now);
    const owner=randomUUID();
    // The conditional claim and fleet-wide running limit share one SQLite write.
    const row=this.db.prepare(`UPDATE jobs SET status='running',owner=?,lease=?,updated=?,attempt=attempt+1 WHERE rowid=(
      SELECT rowid FROM jobs WHERE status='queued' AND expires>? AND (SELECT count(*) FROM jobs WHERE status='running')<2 ORDER BY created, rowid LIMIT 1) RETURNING *`).get(owner,now+workerMs+2000,now,now);
    if (!row) return;
    const child=runWorker(this.config,row.payload);
    this.active={uid:row.uid,id:row.id,kill:child.kill};
    child.promise.then(output=>{
      if (this.closed) return;
      let error=output.error;
      try { if (!error && !verifyDataTask(JSON.parse(row.payload),output.result)) error='verification_failed'; }
      catch { error='verification_failed'; }
      if (Date.now()>=row.expires) error='deadline_exceeded';
      this.db.prepare("UPDATE jobs SET status=?,result=?,verified=?,error=?,updated=?,payload=NULL,owner=NULL,lease=NULL WHERE uid=? AND id=? AND owner=? AND status='running'")
        .run(error?'failed':'completed',error?null:JSON.stringify(output.result),error?0:1,error??null,Date.now(),row.uid,row.id,owner);
    }).finally(()=>{this.active=null; if (!this.closed) this.pump();});
  }
  close() {
    this.closed=true; clearInterval(this.timer); this.active?.kill(); this.db.close();
  }
}

function host(config) {
  if (!hosts.has(config)) hosts.set(config,new DataTaskHost(config));
  return hosts.get(config);
}
export function resumeDataTasks(config) { if (existsSync(dbPath(config))) host(config); }
export function closeDataTasks(config) { hosts.get(config)?.close(); hosts.delete(config); }
export function submitDataTask(config,uid,body) { return host(config).submit(uid,body); }
export function getDataTask(config,uid,id) { return host(config).get(uid,id); }
export function cancelDataTask(config,uid,id,revision) { return host(config).cancel(uid,id,revision); }
export function reviseDataTask(config,uid,id,revision,body) { return host(config).revise(uid,id,revision,body); }
export async function dataTaskRoute(req,res,url,config,uid,sendJson,readJson) {
  const parts=url.pathname.split('/').slice(3);
  if (!parts.length) {
    if (req.method==='GET') return sendJson(res,200,await host(config).list(uid));
    if (req.method==='POST') return sendJson(res,202,submitDataTask(config,uid,await readJson(req,69000)));
  }
  if (validTaskId(parts[0])) {
    if (parts.length===1 && req.method==='GET') return sendJson(res,200,getDataTask(config,uid,parts[0]));
    if (parts.length===2 && parts[1]==='cancel' && req.method==='POST') return sendJson(res,200,cancelDataTask(config,uid,parts[0]));
  }
  throw taskError(404,'task_route_not_found','Unknown data task route.');
}
