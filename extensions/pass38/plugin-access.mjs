// Installed plugin clients get only the explicitly delegated read tools on their own route.
import {constantTimeEqual,policyForTool,sanitizeToolResult,validateArgs} from './gateway-core.mjs';
import {contractFingerprint} from '../../src/workflow-contract.mjs';
import {checkArguments} from '../../src/workflow-dataflow.mjs';

const deny=(message,status=403)=>{throw Object.assign(Error(message),{status});};
export class PluginAccess {
 constructor(manifest,connections,adapter,env=process.env){
  if(!Array.isArray(manifest)||manifest.length>32)throw Error('Invalid plugin manifest.');
  this.clients=new Map();
  this.connections=connections;this.adapter=adapter;this.env=env;
  const credentials=new Set();
  for(const p of manifest){
   if(!p||typeof p.id!=='string'||!/^[a-z][a-z0-9_-]{0,47}$/.test(p.id)||this.clients.has(p.id)||
    typeof p.tokenEnv!=='string'||!/^JARVIS_PLUGIN_[A-Z0-9_]{1,55}$/.test(p.tokenEnv)||credentials.has(p.tokenEnv))throw Error('Invalid plugin identity or credential source.');
   const grants=p.grants??[];
   if(!Array.isArray(grants)||grants.length>64)throw Error('Invalid plugin grants.');
   const allowed=new Map();
   for(const g of grants){
    const c=connections.find(c=>c.id===g?.serverId);
    if(!c||!c.allowReadOnlyTools.includes(g.toolName))throw Error('A plugin grant requires a separately configured read-only tool.');
    if(typeof g.contract!=='string'||!/^[a-f0-9]{64}$/.test(g.contract))throw Error('Pin the inspected tool contract before granting it to a plugin.');
    const k=c.id+'/'+g.toolName;if(allowed.has(k))throw Error('Duplicate plugin grant.');
    allowed.set(k,g.contract);
   }
   credentials.add(p.tokenEnv);this.clients.set(p.id,{id:p.id,tokenEnv:p.tokenEnv,allowed});
  }
 }
 matches(header){
  if(typeof header!=='string'||!header.startsWith('Bearer '))return [];
  return [...this.clients.values()].filter(p=>{
   const value=this.env[p.tokenEnv];return typeof value==='string'&&value.length>=16&&constantTimeEqual(header.slice(7),value);
  });
 }
 identity(header,forbidden){
  const matches=this.matches(header);
  if(matches.length!==1 || forbidden.some(v=>v&&constantTimeEqual(header,'Bearer '+v)))deny('A distinct, configured plugin credential is required.',401);
  return matches[0];
 }
 async handle(req,res,url,{json,getBody,emit,adminSecrets}){
  if(!url.pathname.startsWith('/api/plugin/'))return false;
  try{
   if(!adminSecrets[0])deny('Configure owner authentication before enabling plugin access.');
   const header=req.headers.authorization,p=this.identity(header,adminSecrets);
   if(url.pathname==='/api/plugin/grants'&&req.method==='GET'){
    json(res,200,{plugin:p.id,reads:[...p.allowed.keys()]});return true;
   }
   if(url.pathname!=='/api/plugin/call'||req.method!=='POST')deny('Unknown plugin operation.',404);
   const b=await getBody(req);
   if(!b||Object.keys(b).some(k=>!['serverId','toolName','args'].includes(k)))deny('Unexpected plugin input.',400);
   const conn=this.connections.find(c=>c.id===b.serverId),pin=p.allowed.get(b.serverId+'/'+b.toolName);
   if(!conn||!pin)deny('This read was not delegated to the plugin.');
   const t=(await this.adapter.inspect(conn.id)).find(t=>t.name===b.toolName);
   if(!t||policyForTool(t,conn.allowReadOnlyTools)!=='read'||contractFingerprint(conn,t)!==pin)deny('The delegated read or its contract changed.');
   checkArguments(validateArgs(b.args),t.inputSchema);
   if(this.identity(header,adminSecrets)!==p)deny('The plugin grant changed.');
   const result=await this.adapter.execute(conn.id,t.name,b.args);
   // Revocation during an external read also prevents delivery of its data.
   if(this.identity(header,adminSecrets)!==p)deny('The caller identity changed during execution.');
   emit('plugin-read',conn.id,t.name,null,p.id);json(res,200,{plugin:p.id,result:sanitizeToolResult(result)});
  }catch(e){json(res,e.status||400,{error:String(e.message).slice(0,220)});}
  return true;
 }
}
