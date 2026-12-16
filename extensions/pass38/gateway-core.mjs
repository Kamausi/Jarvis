import {targetGrants} from './tool-targets.mjs';
import {randomUUID, timingSafeEqual} from 'node:crypto';

const idPattern=/^[a-z][a-z0-9_-]{0,47}$/;
const privateV4=/^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|224\.|255\.)/;
const safeName=value=>typeof value==='string' && /^[a-zA-Z][\w.-]{0,95}$/.test(value) && !Object.hasOwn(Object.prototype,value);
function effectContracts(input) {
 if(input===undefined)return [];
 if(!Array.isArray(input)||input.length>40)throw Error('Invalid effectContracts.');
 const seen=new Set();
 return input.map(row=>{
  if(!row || Object.keys(row).some(k=>!['tool','keyArgument','receiptTool','retentionSeconds'].includes(k)) ||
     !safeName(row.tool)||seen.has(row.tool)||!safeName(row.keyArgument) ||
     (row.receiptTool!==undefined && (!safeName(row.receiptTool)||row.receiptTool===row.tool))||
     !Number.isSafeInteger(row.retentionSeconds)||row.retentionSeconds<1||row.retentionSeconds>31536000)throw Error('Invalid effect contract or key retention interval.');
  seen.add(row.tool);
  return {...row};
 });
}

export function validateConfig(connections){
 if(!Array.isArray(connections))throw Error('connections must be an array');
 const ids=new Set();
 return connections.map(x=>{
   if(!x||typeof x!=='object'||!idPattern.test(x.id||''))throw Error('Invalid connection id');
   if(ids.has(x.id))throw Error('Duplicate connection id'); ids.add(x.id);
   let u;try{u=new URL(x.url);}catch{throw Error('Invalid MCP URL');}
   if(u.username||u.password)throw Error('URL embedded credentials are forbidden');
   if(u.hash)throw Error('URL fragments are forbidden');
   const host=u.hostname.toLowerCase();
   const local=['localhost','127.0.0.1','[::1]'].includes(host);
   if(!(['https:','http:'].includes(u.protocol))||(u.protocol==='http:'&&!local))throw Error('Only HTTPS or loopback HTTP endpoints allowed');
   if(!local&&(privateV4.test(host)||host.startsWith('[')||host==='0.0.0.0'))throw Error('Private and IP-literal endpoints are blocked');
   if(typeof x.name!=='undefined'&&typeof x.name!=='string')throw Error('Invalid connection name');
   const tokenEnv=x.tokenEnv??null;
   if(tokenEnv!==null&&!/^JARVIS_MCP_[A-Z0-9_]{1,55}$/.test(tokenEnv))throw Error('Invalid tokenEnv variable');
   const allowReadOnlyTools=x.allowReadOnlyTools??[];
   if(!Array.isArray(allowReadOnlyTools)||allowReadOnlyTools.length>50||allowReadOnlyTools.some(n=>typeof n!=='string'||!n||n.length>120||/[^A-Za-z0-9_.:/-]/.test(n))||new Set(allowReadOnlyTools).size!==allowReadOnlyTools.length)throw Error('Invalid allowReadOnlyTools entries');
   return {id:x.id,name:(x.name||x.id).slice(0,80),url:u.href,tokenEnv,allowReadOnlyTools,...targetGrants(x),...(x.effectContracts!==undefined?{effectContracts:effectContracts(x.effectContracts)}:{})};
 });
}
export function policyForTool(tool, allowReadOnlyTools=[]){
 // MCP annotations are server-provided hints, not administrator authorization.
 return Array.isArray(allowReadOnlyTools)&&allowReadOnlyTools.includes(tool?.name)&&tool?.annotations?.readOnlyHint===true&&tool?.annotations?.destructiveHint!==true?'read':'approval';
}
export function validateArgs(x){
 if(x===null||typeof x!=='object'||Array.isArray(x))throw Error('Arguments must be an object');
 const json=JSON.stringify(x);if(!json||json.length>12000)throw Error('Arguments exceed 12 KB limit');
 return x;
}
export class ApprovalVault{
 #map=new Map();
 issue(data){
  this.sweep();const id=randomUUID();
  const args=validateArgs(data.args);
  this.#map.set(id,{contract:data.contract,requestId:data.requestId,serverId:data.serverId,toolName:data.toolName,json:JSON.stringify(args),expires:Date.now()+60_000});
  return id;
 }
 consume(id,data){
  const saved=this.#map.get(id);if(!saved)return false;
  this.#map.delete(id);
  return saved.expires>Date.now()&&saved.serverId===data.serverId&&saved.toolName===data.toolName&&saved.contract===data.contract&&saved.requestId===data.requestId&&saved.json===JSON.stringify(data.args);
 }
 sweep(){for(const [id,s] of this.#map){if(Date.now()>s.expires)this.#map.delete(id);}}
}
export function normalizeRegistryResults(payload){
 const records=payload?.servers||payload?.items||[];
 const seen=new Set();const items=[];
 for(const r of records){
  const s=r.server||r;
  if(typeof s?.name!=='string'||seen.has(s.name))continue;
  seen.add(s.name);
  const repo=s.repository?.url||null;
  items.push({id:s.name,name:s.title||s.name,description:String(s.description||'No description').slice(0,300),repository:repo&&/^https:\/\//.test(repo)?repo:null,status:'catalog'});
 }
 return {items,nextCursor:payload?.metadata?.nextCursor||null};
}
export function sanitizeToolResult(value){
 const content=Array.isArray(value?.content)?value.content:[];
 const limited=content.slice(0,12).map(v=>{
  if(v?.type==='text')return {type:'text',text:String(v.text||'').slice(0,6400)};
  return {type:String(v?.type||'unknown').slice(0,50),note:'Non-text payload hidden in preview'};
 });
 return {isError:!!value?.isError,content:limited,hasStructuredContent:value?.structuredContent!=null};
}
export function constantTimeEqual(a,b){
 const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length && timingSafeEqual(x,y);
}
export const categories=[
 'Core Reference & System Tools','Developer & DevOps Platforms',
 'Browser Automation & Scraping','Databases & Data Science',
 'Search & Reference Documentation','Workspace, Productivity & Marketing','Design & Media Production'
];
export const starterCatalog=[
 ['Filesystem','Read/write permitted local folders','filesystem'],
 ['Sequential Thinking','Reasoning and step-plan reference server','sequentialthinking'],
 ['Memory','Local knowledge-graph storage','memory'],
 ['Fetch','Retrieval of webpage text','fetch'],
 ['Everything','Reference test server','everything'],
 ['Time','Timezones and time conversion','time'],
 ['Git','Inspect local Git repositories','git']
].map(([name,description,dir])=>({id:`reference-${dir}`,name,description,category:categories[0],url:`https://github.com/modelcontextprotocol/servers/tree/main/src/${dir}`,status:'catalog'}));
