// No actions, URLs, arguments or tool names are accepted from client metadata.
// Only the current typed message can authorize a lookup, never an attachment,
// saved passage, model output or earlier message.
import '../public/chat-conversions.js';
import '../public/chat-skills.js';
import {safeLookupText} from './chat-tool-loop.mjs';
import {readGoogle} from './chat-google.mjs';
import {runSpecialist} from './specialists.mjs';
import {researchSearch} from './research-index.mjs';
import {modelRecommendation} from './model-registry-api.mjs';
const {route,local}=globalThis.JarvisChatSkills;
const google={check_calendar:'calendar',check_mail:'mail'};
const errors={
  check_calendar:'I couldn’t read your calendar.',check_mail:'I couldn’t check your unread count.',
  list_tasks:'Your task list is unavailable.',workspace_summary:'I couldn’t read this workspace.',
  get_weather:'The weather service is unavailable.',search_research:'I couldn’t read the saved research index.',
  model_recommendation:'No registry recommendation is available for this account.',
  model_status:'The model server is unavailable.',calculate:'I couldn’t evaluate that expression.',
  local_time:'I couldn’t read the clock.',convert_units:'I couldn’t convert that quantity.'
};
const line=s=>String(s).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,240);
export function createSkillTurn({request,config,user,store,status,modelStatus,googleRead=readGoogle,weatherFetch=fetch}){
  if(typeof request?.message!=='string'||!request.message.trim()||request.message.length>4000)return;
  const intents=route(request.message);
  if(!intents.length)return;
  const uid=user.uid, cache=new Map();
  let auth,first=true;
  const onStatus=async (s,signal)=>{signal?.throwIfAborted();await status?.(s,signal);};
  async function handle(intent,signal){
    const {name,args}=intent;
    const kind=google[name];
    if(kind){
      const result=await googleRead({config,uid,kind,day:args.day,signal});
      if(result.auth){
        if(!auth)auth=result.auth;
        return kind==='calendar'?'Connect Google Calendar to check your schedule.':'Connect Gmail to check the unread count in your inbox.';
      }
      return result.text;
    }
    if(name==='list_tasks'){
      const {workspace}=await store.getWorkspace(uid);
      const open=workspace.tasks.filter(x=>!x.done);
      if(!open.length)return 'You have no open tasks in this workspace.';
      return `You have ${open.length} open task${open.length===1?'':'s'}${open.length>10?' (first 10 shown)':''}.\n`+
        open.slice(0,10).map(t=>'• '+line(t.text)).join('\n');
    }
    if(name==='workspace_summary'){
      const {result:v}=await runSpecialist(config,store,uid,{capability:'system.diagnose',instruction:'Report workspace counts.'},signal);
      return `Workspace revision ${v.revision} has ${v.tasks} task${v.tasks===1?'':'s'} and ${v.messages} saved message${v.messages===1?'':'s'}.`;
    }
    if(name==='model_recommendation'){
      const advice=modelRecommendation(config,user);
      return advice.selectedId?`The registry recommends ${line(advice.name)} on ${line(advice.route)}. It passed ${advice.passed.split('1').length-1} of ${advice.passed.length} checks on ${advice.at.slice(0,10)}. Chat routing is unchanged.`:'The registry has no verified recommendation yet.';
    }
    if(name==='model_status'){
      const s=await modelStatus(config,request.inferenceScope);
      return s.available?`JARVIS local API is online. ${line(s.backend)} is ready${s.model?' with '+line(s.model):''}.`:'JARVIS local API is online. No local inference service is currently ready.';
    }
    if(name==='search_research'){
      const project=request.memoryProject??'JARVIS';
      const {results}=await researchSearch(config,uid,{query:args.query,project,limit:3,provider:'local'});
      return results.length?results.map(x=>`${line(x.title)} (${line(x.status)})\n${line(x.excerpt)}\n${line(x.url)}`).join('\n\n'):`I found no matching saved research in ${line(project)}.`;
    }
    if(['get_weather','local_time','calculate','convert_units'].includes(name))return local(intent,{signal,fetch:weatherFetch,timeZone:config.chatTimeZone});
    throw Error('Unsupported lookup.');
  }
  async function execute(input,signal){
    signal?.throwIfAborted();
    const intent=intents.find(t=>t.name===input.name);
    if(!intent)throw Error('Unselected lookup.');
    // Use the frozen intent rather than any model-provided values.
    if(!cache.has(intent.name))cache.set(intent.name,(async()=>{
      if(!first)await onStatus(intent.status,signal);
      first=false;
      try{
        const text=await handle(intent,signal);
        signal?.throwIfAborted();
        if(typeof text==='string'&&text.trim())return safeLookupText(intent.name,text.slice(0,3500));
      }catch{signal?.throwIfAborted();}
      return errors[intent.name]||'The requested information is unavailable.';
    })());
    return cache.get(intent.name);
  }
  const prime=intents.filter(i=>google[i.name]);
  return {intents,execute,
    async prepare(signal){
      await onStatus((prime[0]||intents[0]).status,signal);
      // Resolve authorization before giving any model the turn. A consent URL
      // travels only as a dedicated response field and is never a tool result.
      for(const i of prime){await execute(i,signal);if(auth)break;}
      // The model cannot invent account details or ingest event titles.
      // For any Google turn, compose the final answer directly from facts.
      return prime.length>0;
    },
    async direct(onDelta,signal){
      const results=[];
      for(const i of intents){
        if(auth&&google[i.name]&&!cache.has(i.name))continue;
        results.push(await execute(i,signal));
      }
      signal?.throwIfAborted();
      const reply=results.join('\n\n');
      if(onDelta)await onDelta(reply,signal);
      return {reply,usage:{mode:'builtin',backend:'JARVIS',model:null,finishReason:'stop'},...(auth?{auth}:{})};
    }
  };
}
