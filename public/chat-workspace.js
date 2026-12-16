// The normal Tasks page and Chat use the same storage and revision contract.
// Keep account records out of the device draft even during an identity change.
(function(root){
  'use strict';
  const key='jarvis.shell.tasks.v1';
  function validate(tasks){
    if(!Array.isArray(tasks)||tasks.length>200)throw Error('Open Tasks and check the saved list.');
    const ids=new Set();
    return tasks.map(row=>{
      if(!row||typeof row.text!=='string'||!row.text.trim()||row.text.length>160||
        typeof row.id!=='string'||!row.id||row.id.length>128||ids.has(row.id)||typeof row.done!=='boolean')
        throw Error('I couldn’t verify the saved tasks.');
      ids.add(row.id);
      return {id:row.id,text:row.text,done:row.done};
    });
  }
  function device(){
    return validate(JSON.parse(root.localStorage.getItem(key)||'[]'));
  }
  function restore(){
    try{return device();}catch{return [];}
  }
  function saveDevice(before,next){
    if(JSON.stringify(device())!==JSON.stringify(validate(before)))throw Error('Tasks changed on this device. Reload the list and try again.');
    root.localStorage.setItem(key,JSON.stringify(validate(next)));
  }
  async function preview(intent,state,api,signal){
    const hosted=state.connected;
    const data=hosted?await api('/api/state','GET',undefined,true,signal):null;
    const tasks=hosted?validate(data.workspace.tasks):device();
    const revision=data?.revision;
    if(hosted&&(!Number.isSafeInteger(revision)||revision<0||!Array.isArray(data.workspace.messages)))throw Error('Check your JARVIS connection.');
    const proposal=root.JarvisChatTasks.propose(intent,tasks);
    const expires=Date.now()+300000;
    const token=state.token;
    const target=hosted?'your connected workspace':'this device only';
    return {
      label:proposal.label,reply:proposal.reply,target,
      async confirm(current){
        if(!proposal.label||!current()||state.token!==token||state.connected!==hosted||Date.now()>=expires)
          return 'That review has expired. Ask again to refresh it.';
        const id=root.crypto?.randomUUID?.()||'t-'+Date.now()+'-'+Math.random().toString(36).slice(2);
        const change=root.JarvisChatTasks.apply(proposal,tasks,id);
        let saved;
        if(hosted){
          // Use the revision from the preview. A concurrent update fails closed.
          try{
            saved=await api('/api/state','PUT',{expectedRevision:revision,workspace:{tasks:change.tasks,messages:data.workspace.messages}});
            if(saved.revision!==revision+1)throw Error();
          }catch(e){
            if(e.status===409||/revision/i.test(e.message))return 'Your workspace changed. Nothing was saved. Ask again to review the latest list.';
            return 'I couldn’t confirm the save. Check Tasks before trying again.';
          }
        }else{
          try{saveDevice(tasks,change.tasks);}
          catch(e){return /changed/.test(e.message)?e.message:'I couldn’t save on this device. Check your browser storage.';}
        }
        if(current()&&state.token===token&&state.connected===hosted){
          if(!hosted||!(state.revision>saved.revision)){
            state.tasks=change.tasks;
            if(hosted){state.revision=saved.revision;state.workspaceMessages=data.workspace.messages;}
          }
        }
        return change.reply+' Saved to '+target+'.';
      }
    };
  }
  root.JarvisChatWorkspace=Object.freeze({restore,saveDevice,preview,validate});
})(globalThis);
