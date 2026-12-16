import {countImprovements} from './regression-counts.mjs';
// The evaluator and its evidence live outside the data-only candidate policy.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { openMemory, transaction } from './memory-recall.mjs';

export const capabilities = Object.freeze({
  'system.diagnose': 'Read workspace counts and local service configuration.',
  'development.execute_task': 'Run a bounded transformation of supplied JSON records.',
  'memory.retrieve_episode': 'Reconstruct one project episode from live source records.',
  'research.investigate': 'Combine cited evidence from selected project episodes.',
  'android.execute_task': 'Propose one action for an explicitly supplied screenshot.'
});
const standard = {
  'system.diagnose':['diagnose','diagnostics'],
  'development.execute_task':['sum','filter','aggregate'],
  'memory.retrieve_episode':['episode'],
  'research.investigate':['investigate'],
  'android.execute_task':['screenshot']
};
const evaluatorVersion=1;
const finalBudget=5;
const defaultSuite = new URL('../runtime/specialists/verification-cases.json',import.meta.url);
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const fault = (message,status=400) => Object.assign(new Error(message),{status});
const words = value => ' '+value.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()+' ';
const known = key => Object.hasOwn(capabilities,key);

export function selectSpecialist(instruction, aliases={}) {
  const input=words(instruction);
  const matches=Object.keys(standard).filter(id=>[...standard[id],...(aliases[id]||[])].some(term=>input.includes(' '+term+' ')));
  return matches.length===1?matches[0]:null;
}

function validatedAliases(input) {
  if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).length>5) throw fault('Provide a routing alias object.');
  const aliases={};
  for(const [id,list] of Object.entries(input)) {
    if(!known(id) || !Array.isArray(list) || list.length>12 || list.some(term=>typeof term!=='string'||!/^[a-z][a-z0-9]*(?: [a-z0-9]+){0,4}$/.test(term)||term.length>64)) throw fault('Choose an existing specialist and up to twelve short lowercase phrases.');
    aliases[id]=[...new Set(list)].sort();
  }
  return aliases;
}

function loadSuite(config) {
  const suite=JSON.parse(readFileSync(config.specialistEvaluationFile || defaultSuite,'utf8'));
  const seen=new Set();
  if(!Number.isSafeInteger(suite.version)||suite.version<1) throw fault('Invalid evaluator version.',503);
  for(const split of ['development','heldout','audit']) {
    if(!Array.isArray(suite[split]) || suite[split].length<2 || suite[split].length>128)throw fault('Evaluator split is invalid.',503);
    for(const row of suite[split]){
      if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string'||!row[0].trim()||row[0].length>1024||(row[1]!==null&&!known(row[1]))||seen.has(words(row[0])))throw fault('Evaluator requires distinct, labelled cases.',503);
      seen.add(words(row[0]));
    }
  }
  return suite;
}

function withDb(config,uid,fn) {
  const db=openMemory(config.dataDir,uid);
  try{
    db.exec(`CREATE TABLE IF NOT EXISTS specialist_releases(version INTEGER PRIMARY KEY, parent INTEGER, aliases TEXT NOT NULL, seal TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS specialist_final_trials(suite TEXT NOT NULL, baseline INTEGER NOT NULL, candidate TEXT NOT NULL, PRIMARY KEY(suite,baseline,candidate));
      CREATE TABLE IF NOT EXISTS specialist_observations(id TEXT PRIMARY KEY, evidence TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS specialist_active(id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS specialist_evaluations(id TEXT PRIMARY KEY, at TEXT NOT NULL, verdict TEXT NOT NULL, report TEXT NOT NULL);
      INSERT OR IGNORE INTO specialist_active VALUES(1,0);`);
    return transaction(db,()=>fn(db));
  }finally{db.close();}
}

function log(db,verdict,report) {
  const id=randomUUID();
  db.prepare('INSERT INTO specialist_evaluations VALUES(?,?,?,?)').run(id,new Date().toISOString(),verdict,JSON.stringify(report));
  return {id,verdict,...report};
}

// Observation yields only the route, elapsed time and case position. The judge reads the protected labels itself.
function observe(cases,before,after) {
  const baseline=[],candidate=[],samples=[[],[]];
  
  for(let pass=0;pass<4;pass++)for(let i=0;i<cases.length;i++){
    const order=(pass+i)%2?[1,0]:[0,1];
    for(const side of order) {
      const start=performance.now(), aliases=side?after:before;
      const answer=selectSpecialist(cases[i][0],aliases);
      const ms=performance.now()-start;
      samples[side].push(ms);
      (side?candidate:baseline)[i]=answer;
    }
  }
  return {baseline,candidate,samples};
}

function judge(cases,{baseline,candidate,samples}) {
  const bits=observed=>cases.map((row,i)=>observed[i]===row[1]?'1':'0').join('');
  const {beforeCorrect,afterCorrect,regressions}=countImprovements(bits(baseline),bits(candidate));
  const durations=samples.map(s=>s.toSorted((a,b)=>a-b)[Math.floor(.95*(s.length-1))]);
  return {cases:cases.length,beforeCorrect,afterCorrect,regressions,baselineP95Ms:durations[0],candidateP95Ms:durations[1],timingStable:samples.every(side=>side.every(ms=>ms<=50))};
}

function active(db,suite) {
  let version=db.prepare('SELECT version FROM specialist_active WHERE id=1').get().version;
  while(version>0) {
    const row=db.prepare('SELECT * FROM specialist_releases WHERE version=?').get(version);
    let aliases,reason='release integrity';
    try {
      aliases=validatedAliases(JSON.parse(row.aliases));
      if(row.seal===hash([version,row.parent,aliases])) {
        const fails=suite.audit.some(([instruction,label])=>selectSpecialist(instruction,aliases)!==label);
        if(!fails)return {version,aliases};
        reason='audit cases';
      }
    }catch{}
    const fallback=row && Number.isSafeInteger(row.parent)&&row.parent>=0&&row.parent<version?row.parent:0;
    db.prepare('UPDATE specialist_active SET version=? WHERE id=1').run(fallback);
    log(db,'rolled_back',{version,fallback,reason,suiteVersion:suite.version,suiteHash:hash(suite)});
    version=fallback;
  }
  return {version:0,aliases:{}};
}

export function readSpecialistPolicy(config,uid) {
  const suite=loadSuite(config);
  return withDb(config,uid,db=>({...active(db,suite),recent:db.prepare('SELECT id,at,verdict,report FROM specialist_evaluations ORDER BY rowid DESC LIMIT 5').all().map(r=>({...r,report:JSON.parse(r.report)}))}));
}

export function evaluateSpecialistPolicy(config,uid,body) {
  if(!body || !Number.isSafeInteger(body.expectedVersion) || Object.keys(body).some(k=>!['expectedVersion','aliases'].includes(k)))throw fault('Provide aliases and the current expectedVersion.');
  const proposed=validatedAliases(body.aliases), suite=loadSuite(config);
  return withDb(config,uid,db=>{
    const current=active(db,suite);
    if(current.version!==body.expectedVersion)throw fault('The active routing version changed. Refresh before evaluating.',409);
    const suiteHash=hash(suite),candidateHash=hash(proposed);
    const developmentTrace=observe(suite.development,current.aliases,proposed);
    const development=judge(suite.development,developmentTrace);
    let heldoutTrace=null;
    const report={evaluatorVersion,baselineVersion:current.version,suiteVersion:suite.version,suiteHash,candidateHash,development};
    const finish=(verdict,extra={})=>{
      const receipt=log(db,verdict,{...report,...extra});
      const evidence={development:developmentTrace,heldout:heldoutTrace};
      db.prepare('INSERT INTO specialist_observations VALUES(?,?)').run(receipt.id,JSON.stringify(evidence));
      return receipt;
    };
    const improves=m=>m.regressions===0&&m.afterCorrect>m.beforeCorrect&&m.candidateP95Ms<=5;
    if(!development.timingStable)return finish('inconclusive');
    if(!improves(development))return finish('rejected');
    const trials=db.prepare('SELECT count(*) AS n FROM specialist_final_trials WHERE suite=?').get(suiteHash).n;
    if(trials>=finalBudget)throw fault('Held-out evaluation budget exhausted. The host operator can supply a fresh case set.',429);
    const first=db.prepare('INSERT OR IGNORE INTO specialist_final_trials VALUES(?,?,?)').run(suiteHash,current.version,candidateHash);
    if(!first.changes)throw fault('This revision already used its held-out evaluation for this baseline.',409);
    heldoutTrace=observe(suite.heldout,current.aliases,proposed);
    const heldout=judge(suite.heldout,heldoutTrace);
    report.heldout=heldout;
    if(!heldout.timingStable)return finish('inconclusive');
    if(!improves(heldout))return finish('rejected');
    const version=db.prepare('SELECT coalesce(max(version),0)+1 AS v FROM specialist_releases').get().v;
    db.prepare('INSERT INTO specialist_releases VALUES(?,?,?,?)').run(version,current.version,JSON.stringify(proposed),hash([version,current.version,proposed]));
    db.prepare('UPDATE specialist_active SET version=? WHERE id=1').run(version);
    const accepted=active(db,suite);
    return finish(accepted.version===version?'promoted':'rejected_after_audit',{version:accepted.version});
  });
}

// Replay the saved observations against the same operator-owned cases without running the candidate.
export function replaySpecialistEvaluation(config,uid,id) {
  const suite=loadSuite(config);
  return withDb(config,uid,db=>{
    const row=db.prepare('SELECT e.report,o.evidence FROM specialist_evaluations e JOIN specialist_observations o USING(id) WHERE id=?').get(id);
    if(!row)throw fault('Evaluation receipt unavailable.',404);
    const report=JSON.parse(row.report),evidence=JSON.parse(row.evidence);
    if(hash(suite)!==report.suiteHash||report.evaluatorVersion!==evaluatorVersion)throw fault('The original evaluation suite and evaluator version are required.',409);
    const splits=evidence.heldout?['development','heldout']:['development'];
    const matched=splits.every(split=>hash(judge(suite[split],evidence[split]))===hash(report[split]));
    return {id,matched,splits,suiteVersion:suite.version,evaluatorVersion};
  });
}
