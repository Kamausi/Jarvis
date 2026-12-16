import {PlannerSkills,readSkillRegistry} from './planner-skills.mjs';
import {policyForTool} from '../extensions/pass38/gateway-core.mjs';
import {validatePlan} from '../extensions/pass38/orchestrator.mjs';
import {contractFingerprint} from './workflow-contract.mjs';
import {checkArguments,scalarFields} from './workflow-dataflow.mjs';

const fail = (message,status=400) => { throw Object.assign(new Error(message),{status}); };
const domainTools = new Set(['get_info','get_status','get_time','list_notes','search_notes','get_note','list_documents','search_documents','get_document','list_projects','get_project','list_tasks','get_task']);
export const eligiblePlannerTool = name => domainTools.has(name);
const onlyKeys = (object,keys) => object && typeof object === 'object' && !Array.isArray(object) && Object.keys(object).every(k=>keys.includes(k));

export function plannerConfig(env) {
  if (!env.JARVIS_WORKFLOW_PLANNER_URL && !env.JARVIS_WORKFLOW_PLANNER_MODEL) return null;
  const origin = new URL(env.JARVIS_WORKFLOW_PLANNER_URL);
  if (!['http:','https:'].includes(origin.protocol) || !['127.0.0.1','[::1]'].includes(origin.hostname) ||
      origin.pathname!=='/' || origin.username || origin.password || origin.search || origin.hash) throw Error('Workflow planner URL must be a loopback HTTP origin.');
  const model = env.JARVIS_WORKFLOW_PLANNER_MODEL;
  if (typeof model!=='string' || !/^[\w./:-]{1,160}$/.test(model)) throw Error('Configure a local planner model identifier.');
  const skillMode=env.JARVIS_PLANNER_SKILL_MODE||'selected';
  if(!['off','full','selected'].includes(skillMode))throw Error('Choose a valid planner skill mode.');
  return {origin:origin.origin,model,skillMode,registryFile:env.JARVIS_PLANNER_SKILL_REGISTRY,requestLlamaCache:env.JARVIS_PLANNER_LLAMA_CACHE==='1'};
}

export function publicSchema(schema) {
  const fields=scalarFields(schema);
  return {type:'object',required:schema.required??[],properties:Object.fromEntries(Object.entries(fields).map(([name,field])=>
    [name,Object.fromEntries(Object.entries(field).filter(([key])=>!['title','description','default'].includes(key)))]))};
}

async function boundedReply(response) {
  if (!response.ok) { await response.body?.cancel();fail('The local planner returned HTTP '+response.status,502); }
  const reader=response.body?.getReader();
  if (!reader) fail('The local model returned an empty response.',502);
  const parts=[];let bytes=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done)break;
      bytes+=value.byteLength;
      if (bytes>65536) {await reader.cancel();fail('The local planner response is too large.',502);}
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } finally {reader.releaseLock();}
}

export class WorkflowPlanner {
  constructor(config,connections,adapter) {
    Object.assign(this,{config,connections,adapter});
    if(config)this.skills=new PlannerSkills(readSkillRegistry(config.registryFile));
  }
  get available() { return Boolean(this.config); }
  async propose(request) {
    if (!this.config) fail('Configure the local workflow planner on the gateway host.',503);
    if (!onlyKeys(request,['goal','serverId']) || typeof request.goal!=='string' || !request.goal.trim() || Buffer.byteLength(request.goal)>2000) fail('Enter a goal of up to 2,000 bytes and choose one configured server.');
    const connection=this.connections.find(c=>c.id===request.serverId);
    if (!connection) fail('Select a configured server.');
    const catalog=new Map(), methods=[];
    for (const tool of await this.adapter.inspect(connection.id)) {
      if (!eligiblePlannerTool(tool.name) || policyForTool(tool,connection.allowReadOnlyTools)!=='read') continue;
      let input,output;
      try {input=publicSchema(tool.inputSchema);output=tool.outputSchema?publicSchema(tool.outputSchema):undefined;}
      catch {continue;}
      if (catalog.has(tool.name)) fail('Ambiguous tool advertisement.',409);
      catalog.set(tool.name,tool);methods.push({name:tool.name,input,output});
    }
    if (!catalog.size) fail('The selected server has no eligible read tools for planning.',409);
    if(Buffer.byteLength(JSON.stringify(methods))>20000)fail('The server tool catalog exceeds the planner budget.',409);
    const system='Return only a JSON object with title and 1 to 8 ordered steps. Each step has id, toolName, args, optional depends_on and optional verify {pointer,equals}. Use only the provided document, note, project, task, time or status reads. Use named, declared primitive arguments. To pass an earlier structured scalar, use {"$result":{"step":"earlierId","pointer":"/field"}} as the entire argument and list that earlier ID in depends_on. If the goal cannot be met return {"unavailable":true}. Never issue calls or include shell, code, URLs or extra actions.';
    const selected=this.skills.resolve({goal:request.goal,toolNames:[...catalog.keys()],model:this.config.model,mode:this.config.skillMode});
    const prefix=selected.text?system+'\n\n'+selected.text:system;
    const receipt={...selected.receipt,reportedCachedPromptTokens:null,reportedPromptTokens:null};
    let reply;
    try {
      const response=await fetch(this.config.origin+'/v1/chat/completions',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        signal:AbortSignal.timeout(60000),body:JSON.stringify({model:this.config.model,stream:false,temperature:0,max_tokens:1300,...(this.config.requestLlamaCache?{cache_prompt:true}:{}),messages:[
          {role:'system',content:prefix},{role:'user',content:JSON.stringify({goal:request.goal.trim(),tools:methods})}]})});
      const envelope=await boundedReply(response);
      if (typeof envelope.model==='string' && envelope.model!==this.config.model) fail('The local server replied with a different model identifier.',502);
      const total=envelope.usage?.prompt_tokens,cached=envelope.usage?.prompt_tokens_details?.cached_tokens;
      if(Number.isSafeInteger(total)&&total>=0)receipt.reportedPromptTokens=total;
      if(Number.isSafeInteger(cached)&&cached>=0&&receipt.reportedPromptTokens!==null&&cached<=total)receipt.reportedCachedPromptTokens=cached;
      const content=envelope.choices?.[0]?.message?.content;
      if (typeof content!=='string'||Buffer.byteLength(content)>12000) fail('Invalid local model response.',502);
      reply=JSON.parse(content);
    } catch(error) { if(error.status)throw error;fail('The local planner is unavailable or returned invalid JSON.',502); }
    if (onlyKeys(reply,['unavailable']) && reply.unavailable===true) fail('The selected tools cannot satisfy this goal.',422);
    if (!onlyKeys(reply,['title','steps']) || typeof reply.title!=='string' || !Array.isArray(reply.steps) || !reply.steps.length || reply.steps.length>8) fail('The model returned an unsupported workflow.',422);
    const definitions=new Map();
    const rawSteps=reply.steps.map(step=>{
      if (!onlyKeys(step,['id','toolName','args','depends_on','verify']) || typeof step.id!=='string' || !catalog.has(step.toolName)) fail('The model selected an unsupported step or tool.',422);
      const tool=catalog.get(step.toolName);
      definitions.set(step.id,tool);
      return {...step,serverId:connection.id,readContract:contractFingerprint(connection,tool)};
    });
    let plan;
    try {
      plan=validatePlan({title:reply.title,steps:rawSteps},[connection]);
      for (const step of plan.steps) {
        const tool=definitions.get(step.id);
        checkArguments(step.args,tool.inputSchema,ref=>scalarFields(definitions.get(ref.step)?.outputSchema)[ref.field]?.type);
        if (step.verify) {
          const field=step.verify.pointer.slice(1);
          checkArguments({[field]:step.verify.equals},{...publicSchema(tool.outputSchema),required:[]});
        }
      }
    } catch(error) {fail('Invalid proposed workflow: '+error.message,422);}
    const steps=plan.steps.map(({id,toolName,serverId,readContract,args,depends_on,verify})=>({id,serverId,toolName,args,readContract,...(depends_on?{depends_on}:{}),...(verify?{verify}:{})}));
    return {plan:{title:plan.title,steps},model:this.config.model,skillContext:receipt};
  }
}
