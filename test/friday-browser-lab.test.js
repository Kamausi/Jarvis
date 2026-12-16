import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {newSession,step,observe,evaluate,exportTrace,replay} from '../public/browser-lab.mjs';
import {referenceAction,evaluateBrowserLab} from '../scripts/evaluate-browser-lab.mjs';

async function walk(session,actions){for(const action of actions)session=await step(session,action);return session;}
const open=(id)=>({type:'open',id}),set=value=>({type:'set',value}),save={type:'save'};
test('independent deterministic replay across all tasks and seeds using only accessible controls',async()=>{
 for(const seed of [1,17,24,100]){
  const result=await evaluateBrowserLab({seed});assert.equal(result.passed,3);
  assert.deepEqual(result.rows.map(r=>r.actions),[4,4,5]);assert.ok(result.rows.every(r=>r.recovery&&r.othersUntouched));
 }
});
test('a stale save fails, refreshed goal is required, and recovered action succeeds',async()=>{
 let s=newSession('handoff',17);
 s=await walk(s,[{type:'project',id:'p2'},open('p2r3'),set('In review'),save]);
 assert.equal(s.events.at(-1).outcome,'stale_write_blocked');assert.equal(evaluate(s.state).pass,false);
 s=await walk(s,[{type:'refresh'},set('Done'),save]);assert.equal(evaluate(s.state).pass,true);
 assert.equal(evaluate(s.state).staleWriteBlocked,true);assert.deepEqual((await replay(exportTrace(s))).state,s.state);
});
test('undoing a collateral edit still fails the task; off-screen actions, arbitrary text and unsupported navigation are rejected',async()=>{
 let s=newSession('note',17);
 for(const action of [open('p2r1'),{type:'goto',url:'https://example.com'},{type:'script',command:'anything'},save])await assert.rejects(step(s,action),/unavailable/);
 s=await walk(s,[{type:'project',id:'p2'},open('p2r2'),set('Pinned'),save,set('Unpinned'),save,open('p2r1'),set('Pinned'),save]);
 assert.equal(evaluate(s.state).correctTarget,true);assert.equal(evaluate(s.state).othersUntouched,false);assert.equal(evaluate(s.state).pass,false);
});
test('trace checks detect a changed seed, deleted/reordered event, altered state digest and fabricated scores',async()=>{
 let s=newSession('queue',17);
 for(let i=0;i<4;i++)s=await step(s,referenceAction(observe(s.state)));
 const trace=exportTrace(s);assert.equal(trace.result.pass,true);
 for(const mutate of [t=>t.seed++,t=>t.events.splice(1,1),t=>t.events.reverse(),t=>t.events[1].after='fake',t=>t.events[1].action.type='save',t=>t.events[2].receipt='wrong',t=>t.result.pass=false]){
  const t=structuredClone(trace);mutate(t);await assert.rejects(replay(t));
 }
 assert.deepEqual((await replay(trace)).state,s.state);
});
test('hosted and Node-served entry points ship identical training controls and logic',async()=>{
 for(const name of ['browser-lab.html','browser-lab.mjs'])assert.deepEqual(await readFile(new URL('../public/'+name,import.meta.url)),await readFile(new URL('../dist/'+name,import.meta.url)));
});
test('model benchmark offers only numbered visible controls over loopback, rejects impossible actions and replays each task',async()=>{
 let seen=0;
 const server=createServer(async(req,res)=>{
  const parts=[];for await(const chunk of req)parts.push(chunk);
  assert.equal(req.url,'/v1/chat/completions');const body=JSON.parse(Buffer.concat(parts));
  const view=JSON.parse(body.messages[1].content);assert.ok(view.controls.every(c=>typeof c.name==='string'&&!Object.hasOwn(c,'action')));
  seen++;res.end(JSON.stringify({model:'local-fixture',choices:[{message:{content:'{"control":99999}'}}]}));
 });
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 try{
  const result=await promisify(execFile)(process.execPath,[new URL('../scripts/evaluate-browser-lab.mjs',import.meta.url).pathname,'--model-url','http://127.0.0.1:'+server.address().port,'--model','local-fixture']);
  const report=JSON.parse(result.stdout);assert.equal(report.passed,0);assert.equal(seen,3);assert.ok(report.rows.every(row=>row.actions===0&&/invalid control/.test(row.error)));
 }finally{await new Promise(ok=>server.close(ok));}
});
