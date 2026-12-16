import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { policyForTool } from '../extensions/pass38/gateway-core.mjs';
import { callRecord, checkInput, compileWorkflow, fault, hasBindings, inferProcedure, replay } from './workflow-compiler.mjs';
import { canonical, digest, contractFingerprint } from './workflow-contract.mjs';

const now = () => new Date().toISOString();
function shortText(value, label, max = 80) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw fault(`Invalid ${label}.`);
  return value.trim();
}
const versionAt = (record, number) => {
  const version = record.versions.find(v => v.version === number);
  if (!version) throw fault('Unknown procedure version.',404);
  return version;
};

export class WorkflowProcedures {
  constructor(file, jobs, connections, adapter) {
    mkdirSync(dirname(file),{recursive:true,mode:0o700});
    this.db = new DatabaseSync(file);
    chmodSync(file,0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=2500;
      CREATE TABLE IF NOT EXISTS procedures(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS project_policy(project TEXT PRIMARY KEY,version INTEGER NOT NULL,changed_at TEXT NOT NULL);`);
    Object.assign(this,{jobs,connections,adapter});
  }
  close() { this.db.close(); }
  get(id) {
    const row = this.db.prepare('SELECT record FROM procedures WHERE id=?').get(id);
    if (!row) throw fault('Procedure not found.',404);
    return JSON.parse(row.record);
  }
  policy(project) { return this.db.prepare('SELECT version FROM project_policy WHERE project=?').get(project)?.version ?? 1; }
  changePolicy(project,expectedVersion) {
    shortText(project,'project');
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion !== this.policy(project)) throw fault('Project policy changed. Refresh before invalidating.',409);
    this.db.prepare('INSERT INTO project_policy(project,version,changed_at) VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET version=excluded.version,changed_at=excluded.changed_at').run(project,expectedVersion+1,now());
    return {project,policyVersion:expectedVersion+1};
  }
  save(record) {
    const old=record.revision;
    record.revision++;
    const result=this.db.prepare('UPDATE procedures SET revision=?,record=? WHERE id=? AND revision=?').run(record.revision,JSON.stringify(record),record.id,old);
    if (!result.changes) throw fault('Procedure changed during this operation. Refresh and retry.',409);
  }
  list() {
    return this.db.prepare('SELECT record FROM procedures ORDER BY rowid DESC').all().map(row => {
      const p=JSON.parse(row.record),currentPolicy=this.policy(p.project);
      return {id:p.id,title:p.title,project:p.project,activeVersion:p.activeVersion,versions:p.versions.length,cases:p.cases.length,policyVersion:currentPolicy,
        requiresReview:!p.activeVersion || !this.validationCurrent(p,currentPolicy)};
    });
  }
  validationCurrent(p,policy=this.policy(p.project)) {
    const v=p.versions.find(item=>item.version===p.activeVersion);
    return Boolean(v && v.validation?.policyVersion===policy && v.validation?.cases===p.cases.length);
  }
  async reference(jobId,input,role='example') {
    if (!['example','holdout'].includes(role))throw fault('Case role must be example or holdout.');
    if (typeof jobId !== 'string') throw fault('Select a completed job to freeze as a reference.');
    const job=await this.jobs.get(jobId);
    if (job.status!=='completed' || !job.steps.every(s=>s.status==='completed' && s.policy==='read' && s.contract && s.result && !s.result.isError && (!s.verify||s.observation?.matched===true))) throw fault('Use a completed read-only job recorded with tool capability evidence. Rerun older jobs to capture it.',409);
    const calls=job.steps.map(callRecord);
    if (Buffer.byteLength(JSON.stringify(calls))>24576) throw fault('Reference call trace exceeds 24 KiB.',413);
    return {jobId:job.id,role,input:checkInput(input),calls,startedAt:job.startedAt??null,completedAt:job.updatedAt,
      evidence:job.steps.map(s=>({stepId:s.id,resultHash:digest(s.result),contract:s.contract,verification:s.observation??null}))};
  }
  async failure(jobId) {
    const job=await this.jobs.get(jobId);
    if (!['failed','blocked'].includes(job.status)) throw fault('Failure evidence requires a failed or blocked job.',409);
    const step=job.steps.find(s=>['failed','blocked','running'].includes(s.status));
    return {jobId:job.id,stepId:step?.id??null,diagnosis:job.error||step?.status||job.status,at:job.updatedAt};
  }
  async create({project='General',referenceJobId,input={},baselineJobId}) {
    const reference=await this.reference(referenceJobId,input);
    const referenceJob=await this.jobs.get(referenceJobId);
    const failures=baselineJobId?[await this.failure(baselineJobId)]:[];
    const baseline=baselineJobId?await this.jobs.get(baselineJobId):null;
    const spec=baseline?{title:referenceJob.title,steps:baseline.steps.map(callRecord)}:inferProcedure(referenceJob.title,[reference]);
    const record={id:randomUUID(),project:shortText(project,'project'),title:referenceJob.title,revision:1,createdAt:now(),activeVersion:null,
      cases:[reference],failures,versions:[{version:1,spec,createdAt:now(),parent:null,sourceJobIds:[baselineJobId||referenceJobId],validation:null}],history:[]};
    if (this.list().length>=60) throw fault('Procedure store is full (60 procedures).',409);
    this.db.prepare('INSERT INTO procedures VALUES(?,?,?)').run(record.id,1,JSON.stringify(record));
    return record;
  }
  async addCase(id,{referenceJobId,input={},role='holdout'}) {
    const p=this.get(id),example=await this.reference(referenceJobId,input,role);
    if(p.cases.length>=16) throw fault('A procedure can hold at most 16 frozen cases.',409);
    if(p.cases.some(c=>c.jobId===referenceJobId || canonical(c.input)===canonical(example.input))) throw fault('A frozen case already uses this job or input.',409);
    p.cases.push(example);this.save(p);return p;
  }
  async propose(id,{spec, failureJobId}) {
    const p=this.get(id);
    if (p.versions.length>=4) throw fault('The three-revision budget has been used.',409);
    const failure=failureJobId?await this.failure(failureJobId):p.failures.at(-1);
    const previous=versionAt(p,p.activeVersion||p.versions.length);
    const baseline=replay(previous.spec,p.cases,this.connections);
    if (!failure && baseline.passed===baseline.total) throw fault('Attach a failed job or a reference case exposing a regression first.',409);
    const examples=p.cases.filter(c=>c.role!=='holdout');
    const candidate=spec??inferProcedure(p.title,examples);
    if (Buffer.byteLength(JSON.stringify(candidate))>24576) throw fault('Procedure specification exceeds 24 KiB.',413);
    for (const c of p.cases) compileWorkflow(candidate,c.input,this.connections);
    if (failure && !p.failures.some(x=>x.jobId===failure.jobId)) p.failures.push(failure);
    const v={version:p.versions.length+1,spec:candidate,createdAt:now(),parent:previous.version,diagnosis:failure??{reason:'Frozen replay mismatch',jobIds:baseline.results.filter(r=>!r.pass).map(r=>r.jobId)},sourceJobIds:examples.map(c=>c.jobId),origin:spec?'edited':'inferred',validation:null};
    p.versions.push(v);this.save(p);return p;
  }
  async inspectContracts(cases) {
    const contracts={},catalog=new Map();
    for (const c of cases) for (const step of c.calls) {
      const key=step.serverId+'/'+step.toolName;
      if(Object.hasOwn(contracts,key))continue;
      const conn=this.connections.find(x=>x.id===step.serverId);
      if(!conn)throw fault('A required server is no longer configured.',409);
      if(!catalog.has(conn.id)) catalog.set(conn.id,await this.adapter.inspect(conn.id));
      const tool=catalog.get(conn.id).find(x=>x.name===step.toolName);
      if(!tool||policyForTool(tool,conn.allowReadOnlyTools)!=='read')throw fault('A required tool is unavailable or no longer approved for automatic reads.',409);
      contracts[key]=contractFingerprint(conn,tool);
    }
    for (const c of cases) for (let i=0;i<c.calls.length;i++) {
      const step=c.calls[i];
      if (contracts[step.serverId+'/'+step.toolName]!==c.evidence[i].contract) throw fault('A reference tool contract changed. Capture a fresh reference and create a new procedure.',409);
    }
    return contracts;
  }
  evaluation(p,version) {
    const candidate=versionAt(p,version),baselineNumber=p.activeVersion||candidate.parent||1;
    const baseline=replay(versionAt(p,baselineNumber).spec,p.cases,this.connections);
    const result=replay(candidate.spec,p.cases,this.connections);
    const regressions=result.results.filter((entry,i)=>!entry.pass && baseline.results[i].pass).length;
    const bootstrap=version===1 && p.activeVersion===null;
    const revalidation=version===p.activeVersion;
    const examples=p.cases.filter(c=>c.role!=='holdout'),holdouts=p.cases.filter(c=>c.role==='holdout');
    const requiresHoldout=version>1||hasBindings(candidate.spec);
    const independent=holdouts.filter(c=>examples.every(ex=>canonical(c.calls)!==canonical(ex.calls)));
    const branches=candidate.spec.decision?.branches??[];
    const uncovered=branches.map((unused,index)=>index).filter(index=>!independent.some(c=>
      result.results.some(r=>r.jobId===c.jobId && r.pass && r.branch===index)));
    const qualified=(!requiresHoldout || independent.length>0) && !uncovered.length;
    return {kind:'frozen_tool_trace_replay',version,baselineVersion:baselineNumber,candidate:result,baseline,regressions,
      branchCoverage:{total:branches.length,missingDistinctHoldouts:uncovered},
      requiresHoldout,examples:examples.length,holdouts:holdouts.length,distinctHoldouts:independent.length,
      eligible:qualified && result.passed===result.total && !regressions && (bootstrap || revalidation || result.passed>baseline.passed)};
  }
  async promote(id,{version,rollback=false}) {
    const p=this.get(id),selected=versionAt(p,version),evaluation=this.evaluation(p,version),policy=this.policy(p.project);
    if(rollback) {
      if(!selected.firstPromotedAt || p.activeVersion===version || !evaluation.candidate.passed)throw fault('Rollback requires a previously active version with at least one passing reference.',409);
    } else if(!evaluation.eligible) {
      if(evaluation.branchCoverage.missingDistinctHoldouts.length)throw fault('Capture a distinct passing held-out reference job for each decision branch.',409);
      if(evaluation.requiresHoldout && !evaluation.distinctHoldouts)throw fault('Add a different successful job as a held-out case. It must exercise different calls or arguments from the synthesis examples.',409);
      throw fault('Promotion rejected: every frozen case must pass with no regressions and an improvement over the baseline.',409);
    }
    const changed=this.db.prepare('SELECT changed_at AS at FROM project_policy WHERE project=?').get(p.project);
    if(changed && p.cases.some(c=>!c.startedAt || c.startedAt<=changed.at))throw fault('Reference evidence predates the current policy. Run fresh read-only reference jobs and register a new procedure; the previous record remains available for audit.',409);
    const contracts=await this.inspectContracts(p.cases);
    if(this.policy(p.project)!==policy)throw fault('Project policy changed while evaluating the procedure.',409);
    const allowedCases=rollback && evaluation.candidate.passed!==evaluation.candidate.total ? evaluation.candidate.results.filter(item=>item.pass).map(item=>item.jobId) : null;
    selected.firstPromotedAt??=now();
    selected.validation={verifiedAt:now(),policyVersion:policy,cases:p.cases.length,contracts,allowedCases};
    if (p.activeVersion && p.activeVersion!==version) versionAt(p,p.activeVersion).supersededBy=version;
    delete selected.supersededBy;
    p.activeVersion=version;
    p.history.push({version,kind:rollback?'rollback':'promotion',at:now(),policy,passed:evaluation.candidate.passed});
    p.history=p.history.slice(-64);this.save(p);return p;
  }
  async prepareRun(id,input={}) {
    const p=this.get(id);
    if(!p.activeVersion||!this.validationCurrent(p))throw fault('Procedure requires review under the current project policy and frozen cases.',409);
    const v=versionAt(p,p.activeVersion);
    const inputs=checkInput(input);
    if(v.validation.allowedCases && !p.cases.some(c=>v.validation.allowedCases.includes(c.jobId) && canonical(c.input)===canonical(inputs)))throw fault('The restored revision is restricted to inputs with a passing frozen trace.',409);
    const plan=compileWorkflow(v.spec,inputs,this.connections);
    const contracts=await this.inspectContracts(p.cases);
    const ref={id,version:v.version,policyVersion:v.validation.policyVersion,revision:p.revision,contracts};
    if(plan.branch!==undefined)ref.branch=plan.branch;
    this.authorize(ref);
    return {plan,ref};
  }
  async run(id,{input={}},trigger=null) {
    const {plan,ref}=await this.prepareRun(id,input);
    if(trigger){
      ref.automation=trigger;
      this.authorize(ref);
      plan.requestId='recurring_'+trigger.schedule+'_'+trigger.slot;
    }
    const job=await this.jobs.create(plan,ref);
    if(trigger){
      this.authorize(ref);
      this.schedules.attach(ref,job.id);
    }
    if(job.status!=='draft')throw fault('This scheduled job already has an execution history.',409);
    await this.jobs.start(job.id);
    return {jobId:job.id,procedureId:id,version:ref.version};
  }
  authorize(ref) {
    if(ref.automation){
      if(!this.schedules)throw fault('Recurring procedure authority is unavailable.',409);
      this.schedules.authorize(ref);
    }
    const p=this.get(ref.id);
    if (p.activeVersion!==ref.version||this.policy(p.project)!==ref.policyVersion||!this.validationCurrent(p) ||p.revision!==ref.revision) throw fault('Procedure changed or was invalidated. Review before running more steps.',409);
  }
}
