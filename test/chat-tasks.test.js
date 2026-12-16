import assert from 'node:assert/strict';
import test from 'node:test';
import '../public/chat-tasks.js';
import {normalizeWorkspace} from '../src/store.js';

const {parse,propose,apply}=globalThis.JarvisChatTasks;
const task=(id='a',text='Buy milk',done=false)=>({id,text,done});
const prep=(text,tasks)=>propose(parse(text),tasks);

test('only direct task commands create proposals, keeping the title as plain text',()=>{
  const samples=[
    ['Jarvis, add a task to test JARVIS','add','test JARVIS'],
    ['Add test JARVIS to my tasks','add','test JARVIS'],
    ['Add test JARVIS to my to do list','add','test JARVIS'],
    ['add a task: test my microphone','add','test my microphone'],
    ['Could you please create a new task called Check Mom’s phone?','add','Check Mom’s phone'],
    ['Put pick up café order on my to-do list','add','pick up café order'],
    ['finish task buy milk','complete','buy milk'],
    ['Complete my task: Buy milk','complete','Buy milk'],
    ['Mark the task Buy milk as done.','complete','Buy milk'],
    ['Mark my task to Buy milk as done.','complete','Buy milk'],
    ['Mark Buy milk complete','complete','Buy milk'],
    ['Please reopen task Buy milk','reopen','Buy milk'],
    ['Mark buy milk as incomplete','reopen','buy milk']
  ];
  for(const [msg,action,title] of samples)assert.deepEqual(parse(msg),{action,title},msg);
});

test('negation, examples, compound changes, unsupported reminders and code cannot authorize a task',()=>{
  for(const msg of [
    null,undefined,{},'', 'Thanks', 'Show my tasks','How do I add a task to pay bills?',
    'What if I mark Buy milk as done?', 'I finished task buy milk', 'Delete task Buy milk',
    'add 15 and 20','Add bread to my cart','Create a calendar event','Do not add a task to test',
    'Jarvis, don’t finish task buy milk', 'Add task: don’t call Tom', 'Mark Buy milk as not done',
    'Add task: check laundry tomorrow', 'Add task: phone Sam at 5pm','Add task buy snacks Friday',
    'Add task buy milk on 10/12/26','Add task buy milk in 10 minutes','Add task buy milk next week',
    'Add a task to my calendar', 'Add a task in Asana','Add task: Pay rent every month',
    'Add task buy milk and mark bread done', 'Complete task: buy bread then add a task for later',
    'Mark all tasks done', 'mark that one as done', 'complete task number 2','Add it to my tasks',
    'Add a task to my list','Add a task to my project','Mark as done','Add a task to do',
    'Add a task: https://invalid.test', 'Add a task: <img src=x>', 'Add a task: "Do something"',
    'Add task: \x60whoami\x60',"'finish task buy milk'",'Add task: do this\nComplete task: buy milk',
    'Add task: print()','Add task: test\u202e','Add task: buy milk; complete task clean',
    'Add task: '+'a'.repeat(161)
  ])assert.equal(parse(msg),null,String(msg));
});

test('no approval affordance for missing titles, ambiguous matches, full lists or no-ops',()=>{
  for(const [msg,list] of [
    ['Add task',[]],['Complete task',[]],['Reopen task',[]],
    ['Mark buy milk as done',[task('1','Buy milkshakes')]],
    ['Finish task buy milk',[task(),task('2','buy  milk',true)]],
    ['Add task: buy milk',[task()]],['Add task: buy milk',[task('1','BUY MILK',true)]],
    ['Finish task Buy milk',[task('a','Buy milk',true)]],['Reopen task Buy milk',[task()]],
    ['Add a task: new title',Array.from({length:200},(_,i)=>task(String(i),'A'+i))],
    ['Add a task: verify',[task(),task()]],['Add task: read',null],
    ['Add task: try again',[task('a','Buy books','no')]]
  ]){
    const input=parse(msg);
    assert.ok(input,msg);
    const proposal=propose(input,list);
    assert.ok(proposal.reply,msg);
    assert.equal(proposal.label,undefined,msg);
    assert.throws(()=>apply(proposal,list,'new'));
  }
});

test('explicit confirmation computes a new valid workspace list once, preserving unrelated tasks',()=>{
  let list=Object.freeze([Object.freeze(task())]);
  for(const [msg,label,done] of [
    ['Add test JARVIS to my tasks','Add task',false],
    ['Mark TEST JARVIS as done','Mark done',true],
    ['Reopen task test JARVIS','Reopen task',false]
  ]){
    const before=structuredClone(list);
    const p=prep(msg,list);
    assert.equal(p.label,label);
    assert.match(p.reply,/test JARVIS/);
    assert.ok(Object.isFrozen(p));
    const result=apply(p,list,'new');
    assert.throws(()=>apply(p,list,'new-id'));
    assert.deepEqual(list,before);
    assert.deepEqual(result.tasks,[task(),task('new','test JARVIS',done)]);
    assert.match(result.reply,/test JARVIS/);
    assert.deepEqual(normalizeWorkspace({tasks:result.tasks,messages:[]}).tasks,result.tasks);
    list=result.tasks;
  }
});

test('review locks the exact state and rejects substitutions, forged previews, invalid IDs and stale data',()=>{
  const list=[task()];
  for(const changed of [[],[task('b')],[task('a','Something else')],[task('a','Buy milk',true)],
    [task(),task('c','buy milk')],[task(),task('c','New')]]){
    const p=prep('Mark Buy milk as done',list);
    assert.throws(()=>apply(p,changed),/changed/);
  }
  const preview=prep('Add task: test microphone',list);
  assert.throws(()=>apply({...preview},list,'b'));
  for(const id of [undefined,null,'a','',3,'a'.repeat(129)]){
    assert.throws(()=>apply(prep('Add task: test microphone',list),list,id));
  }
  const added=prep('Add task: test microphone',list);
  list[0].text='Changed';
  assert.throws(()=>apply(added,list,'b'),/changed/);
});
