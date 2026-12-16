import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { activeProfile, openMemory } from '../src/memory-recall.mjs';
import { evaluateMemory, promoteMemory, rollbackMemory } from '../src/memory-harness.mjs';

try {
  const {values,positionals} = parseArgs({allowPositionals:true,options:{uid:{type:'string',default:'local-dev'},'data-dir':{type:'string'}}});
  if (positionals.length !== 1 || !['status','evaluate','promote','rollback'].includes(positionals[0])) throw new Error('Usage: node scripts/memory-harness.mjs status|evaluate|promote|rollback [--data-dir PATH] [--uid UID]');
  const raw = values['data-dir'] ?? process.env.JARVIS_DATA_DIR ?? path.join(homedir(),'jarvis','data','server');
  const folder = raw === '~' ? homedir() : raw.startsWith('~/') ? path.join(homedir(),raw.slice(2)) : path.resolve(raw);
  const db = openMemory(folder,values.uid);
  try {
    const command=positionals[0],active=activeProfile(db);
    let result;
    if (command === 'status') result = {active,history:db.prepare('SELECT revision,profile,action,at,suite_hash FROM memory_profiles ORDER BY revision DESC LIMIT 30').all()};
    if (command === 'evaluate') result = evaluateMemory(active.profile);
    if (command === 'promote') result = promoteMemory(db);
    if (command === 'rollback') result = rollbackMemory(db);
    console.log(JSON.stringify(result,null,2));
  } finally { db.close(); }
} catch(error) { console.error(error.message);process.exitCode=1; }
