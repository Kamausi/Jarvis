// A typed task request can produce a preview. Only the caller's confirmation
// handler may apply it. This module has no persistence, network or model access.
(function(root){
  'use strict';
  const pending=new WeakMap();
  const unsafe=/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069"\x60“”«»‘<>{}[\]\\();|&]|(?:^|\s)['’]|['’](?:\s|$)|https?:|\/\//i;
  const compound=/\b(?:and|or|also|then|but|except|unless|if|without|never|not|dont|no|ignore|instead|before|after|as well as)\b|n['’]t\b|[?!,]|\.\s/i;
  const scheduled=/\b(?:today|tomorrow|tonight|yesterday|daily|weekly|monthly|yearly|every|each|mornings?|evenings?|afternoons?|noon|midnight|weekends?|due|remind|reminder|schedule|alarm|calendar|(?:next|this) (?:week|month|year)|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b|\b(?:by|at|on|in|for) (?:\d|(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten) (?:hour|minute|day|week|month))|\b\d{1,4}(?:[-/:]\d|\s*[ap]\.?m\b)/i;
  const vague=/^(?:(?:the|my|your) )?(?:it|that|this|these|those|them|everything|something|all|all tasks|tasks?|to|one|as|do|list|project|(?:this|that|last|first|next|other) (?:one|task)|(?:number )?#?\d+)$/i;
  const explicitTask=/^(?:(?:my|the) )?task(?: (?:called|named|titled|to)\b)?(?:\s*:\s*| |$)/i;
  const clean=s=>s.trim().replace(/\s+/g,' ');
  const key=s=>clean(s).normalize('NFC').toLowerCase();
  function validTitle(s){
    return typeof s==='string'&&s.length<=160&&s===clean(s)&&!unsafe.test(s)&&
      !compound.test(s)&&!scheduled.test(s)&&!vague.test(s)&&
      (!s||/[\p{L}\p{N}]/u.test(s))&&!/:|^(?:in|on|to|into|for|from) |^(?:all|these|those|both|another) tasks?\b/i.test(s);
  }
  function parse(text){
    if(typeof text!=='string'||text.length>512||unsafe.test(text))return null;
    const q=clean(text).replace(/^(?:(?:hey |hi )?jarvis[:,]? )?(?:please )?(?:(?:would|can|could|will) you )?(?:please )?/i,'')
      .replace(/[.!?]$/,'').replace(/,? please$/i,'').trim();
    let m,action,title;
    if((m=q.match(/^(?:add|put) (.+?) (?:to|on|onto) (?:my |the )?(?:tasks|(?:task|to[ -]?do) list|to[ -]?dos)$/i))){
      action='add';title=m[1];
      if(/^(?:(?:a|the|my) )?(?:new )?task\b/i.test(title))return null;
    }else if((m=q.match(/^(?:add|create|make) (?:a )?(?:new )?(?:task|to-?do)\b(?: (?:to|called|named|titled)\b)?(?:\s*:\s*| |$)(.*)$/i))){
      action='add';title=m[1];
    }else if((m=q.match(/^(complete|finish|check off|re-?open) (.+)$/i))&&explicitTask.test(m[2])){
      action=/^re/i.test(m[1])?'reopen':'complete';
      title=m[2].replace(explicitTask,'');
    }else if((m=q.match(/^mark (.+?) (?:as )?(done|completed?|incomplete|open|undone)$/i))){
      action=/^(?:open|incomplete|undone)$/i.test(m[2])?'reopen':'complete';
      title=m[1].replace(explicitTask,'');
    }else return null;
    title=title.trim();
    if(!validTitle(title))return null;
    return Object.freeze({action,title});
  }

  // Match the workspace limits in src/store.js. Compare all rows again before
  // committing, including deleted, renamed, reordered and newly inserted rows.
  function snapshot(tasks){
    if(!Array.isArray(tasks)||tasks.length>200)return null;
    const seen=new Set(),rows=[];
    for(const task of tasks){
      if(!task||typeof task.id!=='string'||!task.id||task.id.length>128||seen.has(task.id)||
        typeof task.text!=='string'||!task.text.trim()||task.text.length>160||typeof task.done!=='boolean')return null;
      seen.add(task.id);
      rows.push([task.id,task.text,task.done]);
    }
    return JSON.stringify(rows);
  }
  function propose(intent,tasks){
    const {action,title}=intent||{};
    if(!['add','complete','reopen'].includes(action)||!validTitle(title))
      return {reply:'Ask for one task change at a time.'};
    if(!title)return {reply:action==='add'?'What should the task be called? Try “Add a task to test the microphone”.':
      'Include the exact task title. Try “'+(action==='complete'?'Finish':'Reopen')+' task test the microphone”.'};
    const initial=snapshot(tasks);
    if(!initial)return {reply:'I couldn’t verify this task list. Open Tasks to check it.'};
    const matches=tasks.filter(t=>key(t.text)===key(title));
    if(matches.length>1)return {reply:'Several tasks have that title. Choose the right one in Tasks.'};
    const target=matches[0];
    const add=action==='add',done=action==='complete';
    if(add){
      if(target)return {reply:target.done?'That task is already complete. You can ask to reopen it by title.':'That task is already on your list.'};
      if(tasks.length===200)return {reply:'This list already has 200 tasks. Make room in Tasks before adding another.'};
    }else{
      if(!target)return {reply:'I couldn’t find a task with that exact title. Check the title in Tasks and try again.'};
      if(target.done===done)return {reply:done?'That task is already complete.':'That task is already open.'};
    }
    const name=add?title:clean(target.text);
    const proposal=Object.freeze({
      reply:add?'Add “'+name+'” to your tasks?':done?'Mark “'+name+'” as done?':'Reopen “'+name+'”?',
      label:add?'Add task':done?'Mark done':'Reopen task'
    });
    pending.set(proposal,{initial,add,done,name,id:target?.id});
    return proposal;
  }
  function apply(proposal,tasks,newId){
    const change=pending.get(proposal);
    if(!change)throw Error('Please review the task again.');
    pending.delete(proposal);
    if(snapshot(tasks)!==change.initial)throw Error('Your task list changed. Review the task again.');
    const {add,done,name,id}=change;
    if(add&&(typeof newId!=='string'||!newId.trim()||newId.length>128||tasks.some(t=>t.id===newId)))
      throw Error('I couldn’t assign a unique task ID. Try again.');
    const next=tasks.map(t=>({...t,...(!add&&t.id===id?{done}:{})}));
    if(add)next.push({id:newId,text:name,done:false});
    return {tasks:next,reply:(add?'Added':done?'Completed':'Reopened')+' “'+name+'”.'};
  }
  root.JarvisChatTasks=Object.freeze({parse,propose,apply});
})(globalThis);
