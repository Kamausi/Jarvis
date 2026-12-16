import { setTimeout as sleep } from 'node:timers/promises';
import { selectedImage, proposeGui } from './gui-model.mjs';
import { retrieveEpisode } from './memory-episodes.mjs';
import { capabilities, selectSpecialist, readSpecialistPolicy, evaluateSpecialistPolicy, replaySpecialistEvaluation } from './specialist-policy.mjs';

const allowed = {
  'system.diagnose':['workspace.counts'],
  'memory.retrieve_episode':['memory.episode.read'],
  'research.investigate':['memory.retrieve_episode'],
  'development.execute_task':['data.task.submit','data.task.read'],
  'android.execute_task':['android.propose']
};
const fault=(message,status=400)=>Object.assign(new Error(message),{status});
function keys(obj,names){
  if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!names.includes(k)))throw fault('Unexpected specialist input fields.');
}

export const specialistCatalog=Object.entries(capabilities).map(([id,description])=>({id,description,tools:allowed[id],maxDepth: id==='research.investigate'?2:1,grantsDeviceControl:false}));

export async function runSpecialist(config,store,uid,body,disconnected) {
  keys(body,['capability','instruction','input']);
  const {instruction,input={}}=body;
  if(typeof instruction!=='string'||!instruction.trim()||instruction.length>2400)throw fault('Give the specialist an instruction of up to 2400 characters.');
  const policy=body.capability==='auto'?readSpecialistPolicy(config,uid):null;
  const id=policy?selectSpecialist(instruction,policy.aliases):body.capability;
  if(!Object.hasOwn(capabilities,id))throw fault('Choose a specialist explicitly for this instruction.',422);
  const start=performance.now(), signal=AbortSignal.any([AbortSignal.timeout(12000),...(disconnected?[disconnected]:[])]), trace=[];
  function call(parent,operation) {
    signal.throwIfAborted();
    if(!allowed[parent]?.includes(operation) || trace.length>=8)throw fault('Specialist budget exceeded.',422);
    trace.push({parent,operation});
  }
  function episode(query){
    call('memory.retrieve_episode','memory.episode.read');
    return retrieveEpisode(config,uid,query);
  }
  let result,verification;
  switch(id) {
    case 'system.diagnose': {
      keys(input,[]);call(id,'workspace.counts');
      const snapshot=await store.getWorkspace(uid);
      if(!Number.isSafeInteger(snapshot.revision)||!Array.isArray(snapshot.workspace?.tasks)||!Array.isArray(snapshot.workspace?.messages))throw fault('The workspace snapshot is inconsistent.',503);
      result={revision:snapshot.revision,tasks:snapshot.workspace.tasks.length,messages:snapshot.workspace.messages.length,guiConfigured:!!config.gui};
      verification='workspace_snapshot'; break;
    }
    case 'memory.retrieve_episode': {
      keys(input,['project','episodeId','query','maxBytes']);result=episode(input);verification=result.verified?'source_records':'insufficient_evidence';break;
    }
    case 'research.investigate': {
      keys(input,['project','episodeIds','query']);
      const ids=input.episodeIds??[];
      if(!Array.isArray(ids)||ids.length>3||ids.some(id=>typeof id!=='string'||!id.trim())||(!ids.length&&!input.query))throw fault('Supply a project and one to three source IDs or a search query.');
      const sources=new Map(), episodes=[];
      for(const anchor of ids.length?[...new Set(ids)]:[null]){
        call(id,'memory.retrieve_episode');
        const retrieved=episode({project:input.project,...(anchor?{episodeId:anchor}:{}),...(input.query?{query:input.query}:{}),maxBytes:6000});
        episodes.push({episodeId:retrieved.episodeId,verified:retrieved.verified,omitted:retrieved.omitted});
        for(const item of retrieved.items)sources.set(item.sourceId,item);
      }
      result={project:input.project,episodes,sources:[...sources.values()].sort((a,b)=>a.occurredAt.localeCompare(b.occurredAt))};
      verification=episodes.every(e=>e.verified)?'source_records':'insufficient_evidence';break;
    }
    case 'development.execute_task': {
      keys(input,['id','operation','field','rows','value','direction']);
      const {submitDataTask,getDataTask}=await import('./data-tasks.mjs');
      call(id,'data.task.submit');
      let task=await submitDataTask(config,uid,input);
      for(let i=0;i<6 && ['queued','running'].includes(task.status);i++){
        await sleep(150*(i+1),null,{signal});call(id,'data.task.read');
        task=await getDataTask(config,uid,task.id);
      }
      result={taskId:task.id,status:task.status,verified:task.verified,...(task.verified?{result:task.result}:{}),...(task.error?{error:task.error}:{})};
      verification=task.verified?'independent_replay':task.status;break;
    }
    case 'android.execute_task': {
      keys(input,['frame']);if(!config.gui)throw fault('Configure the local GUI model in JARVIS first.',503);
      if(!input.frame)throw fault('Select a screenshot for this request.');
      call(id,'android.propose');
      const action=await proposeGui(config.gui,instruction,selectedImage(input.frame),[],signal);
      result={action,model:config.gui.model,deviceActionApplied:false};verification='proposal_schema_only';break;
    }
  }
  signal.throwIfAborted();
  return {capability:id,originalInstruction:instruction,mode:id==='research.investigate'?'delegated':'direct',policyVersion:policy?.version??null,
    verification,usage:{toolCalls:trace.length,elapsedMs:Math.round(performance.now()-start)},trace,result};
}

export async function specialistRoute(req,res,url,config,store,uid,send,read) {
  const path=url.pathname;
  if(req.method==='GET'&&path==='/api/specialists')return send(res,200,{capabilities:specialistCatalog});
  const replay=path.match(/^\/api\/specialists\/policy\/receipts\/([a-f0-9-]{36})\/replay$/);
  if(req.method==='GET'&&replay)return send(res,200,replaySpecialistEvaluation(config,uid,replay[1]));
  if(req.method==='GET'&&path==='/api/specialists/policy')return send(res,200,readSpecialistPolicy(config,uid));
  if(req.method==='POST'&&path==='/api/specialists/policy/evaluate')return send(res,200,evaluateSpecialistPolicy(config,uid,await read(req,8192)));
  if(req.method==='POST'&&path==='/api/specialists/run'){
    const body=await read(req,4400000),controller=new AbortController();
    const close=()=>controller.abort();res.once('close',close);
    try{return send(res,200,await runSpecialist(config,store,uid,body,controller.signal));}
    finally{res.off('close',close);}
  }
  throw fault('Missing specialist endpoint.',404);
}
