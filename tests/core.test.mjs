import test from 'node:test';
import assert from 'node:assert/strict';
import {rankCandidates,assembleContext,routeTriage} from '../src/agent-core.mjs';
import {GameSession} from '../src/game-adapter.mjs';
test('ranked fixed-option decision returns evidence and review for uncertainty',()=>{
 const r=rankCandidates('Search keeps timing out for everyone',[{id:'1',text:'search timeout on large organizations'},{id:'2',text:'billing update failure'}]);
 assert.equal(r.choice,'1');assert.ok(r.confidence>=0&&r.confidence<=1);assert.equal(r.engine,'local-lexical');assert.equal(r.reviewRequired,true);
});
test('cannot force confident auto action from ambiguous options',()=>{
 const r=rankCandidates('zebra geocache',[{id:'1',text:'red apple'},{id:'2',text:'blue berry'}]);assert.equal(r.choice,'none');assert.equal(r.reviewRequired,true);
});
test('context assembly stays within declared character budget and reports dropped sources',()=>{
 const a=assembleContext([{id:'a',content:'A'.repeat(200)},{id:'b',content:'B'.repeat(200)}],250);
 assert.ok(a.content.length<=250);assert.ok(a.used.length>=1);assert.ok(a.skipped.length>=1);
});
test('rejects duplicate candidate ids and forbidden choice types',()=>{
 assert.throws(()=>rankCandidates('test',[{id:'x',text:'a'},{id:'x',text:'b'}]));
 assert.throws(()=>rankCandidates('test',[{id:'../secret',text:'a'}]));
});
test('triage keeps external writes requiring review',()=>{
 const r=routeTriage('Send message to Sarah',[{id:'send',text:'send message to contact'}]);assert.equal(r.canWrite,false);
});
test('game adapter reset step state replay is deterministic and bounded',()=>{
 const g=new GameSession(); const first=g.reset();assert.equal(first.terminated,false);
 assert.deepEqual(first.observation.allowedActions.includes('right'),true);
 const step=g.step('right');assert.equal(step.observation.steps,1);
 assert.equal(g.state().trace.length,1);assert.equal(g.replay(g.state().trace).observation.steps,1);
 assert.throws(()=>g.step('launch_external_game'));
});
