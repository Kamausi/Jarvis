import {eligiblePlannerTool,publicSchema} from './workflow-planner.mjs';
import {canonical,contractFingerprint} from './workflow-contract.mjs';
import {checkArguments} from './workflow-dataflow.mjs';
import {fault,checkInput} from './workflow-compiler.mjs';
import {policyForTool} from '../extensions/pass38/gateway-core.mjs';

export async function adapterExamples(procedures,id,selection){
 if(!selection || typeof selection!=='object' || Object.keys(selection).some(k=>!['development','heldout','revision'].includes(k)))throw fault('Select development and held-out job IDs explicitly.');
 const selected=[selection.development,selection.heldout];
 if(selected.some(list=>!Array.isArray(list)||list.length<1||list.length>15||list.some(value=>typeof value!=='string'||!/^[0-9a-f-]{36}$/.test(value))))throw fault('Choose at least one frozen job ID per split and at most 15.');
 const ids=selected.flat();if(new Set(ids).size!==ids.length)throw fault('Development and held-out jobs must be distinct.');
 const proc=procedures.get(id),version=proc.versions.find(v=>v.version===proc.activeVersion);
 if(!version || proc.revision!==selection.revision || !procedures.validationCurrent(proc))throw fault('Review and select the current promoted procedure revision.',409);
 const def=new Map(),connections=new Set(),seenInputs=new Set(),seenLabels=new Set(),dev=[],heldout=[];
 const selectedCases=ids.map(jobId=>{
  const c=proc.cases.find(item=>item.jobId===jobId);
  if(!c || (version.validation.allowedCases && !version.validation.allowedCases.includes(jobId)))throw fault('Select approved frozen cases for this procedure.',409);
  return c;
 });
 const toolCatalog=new Map();
 for(const [i,c] of selectedCases.entries()){
  const isDevelopment=i<selection.development.length;
  if(isDevelopment ? c.role==='holdout' : c.role!=='holdout')throw fault('Each selected job must retain its original split.',409);
  if(!c.calls.length||c.calls.length>8)throw fault('Selected examples must contain 1–8 supported reads.');
  const calls=[];
  for(const [j,step] of c.calls.entries()){
   const connection=procedures.connections.find(conn=>conn.id===step.serverId);
   connections.add(step.serverId);
   if(connections.size>1 || !connection || !eligiblePlannerTool(step.toolName))throw fault('Examples must use supported reads from one configured server.',409);
   if(!toolCatalog.has(step.serverId))toolCatalog.set(step.serverId,await procedures.adapter.inspect(step.serverId));
   const tool=toolCatalog.get(step.serverId).find(tool=>tool.name===step.toolName);
   if(!tool||policyForTool(tool,connection.allowReadOnlyTools)!=='read'||contractFingerprint(connection,tool)!==c.evidence?.[j]?.contract)throw fault('Tool consent or contract changed.',409);
   checkArguments(step.args,tool.inputSchema);
   if(!isDevelopment && !def.has(tool.name))throw fault('Held-out cases must use tool contracts selected for development.',409);
   if(isDevelopment)def.set(tool.name,publicSchema(tool.inputSchema));
   calls.push({tool:tool.name,args:step.args});
  }
  const input=checkInput(c.input),inputKey=canonical(input),labelKey=canonical(calls);
  if(seenInputs.has(inputKey)||seenLabels.has(labelKey))throw fault('Every selected case must exercise a distinct input and tool-call sequence.',409);
  seenInputs.add(inputKey);seenLabels.add(labelKey);
  (isDevelopment?dev:heldout).push({source:c.jobId,goal:proc.title,input,calls});
 }
 const fresh=procedures.get(id);
 if(fresh.revision!==proc.revision || !procedures.validationCurrent(fresh))throw fault('The procedure changed during export.',409);
 return {format:'jarvis.read-adapter.v1',procedure:id,version:version.version,revision:proc.revision,tools:Object.fromEntries([...def].sort(([a],[b])=>a.localeCompare(b))),
    development:dev,heldout};
}
