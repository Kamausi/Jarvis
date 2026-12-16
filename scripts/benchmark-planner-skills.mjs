import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {PlannerSkills,readSkillRegistry} from '../src/planner-skills.mjs';
import {plannerConfig,WorkflowPlanner} from '../src/workflow-planner.mjs';

const integer={type:'integer',minimum:1};
const cases=[
  ['note','Read note ID 12.','get_note',{id:12}],
  ['project','Look up project ID 9.','get_project',{id:9}],
  ['status','Check service readiness.','get_status',{}],
  ['document','Retrieve document ID 22.','get_document',{id:22}],
  ['clock','Get the time in America/Toronto.','get_time',{zone:'America/Toronto'}],
  ['task','Read task ID 17.','get_task',{id:17}]
];
const tools=cases.map(([, ,name,args])=>{
  const properties=Object.fromEntries(Object.keys(args).map(k=>[k,k==='id'?integer:{type:'string',maxLength:64}]));
  return {name,annotations:{readOnlyHint:true},inputSchema:{type:'object',properties,required:Object.keys(properties),additionalProperties:false}};
});
const connection={id:'bench',url:'http://127.0.0.1/',allowReadOnlyTools:tools.map(t=>t.name)};
export async function benchmarkPlannerSkills(args=process.argv.slice(2),env=process.env){
  const {values}=parseArgs({args,options:{'context-only':{type:'boolean'},rounds:{type:'string',default:'1'}}});
  const count=Number(values.rounds);
  if(!Number.isInteger(count)||count<1||count>10)throw Error('Use 1–10 rounds.');
  const config=values['context-only']?null:plannerConfig(env);
  if(!values['context-only']&&!config)throw Error('Configure a local workflow planner or specify --context-only.');
  const modes=['off','selected','full'], model=config?.model||'context-only';
  const registry=readSkillRegistry(env.JARVIS_PLANNER_SKILL_REGISTRY);
  const sessions=modes.map(skillMode=>({skillMode,loader:new PlannerSkills(registry),
    planner:config?new WorkflowPlanner({...config,skillMode},[connection],{inspect:async()=>tools}):null}));
  const rows=[];
  for(let round=0;round<count;round++){
    for(let index=0;index<cases.length;index++){
      const [id,goal,expected,args]=cases[index];
      for(let offset=0;offset<3;offset++){
        const {skillMode,loader,planner}=sessions[(offset+round+index)%3];
        const selection=loader.resolve({goal,model,mode:skillMode,toolNames:connection.allowReadOnlyTools}).receipt;
        const row={round:round+1,case:id,mode:skillMode,skillBytes:selection.bytes,skillRevisions:selection.skills,passed:null};
        if(planner){
          const started=performance.now();
          try{
            const draft=await planner.propose({goal,serverId:connection.id});
            const [step]=draft.plan.steps;
            row.passed=draft.plan.steps.length===1&&step.toolName===expected&&JSON.stringify(step.args)===JSON.stringify(args);
            row.promptTokens=draft.skillContext.reportedPromptTokens;
            row.cachedPromptTokens=draft.skillContext.reportedCachedPromptTokens;
          }catch(error){row.passed=false;row.error=String(error.message).slice(0,200);}
          row.elapsedMs=performance.now()-started;
        }
        rows.push(row);
      }
    }
  }
  const summary=modes.map(mode=>{
    const group=rows.filter(row=>row.mode===mode);
    return {mode,cases:group.length,skillBytes:group.reduce((sum,row)=>sum+row.skillBytes,0),
      accepted:config?group.filter(row=>row.passed).length:null};
  });
  return {suite:'jarvis-planner-skill-baseline-v1',model:config?.model??null,scope:config?'reviewed draft quality; no tool execution':'UTF-8 skill guidance only',summary,rows};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(await benchmarkPlannerSkills(),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
}
