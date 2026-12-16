import {homedir} from 'node:os';
import path from 'node:path';
import {readFileSync,statSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {activeProfile,openMemory,recallNotes,recordSummary,redactNote,transaction} from '../src/memory-recall.mjs';
import {readConfig} from '../src/server.js';
import {indexNote,forgetVector,searchVectors} from '../src/memory-vectors.mjs';
import {bindContext,readContext,contextHistory} from '../src/memory-context.mjs';
import {evaluateCases,freezeCases,promoteCases,rollbackCases} from '../src/memory-project-evaluation.mjs';

const usage='node scripts/memory-project.mjs list|summary|index-vector|search-vectors|forget-vector|bind-context|query-context|history|freeze|evaluate|promote|rollback|forget-suite|redact --project NAME [--file JSON | --hash HASH | --source ID] [--uid UID] [--data-dir DIR]';
function fromFile(file) {
  if (!file || !statSync(file).isFile() || statSync(file).size>524288) throw Error('Choose a JSON file of at most 512 KiB');
  const raw=readFileSync(file,'utf8');
  if (Buffer.byteLength(raw)>524288) throw Error('Input exceeds 512 KiB');
  return JSON.parse(raw);
}
try {
  const {positionals,values}=parseArgs({allowPositionals:true,options:Object.fromEntries(['project','file','hash','source','uid','data-dir'].map(k=>[k,{type:'string'}]))});
  const command=positionals[0],project=values.project?.trim();
  if(!project || project.length>60 || positionals.length!==1) throw Error(usage);
  const dir=values['data-dir']??process.env.JARVIS_DATA_DIR??path.join(homedir(),'jarvis/data/server');
  const db=openMemory(dir.startsWith('~/') ? path.join(homedir(),dir.slice(2)) : path.resolve(dir),values.uid??'local-dev');
  try {
    let output;
    switch(command) {
    case 'list':
      output={active:activeProfile(db,project),suites:db.prepare('SELECT hash,title FROM memory_casebooks WHERE project=? ORDER BY rowid DESC').all(project),
        summaries:db.prepare('SELECT id FROM note_summaries WHERE project=? ORDER BY rowid DESC').all(project)};break;
    case 'history': output=contextHistory(db,{...fromFile(values.file),project});break;
    case 'index-vector': output=await indexNote(db,readConfig(),{...fromFile(values.file),project},transaction);break;
    case 'search-vectors': output=await searchVectors(db,readConfig(),{...fromFile(values.file),project},recallNotes);break;
    case 'forget-vector': output=forgetVector(db,{project,source:values.source},transaction);break;
    case 'bind-context': output=bindContext(db,{...fromFile(values.file),project},transaction);break;
    case 'query-context': output=readContext(db,{...fromFile(values.file),project});break;
    case 'summary': output=recordSummary(db,{...fromFile(values.file),project});break;
    case 'freeze': output=freezeCases(db,project,fromFile(values.file));break;
    case 'evaluate': output=evaluateCases(db,project,values.hash??'');break;
    case 'promote': output=promoteCases(db,project,values.hash??'');break;
    case 'rollback': output=rollbackCases(db,project);break;
    case 'forget-suite': output={removed:db.prepare('DELETE FROM memory_casebooks WHERE project=? AND hash=?').run(project,values.hash??'').changes};break;
    case 'redact': output=redactNote(db,{project,source:values.source});break;
    default: throw Error(usage);
    }
    console.log(JSON.stringify(output,null,2));
  } finally {db.close();}
} catch(error) { console.error(error.message);process.exitCode=1; }
