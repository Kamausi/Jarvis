import {createHash} from 'node:crypto';

export const schemaHash=tool=>createHash('sha256').update(JSON.stringify(tool)).digest('hex');
const invalid=message=>Object.assign(new Error(message),{status:400,code:'invalid_tool_selection'});
export async function shortlistTools(tools,query) {
  if(!Array.isArray(tools)||tools.length>400||typeof query!=='string'||!query.trim()||query.length>512)throw invalid('Describe the task in 1–512 characters.');
  const cards=tools.map(tool=>({name:tool.name,description:String(tool.description||'').slice(0,500),schemaHash:schemaHash(tool)}));
  if(cards.some(t=>typeof t.name!=='string'||!/^[A-Za-z0-9_./:-]{1,128}$/.test(t.name))||new Set(cards.map(t=>t.name)).size!==cards.length)throw invalid('Ambiguous tool catalog.');
  if(!cards.length)return {candidates:[],total:0,requiresSelection:true};
  const {ToolPruner}=await import('tool-prune');
  const router=new ToolPruner(cards.map(({name,description})=>({name,description,inputSchema:{type:'object'}})),{engine:'turboquant'});
  const match=await router.select(query.trim(),{engine:'turboquant',topK:8});
  const ambiguous=match.confidence<0.55||match.topK[0]?.probability-match.topK[1]?.probability<0.15;
  const ranked=match.topK.slice(0,ambiguous?8:Math.max(1,Math.min(4,match.autoSelected.length)));
  const candidates=ranked.map(row=>cards.find(c=>c.name===row.name)).filter(Boolean);
  return {engine:match.engine,total:cards.length,confidence:match.confidence,requiresSelection:true,ambiguous,
    candidates:candidates.length?candidates:cards.slice(0,8)};
}

export function reviewedSchema(tools,selection){
  const tool=tools.find(item=>item.name===selection.name);
  if(!tool||schemaHash(tool)!==selection.schemaHash)throw invalid('The selected tool changed. Repeat the search and review its schema.');
  return tool;
}
