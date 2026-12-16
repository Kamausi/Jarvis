import {getDataTask,cancelDataTask,submitDataTask,reviseDataTask} from './data-tasks.mjs';
import {taskError,validTaskId} from './data-task-contract.mjs';

const numbers=['zero','one','two','three','four','five','six','seven','eight','nine','ten'];
const bad=()=>taskError(400,'voice_arguments','Use “sum 2 and 3”, “update sum 4 and 5”, “inspect” or “cancel”.');

export function parseTaskCommand(text) {
  if(typeof text!=='string'||!text.trim()||text.length>512)throw bad();
  const normalized=text.toLowerCase().trim().replace(/[.!?]$/,'').trim();
  if(['inspect','status','check progress'].includes(normalized))return {action:'inspect'};
  if(['cancel','cancel task'].includes(normalized))return {action:'cancel'};
  const match=normalized.match(/^(?:(delegate|update)\s+)?(sum|add|sort)\s+(.+)$/);
  if(!match)throw bad();
  const entries=match[3].split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s+/);
  if(entries.length<2||entries.length>64)throw bad();
  const values=entries.map(word=>{
    if(numbers.includes(word))return numbers.indexOf(word);
    if(!/^-?(?:0|[1-9][0-9]{0,8})$/.test(word))throw bad();
    return Number(word);
  });
  return {action:match[1]||'delegate',operation:match[2]==='sort'?'sort':'sum',values};
}

export async function voiceTaskRoute(req,res,config,uid,send,read){
  if(req.method!=='POST')throw taskError(405,'voice_method','Use POST.');
  const body=await read(req,3000);
  if(!body||Object.keys(body).some(k=>!['text','taskId','confirmed','requestId','revision'].includes(k)))throw bad();
  const command=parseTaskCommand(body.text);
  const {taskId,requestId,revision}=body;
  if(command.action!=='delegate'&&(!validTaskId(taskId)||!taskId.startsWith('voice-')))throw taskError(400,'voice_id','Choose a previously delegated voice task.');
  if(command.action==='inspect')return send(res,200,getDataTask(config,uid,taskId));
  if(body.confirmed!==true)throw taskError(403,'voice_review','Review and confirm the command.');
  if(command.action==='cancel'){
    if(typeof revision!=='string'||revision.length!==64)throw bad();
    const task=cancelDataTask(config,uid,taskId,revision);
    return send(res,200,task);
  }
  const data={operation:command.operation,field:'value',rows:command.values.map(value=>({value}))};
  if(command.action==='update')return send(res,202,reviseDataTask(config,uid,taskId,revision,data));
  if(!validTaskId(requestId)||requestId.length>70)throw bad();
  return send(res,202,submitDataTask(config,uid,{...data,id:'voice-'+requestId}));
}
