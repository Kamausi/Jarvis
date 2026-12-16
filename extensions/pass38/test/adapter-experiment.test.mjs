import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,stat,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {setTimeout as pause} from 'node:timers/promises';
import {createWorkbench} from '../server.mjs';
import {exportExamples} from '../../../scripts/export-adapter-examples.mjs';
const exec=promisify(execFile),py=new URL('../../../runtime/adapters/experiment.py',import.meta.url).pathname;

test('only selected, promoted read traces can be exported to private independent splits; model dependency failures do not create an adapter',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'jarvis-adapter-')),token='adapter-experiment-test',advert={name:'get_note',annotations:{readOnlyHint:true},inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id']}};
 const wb=createWorkbench({connections:[{id:'notes',url:'http://127.0.0.1:9999/mcp',allowReadOnlyTools:['get_note']}],adapter:{inspect:async()=>[advert],execute:async()=>({content:[{type:'text',text:'SECRET_RETURN_NEVER_EXPORT'}]})},secret:token,jobStore:join(dir,'jobs.json')});
 await new Promise(ok=>wb.server.listen(0,'127.0.0.1',ok));const origin='http://127.0.0.1:'+wb.server.address().port;
 const req=async(path,body,auth=token)=>{const r=await fetch(origin+'/api/'+path,{method:'POST',headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)});return {code:r.status,...await r.json()};};
 async function job(key){const job=await wb.jobs.create({title:'Retrieve a note',steps:[{id:'read',serverId:'notes',toolName:'get_note',args:{id:key}}]});await wb.jobs.start(job.id);
  for(let i=0;i<200;i++){if((await wb.jobs.get(job.id)).status==='completed')return job.id;await pause(5);}throw Error('timeout');}
 try{
  const a=await job('alpha'),b=await job('bravo'),c=await job('not_selected');
  const record=(await req('procedures',{project:'JARVIS',referenceJobId:a,input:{id:'alpha'}})).procedure;
  const path='procedures/'+record.id+'/';
  await req(path+'cases',{role:'holdout',referenceJobId:b,input:{id:'bravo'}});
  await req(path+'cases',{role:'holdout',referenceJobId:c,input:{id:'not_selected'}});
  const {procedure}=await req(path+'promote',{version:1});assert.ok(procedure);
  const selection={development:[a],heldout:[b],revision:procedure.revision};
  for(const body of [{...selection,heldout:[a]},{...selection,development:[b],heldout:[a]},{...selection,revision:1},{...selection,development:[]}]){
   assert.ok((await req(path+'adapter-examples',body)).code>=400);
  }
  assert.equal((await req(path+'adapter-examples',selection,'wrong')).code,401);
  const args=['--gateway',origin,'--procedure',record.id,'--revision',String(procedure.revision),'--development',a,'--heldout',b,'--out',join(dir,'export')];
  const saved=await exportExamples(args,{JARVIS_DEV_TOKEN:token});assert.equal(saved.heldout,1);
  await assert.rejects(exportExamples(args,{JARVIS_DEV_TOKEN:token}),/EEXIST/);
  const files=await Promise.all(['manifest.json','development.json','heldout.json'].map(async name=>{const f=join(saved.directory,name);assert.equal((await stat(f)).mode&511,384);return readFile(f,'utf8');}));
  assert.ok(!files.join('').includes('SECRET_RETURN'));assert.ok(!files.join('').includes('not_selected'));
  assert.ok(!files[1].includes('bravo'));assert.ok(!files[2].includes('alpha'));
  const out=await exec('python3',[py,'check','--dataset',saved.directory]);assert.equal(JSON.parse(out.stdout).disjoint,true);
  const base=join(dir,'base');await mkdir(base);await writeFile(join(base,'config.json'),'{}');await writeFile(join(base,'model.safetensors'),'stub');
  // -S deliberately runs without site-packages, independent of host installations.
  await assert.rejects(exec('python3',['-S',py,'train','--dataset',saved.directory,'--base',base,'--out',join(dir,'adapter')]),e=>/needs locally installed/.test(e.stderr));
  await assert.rejects(stat(join(dir,'adapter')),e=>e.code==='ENOENT');
  advert.annotations.readOnlyHint=false;assert.equal((await req(path+'adapter-examples',selection)).code,409);
 } finally {await wb.close();await rm(dir,{recursive:true,force:true});}
});

test('offline holdout comparison rejects shell tools, malformed or duplicate JSON, truncated generations, incorrect arguments and baseline ties',async()=>{
 const script=`import runpy,sys,json
m=runpy.run_path(sys.argv[1])
t={'get_note':{'type':'object','properties':{'id':{'type':'integer','minimum':1,'maximum':4}},'required':['id']}}
r={'source':'case','calls':[{'tool':'get_note','args':{'id':2}}]}
def gen(text,cut=False):return {'text':text,'truncated':cut}
match=gen('{"calls":[{"tool":"get_note","args":{"id":2}}]}')
bad=gen('{"calls":[{"tool":"get_note","args":{"id":1}}]}')
def grade(a,b):return m['comparison']([r],t,[a],[b])
assert grade(bad,match)['eligible'] and not grade(match,match)['eligible']
for text in ['{"calls":[{"tool":"run_shell","args":{}}]}','{"calls":[],"calls":[]}','{"calls":[{"tool":"get_note","args":{"id":true}}]}','{"calls":[{"tool":"get_note","args":{"id":5}}]}','partial {']:
 report=grade(bad,gen(text));assert not report['eligible'] and not report['cases'][0]['adapter']['valid']
assert not grade(bad,gen(match['text'],True))['eligible']
try:m['check_split']([{'source':'a','input':1,'calls':r['calls']}],[{'source':'b','input':2,'calls':r['calls']}])
except ValueError:pass
else:raise AssertionError('overlap')
print('gate checked')`;
 assert.match((await exec('python3',['-c',script,py])).stdout,/gate checked/);
});
