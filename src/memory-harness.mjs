import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { activeProfile, initializeMemory, PROFILES, recallNotes, transaction } from './memory-recall.mjs';

const fixtureURL = new URL('../runtime/memory/recall-cases.v1.json', import.meta.url);
const suiteDigest = bytes => createHash('sha256').update(bytes).digest('hex');
const frozenSuiteHash = 'ce3b20215f14964920b4be3444ccf288d71a111b4d555eb579c9cc78222fbc7c';
function readFrozenSuite() {
  const bytes = readFileSync(fixtureURL);
  if (suiteDigest(bytes) !== frozenSuiteHash) throw new Error('Memory regression suite differs from its pinned revision');
  return bytes;
}

function runCases(db,cases,profile) {
  const results = cases.map(c => {
    const notes = recallNotes(db,{project:c.project,query:c.query},profile);
    const ids = notes.map(row => row.node_id);
    const success = c.required.length
      ? c.required.includes(ids[0]) && c.required.every(id => ids.includes(id)) && !(c.exclude ?? []).some(id => ids.includes(id))
      : ids.length === 0;
    return {id:c.id,success,ids,contextBytes:Buffer.byteLength(JSON.stringify(notes))};
  });
  return {passed:results.filter(x => x.success).length,count:results.length,contextBytes:results.reduce((n,x) => n+x.contextBytes,0),cases:results};
}

function noRegression(candidate,baseline) {
  return candidate.cases.every((c,index) => c.success || !baseline.cases[index].success)
    && candidate.contextBytes <= baseline.contextBytes;
}
function improves(candidate,baseline) {
  return candidate.passed > baseline.passed || candidate.contextBytes < baseline.contextBytes;
}

// Only the development rows are visible while comparing candidate settings.
function chooseCandidate(db,development,baseline,profiles) {
  const scores = profiles.map(profile => ({profile,...runCases(db,development,profile)}));
  const eligible = scores.filter(s => noRegression(s,baseline) && improves(s,baseline))
    .sort((a,b) => b.passed-a.passed || a.contextBytes-b.contextBytes || a.profile.localeCompare(b.profile));
  return {selected:eligible[0] ?? null,scores};
}

export function evaluateMemory(current, bytes = readFrozenSuite()) {
  const suite = JSON.parse(bytes);
  const dev = suite.cases.filter(c => c.split === 'development');
  const holdout = suite.cases.filter(c => c.split === 'holdout');
  if (!dev.length || !holdout.length || !Object.hasOwn(PROFILES,current)) throw new Error('Invalid memory evaluation');
  const db = new DatabaseSync(':memory:');
  try {
    initializeMemory(db);
    const add = db.prepare('INSERT INTO notes(node_id,project,text,created_at,supersedes) VALUES(?,?,?,?,?)');
    suite.notes.forEach((note,index) => add.run(note.id,note.project,note.text,new Date(Date.UTC(2026,0,1,0,index)).toISOString(),note.supersedes ?? null));
    const baseline = runCases(db,dev,current);
    const {selected,scores} = chooseCandidate(db,dev,baseline,Object.keys(PROFILES).filter(p => p !== current));
    const heldBaseline = runCases(db,holdout,current);
    const candidate = selected?.profile ?? null;
    const heldCandidate = candidate ? runCases(db,holdout,candidate) : null;
    const passed = !!heldCandidate && noRegression(heldCandidate,heldBaseline) && improves(heldCandidate,heldBaseline)
      && heldCandidate.passed === heldCandidate.count && selected.passed === selected.count;
    return {suiteVersion:suite.version,suiteHash:suiteDigest(bytes),current,candidate,eligible:passed,
      development:{baseline,candidates:scores},holdout:{baseline:heldBaseline,candidate:heldCandidate}};
  } finally { db.close(); }
}

export function promoteMemory(db) {
  return transaction(db, () => {
    const active = activeProfile(db);
    const report = evaluateMemory(active.profile);
    if (!report.eligible) return {changed:false,active,report};
    db.prepare(`INSERT INTO memory_profiles(profile,previous_revision,action,at,suite_hash,report)
      VALUES(?,?,'promoted',?,?,?)`).run(report.candidate,active.revision,new Date().toISOString(),report.suiteHash,JSON.stringify(report));
    return {changed:true,active:activeProfile(db),report};
  });
}

export function rollbackMemory(db) {
  return transaction(db, () => {
    const active=activeProfile(db);
    if (active.previous_revision == null) return {changed:false,active};
    const prior = db.prepare('SELECT * FROM memory_profiles WHERE revision=?').get(active.previous_revision);
    if (!prior || !Object.hasOwn(PROFILES,prior.profile)) throw new Error('Prior configuration unavailable');
    db.prepare(`INSERT INTO memory_profiles(profile,previous_revision,action,at,suite_hash,report)
      VALUES(?,?,'rolled_back',?,?,?)`).run(prior.profile,prior.previous_revision,new Date().toISOString(),prior.suite_hash,JSON.stringify({from:active.revision,restoredRevision:prior.revision}));
    return {changed:true,active:activeProfile(db)};
  });
}
