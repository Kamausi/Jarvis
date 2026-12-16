import {workerEnvironment} from './worker-environment.mjs';
// JARVIS_PASS14_TRUST: Authenticated, restricted Trust Kernel read/proposal gateway.
// No privileged grant/approval/apply/undo endpoints are exported.
import {spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

const PUBLIC_READ=new Set(['status','jobs','requests','decisions','changes','sync-status','audit']);
const PUBLIC_PROPOSE=new Set(['request','job-create','decision-propose']);
function error(status,code,message){const e=new Error(message);e.status=status;e.code=code;return e;}
function root(config){return config.trustHome||process.env.JARVIS_TRUST_HOME||path.join(os.homedir(),'jarvis','trust');}
function script(config){return config.trustScript||process.env.JARVIS_TRUST_SCRIPT||path.join(root(config),'jarvis_trust.py');}
function catalog(config){return config.trustCatalog||process.env.JARVIS_TRUST_CATALOG||path.join(root(config),'repos.json');}
async function invoke(config,uid,verb,body={}){
 if(!PUBLIC_READ.has(verb)&&!PUBLIC_PROPOSE.has(verb))throw error(403,'action_forbidden','Privileged actions require local terminal');
 const payload=JSON.stringify(body);
 if(payload.length>128*1024)throw error(413,'request_too_large','Trust request too large');
 return new Promise((resolve,reject)=>{
  const child=spawn('python3',[script(config),verb],{env:{...workerEnvironment(),JARVIS_TRUST_HOME:root(config),JARVIS_TRUST_UID:uid},stdio:['pipe','pipe','pipe']});
  let out='',err='',settled=false;
  const settle=(failure,data)=>{if(settled)return;settled=true;clearTimeout(timer);failure?reject(failure):resolve(data)};
  const timer=setTimeout(()=>{child.kill('SIGKILL');settle(error(504,'trust_timeout','Trust kernel timed out'))},12000);
  child.stdout.on('data',buf=>{out+=buf;if(out.length>2*1024*1024){child.kill('SIGKILL');settle(error(502,'trust_reply_large','Trust reply too large'))}});
  child.stderr.on('data',buf=>{err+=(String(buf)).slice(0,1000)});
  child.on('error',()=>settle(error(503,'trust_unavailable','Trust kernel executable unavailable')));
  child.on('close',code=>{let value;try{value=JSON.parse(out)}catch{return settle(error(502,'trust_invalid_reply','Trust kernel returned invalid JSON'))}
   if(code!==0||value.error)return settle(error(value.error==='not_found'?404:422,value.error||'trust_failure',value.message||'Trust operation rejected'));
   settle(null,value);
  });
  child.stdin.on('error',()=>{});child.stdin.end(payload);
 });
}
export async function trustApiRoute(req,res,url,config,user,sendJson,readJson){
 const pathname=url.pathname;
 if(!pathname.startsWith('/api/trust/'))return false;
 if(req.method==='GET'&&pathname==='/api/trust/catalog'){
  const parsed=JSON.parse(await fs.readFile(catalog(config),'utf8'));
  if(!Array.isArray(parsed.repositories))throw error(503,'catalog_missing','Repository registry unavailable');
  const tier=url.searchParams.get('tier');const q=(url.searchParams.get('q')||'').toLowerCase().slice(0,120);
  const rows=parsed.repositories.filter(r=>(!tier||r.tier===tier)&&(!q||(r.repo+' '+r.category).toLowerCase().includes(q)));
  return sendJson(res,200,{schema:parsed.schema,total:parsed.repositories.length,items:rows.slice(0,100),autoInstalled:0});
 }
 const map={
  '/api/trust/status':'status', '/api/trust/jobs':'jobs','/api/trust/requests':'requests',
  '/api/trust/decisions':'decisions','/api/trust/changes':'changes',
  '/api/trust/sync':'sync-status','/api/trust/audit':'audit'
 };
 if(req.method==='GET'&&map[pathname])return sendJson(res,200,await invoke(config,user.uid,map[pathname],Object.fromEntries(url.searchParams)));
 const proposals={
  '/api/trust/requests':'request',
  '/api/trust/jobs':'job-create',
  '/api/trust/decisions':'decision-propose'
 };
 if(req.method==='POST'&&proposals[pathname]){
  const payload=await readJson(req);
  return sendJson(res,202,await invoke(config,user.uid,proposals[pathname],payload));
 }
 // Very deliberate: no POST approvals, file writes, deletes, sync push or network egress.
 throw error(403,'trust_terminal_only','Review and execution actions require the owner-side terminal');
}
