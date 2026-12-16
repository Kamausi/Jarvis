import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {ConversationHost,conversationBudgets} from '../src/conversation-host.mjs';
import {fork} from 'node:child_process';
import {once} from 'node:events';

const session='session-project-1234',turn1='first-turn-fixture',turn2='second-turn-fixture';
async function until(check) {
  for(let i=0;i<150;i++){const result=await check();if(result)return result;await pause(10);}
  throw Error('Timed out waiting for a turn.');
}
async function listen(app){
  await new Promise(r=>app.listen(0,'127.0.0.1',r));
  return 'http://127.0.0.1:'+app.address().port;
}
const stop=app=>{app.closeAllConnections();return new Promise(r=>app.close(r));};
test('authenticated HTTP sessions resume from SQLite on a new Node instance and expose real vendor cache receipts',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'jarvis-session-'));
 const inputs=[];let held=null;
 const upstream=createServer(async(req,res)=>{
   const json=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
   if(req.url==='/health')return json({status:'ok'});
   if(req.url==='/v1/models')return json({data:[{id:'fixture'}]});
   const chunks=[];for await(const c of req)chunks.push(c);
   const body=JSON.parse(Buffer.concat(chunks));inputs.push(body);
   if(body.messages.at(-1).content==='hold'){held=res;return;}
   res.setHeader('Content-Type','text/event-stream');
   const content=body.messages.some(m=>m.role==='assistant')?'Restored':'Acknowledged';
   const usage={completion_tokens:3,prompt_tokens:20};
   if(content==='Restored')usage.prompt_tokens_details={cached_tokens:4};
   res.end('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:'stop'}],usage})+'\n\ndata: [DONE]\n\n');
 });
 const origin=await listen(upstream);let child;
 async function stopProcess(signal='SIGTERM'){
   const stopped=once(child,'exit');child.kill(signal);await stopped;
 }
 async function launch(){
   child=fork(new URL('fixtures/conversation-process.mjs',import.meta.url),[dir,origin],{execArgv:[],stdio:['ignore','ignore','ignore','ipc']});
   const [info]=await once(child,'message');
   const base='http://127.0.0.1:'+info.port;
   return async(method,suffix,body,auth=true)=>{
    const res=await fetch(base+'/api/sessions'+suffix,{method,headers:{...(auth?{Authorization:'Bearer host-fixture'}:{}),'Content-Type':'application/json'},
       ...(body?{body:JSON.stringify(body)}:{})});return {status:res.status,value:await res.json()};
   };
 }
 t.after(async()=>{if(child?.exitCode===null&&child?.signalCode===null)await stopProcess();if(held)held.destroy();await stop(upstream);await rm(dir,{recursive:true,force:true});});
 let call=await launch();
 assert.equal((await call('GET','',null,false)).status,401);
 assert.equal((await call('POST','',{title:'My experiment',id:session})).status,200);
 assert.equal((await call('POST','',{title:'Different',id:session})).status,409);
 assert.equal((await call('POST','',{title:'Bad',id:[session]})).status,400);
 const endpoint='/'+session;
 const first={id:turn1,message:'Remember the device route.'};
 assert.equal((await call('POST',endpoint+'/turns',first)).value.state,'running');
 await until(async()=>(await call('GET',endpoint)).value.turns.at(-1).state==='completed');
 let duplicate=await call('POST',endpoint+'/turns',first);
 assert.equal(duplicate.value.seq,1);assert.equal(duplicate.value.cache.reportedCachedPromptTokens,null);
 assert.equal((await call('POST',endpoint+'/suspend',{})).value.state,'suspended');
 await stopProcess('SIGKILL');call=await launch();
 assert.equal((await call('GET',endpoint)).value.session.state,'suspended');
 assert.equal((await call('POST',endpoint+'/turns',{id:turn2,message:'Continue'})).status,409);
 assert.equal((await call('POST',endpoint+'/resume',{})).status,200);
 assert.equal((await call('POST',endpoint+'/turns',{id:turn2,message:'Continue'})).status,202);
 const final=await until(async()=>{const turn=(await call('GET',endpoint+'?after=1')).value.turns[0];return turn?.state==='completed'&&turn;});
 assert.equal(final.reply,'Restored');assert.equal(final.cache.reportedCachedPromptTokens,4);
 assert.equal(final.cache.replayedTextBytes,Buffer.byteLength(first.message+'Acknowledged'));
 assert.deepEqual(inputs[1].messages.slice(1).map(m=>m.content),[first.message,'Acknowledged','Continue']);
 assert.equal(inputs.length,2);
 const abandoned='abandoned-turn-1234';
 await call('POST',endpoint+'/turns',{id:abandoned,message:'hold'});
 await until(()=>held);
 await stopProcess();call=await launch();
 assert.equal((await call('GET',endpoint)).value.turns.at(-1).state,'interrupted');
 assert.equal((await call('DELETE',endpoint)).status,200);
 assert.equal((await call('GET',endpoint)).status,404);
});

test('shared host enforces scoped IDs, admission budgets and fencing of stale completions after recovery',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'jarvis-fence-')),resolvers=[];
 const config={dataDir:dir,conversationBudgets:conversationBudgets({}, {sessionContextBytes:1024,sessionHostBytes:1024})};
 const generate=()=>new Promise(resolve=>resolvers.push(resolve));
 const a=new ConversationHost(config,generate),b=new ConversationHost(config,generate);
 t.after(async()=>{a.close();b.close();await rm(dir,{recursive:true,force:true});});
 a.open('one',{id:session,title:'One'});b.open('two',{id:session,title:'Two'});
 assert.equal(a.list('one')[0].title,'One');assert.equal(a.list('two')[0].title,'Two');
 assert.throws(()=>a.read('three',session,0),e=>e.status===404);
 a.start('one',session,{id:turn1,message:'a'.repeat(800)});
 assert.throws(()=>b.start('two',session,{id:turn1,message:'b'.repeat(500)}),e=>e.status===429);
 assert.throws(()=>a.start('one',session,{id:turn2,message:'x'}),e=>e.status===429);
 assert.throws(()=>a.setState('one',session,'removed'),e=>e.status===409);
 assert.throws(()=>b.start('two',session,{id:turn2,message:'x'.repeat(1200)}),e=>e.status===413);
 assert.equal(b.read('two',session,0).turns.length,0);
 // Represent the lease of a killed process without a wall-clock 45-second test.
 a.db.prepare('UPDATE host_turn SET lease=0 WHERE uid=?').run('one');
 assert.equal(b.read('one',session,0).turns[0].state,'interrupted');
 b.start('one',session,{id:turn1},true);
 resolvers[0]({reply:'stale',usage:{}});await pause(15);
 assert.equal(a.read('one',session,0).turns[0].state,'running');
 resolvers[1]({reply:'new',usage:{promptTokens:10,cachedPromptTokens:0}});
 await until(()=>b.read('one',session,0).turns[0].state==='completed');
 assert.equal(b.read('one',session,0).turns[0].reply,'new');
 assert.equal(b.read('one',session,0).turns[0].cache.reportedCachedPromptTokens,0);
 const next=b.start('one',session,{id:turn2,message:'new'.repeat(200)});
 assert.equal(next.contextBytes,0);
 // A different user can reuse the same stable IDs. The first user's text never enters their context.
 const other=a.start('two',session,{id:turn1,message:'small'});assert.equal(other.contextBytes,0);
 resolvers[2]({reply:'ok'});resolvers[3]({reply:'other'});
 await until(()=>a.read('two',session,0).turns[0].state==='completed');
 assert.deepEqual(a.read('two',session,0).turns.map(turn=>turn.reply),['other']);
});
