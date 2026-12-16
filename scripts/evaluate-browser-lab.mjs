import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import {newSession,observe,step,evaluate,exportTrace,replay} from '../public/browser-lab.mjs';
import {plannerConfig} from '../src/workflow-planner.mjs';

export function referenceAction(view) {
 const pick=predicate=>view.controls.find(predicate)?.action;
 if(!view.project || !view.goal.includes(' in '+view.project+'.') && !view.goal.includes(' in '+view.project+' to ')){
   return pick(c=>c.action.type==='project' && (view.goal.includes(' in '+c.name+'.') || view.goal.includes(' in '+c.name+' to ')));
 }
 const title=view.goal.match(/“([^”]+)”/)[1];
 if(view.selected?.title!==title)return pick(c=>c.action.type==='open'&&c.name.startsWith(title+' ·'));
 if(view.selected.openedRevision!==view.selected.revision)return pick(c=>c.action.type==='refresh');
 const desired=view.goal.startsWith('Pin ')?'Pinned':view.goal.includes(' to Done.')?'Done':'In review';
 if(view.selected.draft!==desired)return pick(c=>c.action.type==='set'&&c.action.value===desired);
 return pick(c=>c.action.type==='save');
}

function localPolicy(config){
 return async function choose(view){
  const response=await fetch(config.origin+'/v1/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
   headers:{'content-type':'application/json'},body:JSON.stringify({model:config.model,stream:false,temperature:0,max_tokens:100,messages:[
     {role:'system',content:'You operate a synthetic records UI. Select exactly one available control matching the current goal. Reply with only JSON {"control":N}, using a zero-based integer index. Record revisions must be current before saving.'},
     {role:'user',content:JSON.stringify({...view,controls:view.controls.map(({role,name},index)=>({index,role,name}))})}]})});
  if(!response.ok){await response.body?.cancel();throw Error('Model returned HTTP '+response.status);}
  const reader=response.body.getReader();let size=0;const parts=[];
  try{
   for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>32000){await reader.cancel();throw Error('Model response too large.');}parts.push(value);}
  }finally{reader.releaseLock();}
  const envelope=JSON.parse(Buffer.concat(parts).toString('utf8'));
  if(envelope.model && envelope.model!==config.model)throw Error('Model identifier changed.');
  const choice=JSON.parse(envelope.choices?.[0]?.message?.content??'null');
  if(!choice||Object.keys(choice).length!==1||!Number.isSafeInteger(choice.control)||!view.controls[choice.control])throw Error('Model selected an invalid control.');
  return view.controls[choice.control].action;
 };
}

export async function evaluateBrowserLab({policy=referenceAction,label='deterministic reference',seed=17,maxSteps=16}={}){
 const rows=[];
 for(const scenario of ['note','queue','handoff']){
   let session=newSession(scenario,seed),error=null;
   const start=performance.now();
   while(session.events.length<maxSteps){
    try{session=await step(session,await policy(observe(session.state)));}
    catch(e){error=String(e.message).slice(0,180);break;}
    const score=evaluate(session.state);if(score.pass||!score.othersUntouched)break;
   }
   const trace=exportTrace(session);await replay(trace);
   rows.push({scenario,...trace.result,actions:trace.events.length,elapsedMs:Math.round(performance.now()-start),error,trace});
 }
 return {policy:label,seed,maxSteps,tasks:rows.length,passed:rows.filter(r=>r.pass).length,rows};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const {values}=parseArgs({options:{seed:{type:'string',default:'17'},'model-url':{type:'string'},model:{type:'string'},'max-steps':{type:'string',default:'16'}}});
  const seed=Number(values.seed),maxSteps=Number(values['max-steps']);
  if(!Number.isSafeInteger(maxSteps)||maxSteps<1||maxSteps>64)throw Error('Choose 1–64 actions per task.');
  const config=plannerConfig({JARVIS_WORKFLOW_PLANNER_URL:values['model-url'],JARVIS_WORKFLOW_PLANNER_MODEL:values.model});
  const report=await evaluateBrowserLab({seed,maxSteps,...(config?{policy:localPolicy(config),label:config.model}:{})});
  console.log(JSON.stringify(report,null,2));
 }catch(e){console.error(e.message);process.exitCode=1;}
}
