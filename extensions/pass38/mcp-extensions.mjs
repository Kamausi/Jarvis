import {checkToolTargets} from './tool-targets.mjs';
import {DatabaseSync} from 'node:sqlite';
import {chmodSync,mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {policyForTool,validateArgs,sanitizeToolResult} from './gateway-core.mjs';
import {callMcp,revision,skillsId,tasksId} from './mcp-modern-wire.mjs';
import {canonical,digest,object,questions,string,summarizeSkill,validateAnswers,verifyPreview} from './mcp-reviewed-content.mjs';

const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const complete=v=>{if(v?.resultType!=='complete')fail('Unexpected MCP result type.',502);return v;};
const terminal=new Set(['completed','failed','cancelled']);
const statuses=new Set([...terminal,'working','input_required']);
const shortError=()=> 'The remote action could not be confirmed. Refresh its status before taking further action.';
const capsFor=features=>({elicitation:{form:{}},...(features.tasks?{extensions:{[tasksId]:{}}}:{})});

export class McpExtensions {
  constructor(connections,{store=':memory:',rpc=callMcp}={}) {
    this.connections=connections;
    this.rpc=rpc;
    this.inFlight=new Set();
    this.resources=new Map();
    if(store!==':memory:')mkdirSync(dirname(store),{recursive:true,mode:0o700});
    this.db=new DatabaseSync(store);
    if(store!==':memory:')chmodSync(store,0o600);
    this.db.exec(`CREATE TABLE IF NOT EXISTS mcp_caps(scope TEXT PRIMARY KEY, version INTEGER NOT NULL, digest TEXT NOT NULL, report TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS mcp_cap_versions(scope TEXT NOT NULL, version INTEGER NOT NULL, report TEXT NOT NULL, PRIMARY KEY(scope,version));
      CREATE TABLE IF NOT EXISTS mcp_operations(handle TEXT PRIMARY KEY, scope TEXT NOT NULL, saved TEXT NOT NULL);`);
  }
  close(){this.db.close();}
  target(id) {
    const conf=this.connections.find(s=>s.id===id);
    if(!conf)fail('Select a configured MCP connection.',404);
    // Bind recorded handles to the exact configured service and credential identity.
    const identity=[conf.id,conf.url,conf.tokenEnv,conf.tokenEnv?process.env[conf.tokenEnv]??null:null];
    return {conf,scope:digest(JSON.stringify(identity))};
  }
  async discover(id) {
    const {conf,scope}=this.target(id);
    const result=complete(await this.rpc(conf,'server/discover'));
    if(!Array.isArray(result.supportedVersions)||!result.supportedVersions.includes(revision)||!object(result.capabilities))fail('Server does not advertise the July 2026 protocol. Use ordinary Inspect tools for older servers.',409);
    const c=result.capabilities,e=c.extensions||{};
    const identity=result._meta?.['io.modelcontextprotocol/serverInfo'];
    const features={tools:object(c.tools),resources:object(c.resources),skills:object(c.resources)&&object(e[skillsId]),tasks:object(c.tools)&&object(e[tasksId])};
    const hash=digest(JSON.stringify(canonical({versions:result.supportedVersions,identity:identity??null,capabilities:c})));
    const previous=this.db.prepare('SELECT version,digest FROM mcp_caps WHERE scope=?').get(scope);
    const version=(previous?.version||0)+(previous?.digest===hash?0:1);
    const report={id,origin:new URL(conf.url).origin,revision,version,features,server:String(identity?.name||conf.name).slice(0,140),checkedAt:new Date().toISOString()};
    this.db.prepare('INSERT INTO mcp_caps VALUES(?,?,?,?) ON CONFLICT(scope) DO UPDATE SET version=excluded.version,digest=excluded.digest,report=excluded.report').run(scope,version,hash,JSON.stringify(report));
    this.db.prepare('INSERT OR IGNORE INTO mcp_cap_versions VALUES(?,?,?)').run(scope,version,JSON.stringify(report));
    const history=this.db.prepare('SELECT report FROM mcp_cap_versions WHERE scope=? ORDER BY version DESC LIMIT 12').all(scope).map(row=>JSON.parse(row.report));
    return {...report,history};
  }
  report(id) {
    const {scope}=this.target(id);
    const r=this.db.prepare('SELECT report FROM mcp_caps WHERE scope=?').get(scope);
    if(!r)fail('Inspect extension capabilities for this connection first.',409);
    return JSON.parse(r.report);
  }
  async list({id,kind,cursor}) {
    const config=this.target(id),r=this.report(id);
    if(!['skills','resources','tools'].includes(kind)||!r.features[kind])fail('Capability was not advertised.',409);
    const result=complete(await this.rpc(config.conf,kind+'/list',cursor?{cursor:string(cursor)}:{}));
    if(!Array.isArray(result[kind])||result[kind].length>1024)fail('Invalid MCP listing.',502);
    const items=result[kind].map(x=>{
      if(kind==='skills'){const {files,...rest}=summarizeSkill(x);return {...rest,fileCount:files?.length??null};}
      if(kind==='tools')return {name:string(x.name,128),readOnly:this.readable(config.conf,x)};
      return {uri:string(x.uri),name:String(x.name||x.uri).slice(0,150),mimeType:String(x.mimeType||'').slice(0,160)};
    });
    if(kind==='resources'){
      const set=this.resources.get(config.scope)||new Set();
      for(const x of items)set.add(x.uri);
      while(set.size>4096)set.delete(set.values().next().value);
      this.resources.set(config.scope,set);
    }
    return {items,nextCursor:result.nextCursor?string(result.nextCursor):null};
  }
  async read({id,uri,kind,fileUri,manifest}) {
    const {conf,scope}=this.target(id),r=this.report(id);string(uri);
    if(kind==='skill'&&r.features.skills){
      const entry=complete(await this.rpc(conf,'skills/get',{uri})).skill;
      if(entry?.uri!==uri)fail('Skill identity mismatch.',409);
      const info=summarizeSkill(entry);
      if(!fileUri)return {skill:info,origin:r.origin,id};
      if(manifest!==info.fingerprint)fail('The skill manifest changed. Inspect the current version before reviewing a file.',409);
      const file=info.files?.find(x=>x.uri===fileUri);
      if(!file||file.size>128*1024)fail('Select a manifest-listed text file up to 128 KiB.');
      const data=await this.rpc(conf,'resources/read',{uri:fileUri});
      return {file:verifyPreview(entry,fileUri,data),origin:r.origin,id};
    }
    if(kind!=='resource'||!r.features.resources||!this.resources.get(scope)?.has(uri))fail('Select an advertised resource first.',403);
    const parts=complete(await this.rpc(conf,'resources/read',{uri})).contents;
    if(!Array.isArray(parts)||parts.length!==1||parts[0]?.uri!==uri||typeof parts[0].text!=='string'||Buffer.byteLength(parts[0].text)>128*1024)fail('Resource preview requires a single text item up to 128 KiB.');
    return {file:{uri,text:parts[0].text,digest:digest(parts[0].text)},origin:r.origin,id};
  }
  readable(conf,tool){
    return policyForTool(tool,conf.allowReadOnlyTools)==='read' && !JSON.stringify(tool.inputSchema||{}).includes('"x-mcp-header"');
  }
  async approvedTool(conf,name) {
    if(!conf.allowReadOnlyTools.includes(name))fail('Tool is outside the configured read-only list.',403);
    let cursor;
    for(let i=0;i<8;i++){
      const list=complete(await this.rpc(conf,'tools/list',cursor?{cursor}:{}));
      const tool=list.tools?.find(v=>v.name===name);
      if(tool){if(!this.readable(conf,tool))fail('Tool is not supported as a read-only operation.',403);return digest(JSON.stringify(canonical(tool.inputSchema||{})));}
      if(!list.nextCursor)break;
      cursor=string(list.nextCursor);
    }
    fail('Tool is absent from the supported pages of the current tool listing.',409);
  }
  save(op){this.db.prepare('INSERT INTO mcp_operations VALUES(?,?,?) ON CONFLICT(handle) DO UPDATE SET saved=excluded.saved').run(op.handle,op.scope,JSON.stringify(op));}
  pending(id){
    const {scope}=this.target(id);
    return this.db.prepare('SELECT saved FROM mcp_operations WHERE scope=? ORDER BY rowid DESC LIMIT 100').all(scope).map(row=>this.public(JSON.parse(row.saved)));
  }
  public(op){
    return {handle:op.handle,id:op.id,tool:op.tool,status:op.status,task:!!op.taskId,
      updatedAt:op.updatedAt,questions:op.questions||[],result:op.result||null,message:op.message||'',
      pollAfter:op.nextPoll||null,revision:op.version};
  }
  apply(op,r,now=Date.now()){
    op.version++;op.updatedAt=new Date(now).toISOString();op.message='';
    const surface=op.taskId||r.resultType==='task'?'task':r.resultType;
    if(surface==='task'){
      const taskId=string(r.taskId,256);
      if(op.taskId&&op.taskId!==taskId)fail('Remote task identity changed.',502);
      if(!statuses.has(r.status))fail('Unknown remote task state.',502);
      op.taskId=taskId;op.status=r.status;delete op.requestState;
      op.nextPoll=now+Math.min(86400000,Math.max(250,Number.isFinite(r.pollIntervalMs)?r.pollIntervalMs:1000));
      op.message=String(r.statusMessage||'').slice(0,300);
      if(r.status==='completed'){
        // A create result is a seed. The server can finish synchronously yet defer
        // the actual tool result until tasks/get, including its isError flag.
        if(r.resultType==='task'&&!r.result)op.status='awaiting_result';
        else if(!object(r.result))fail('Remote task completed without a tool result.',502);
        else op.result=sanitizeToolResult(r.result);
      }
      if(r.status==='failed'&&r.resultType==='task'&&!r.error)op.status='awaiting_result';
      if(r.status==='failed'&&r.error)op.message='Remote task failed ('+String(r.error.code??'unknown').slice(0,18)+').';
    } else if(surface==='input_required'){
      op.status='input_required';
      if(r.requestState!==undefined&&typeof r.requestState!=='string')fail('Invalid continuation.',502);
      op.requestState=r.requestState;
    } else if(surface==='complete'){
      op.status='completed';op.result=sanitizeToolResult(r);
    } else fail('Unsupported MCP response type.',502);
    op.questions=op.status==='input_required'?questions(r.inputRequests):[];
    if(op.taskId)op.questions=op.questions.filter(q=>!op.answered.includes(q.key));
    if(terminal.has(op.status)){delete op.requestState;delete op.args;}
    this.save(op);return this.public(op);
  }
  async start({id,name,args}){
    const {conf,scope}=this.target(id);string(name,128);validateArgs(args);
    const features=(await this.discover(id)).features;
    if(!features.tools)fail('Tools were not advertised.',409);
    const contract=await this.approvedTool(conf,name);
    const op={handle:randomUUID(),scope,id,tool:name,args,contract,features,version:0,answered:[]};
    checkToolTargets(conf,name,args);
    const r=await this.rpc(conf,'tools/call',{name,arguments:args},capsFor(features));
    if(r.resultType==='task'&&!features.tasks)fail('Unnegotiated remote task.',502);
    return this.apply(op,r);
  }
  async step({id,handle,action,revision:expected,responses}){
    const {scope,conf}=this.target(id);string(handle,80);
    const row=this.db.prepare('SELECT saved FROM mcp_operations WHERE scope=? AND handle=?').get(scope,handle);
    if(!row)fail('Unknown operation for this connection.',404);
    if(this.inFlight.has(handle))fail('An operation is already in progress.',409);
    this.inFlight.add(handle);
    try{
      const op=JSON.parse(row.saved),caps=capsFor(op.features);
      if(expected!==op.version)fail('The operation changed. Refresh before continuing.',409);
      if(terminal.has(op.status))return this.public(op);
      if(action==='poll'){
        if(!op.taskId)fail('This operation is waiting for a local decision.',409);
        if(Date.now()<op.nextPoll)fail('Wait for the server polling interval.',429);
        return this.apply(op,complete(await this.rpc(conf,'tasks/get',{taskId:op.taskId},caps)));
      }
      if(action==='cancel'&&op.taskId){
        if(op.cancelSent)fail('Cancellation already requested.',409);
        op.cancelSent=true;op.message='Cancellation requested. Refresh for the server outcome.';op.version++;this.save(op);
        complete(await this.rpc(conf,'tasks/cancel',{taskId:op.taskId},caps));return this.public(op);
      }
      if(action!=='respond'||op.status!=='input_required')fail('This operation is not waiting for a response.',409);
      const inputResponses=validateAnswers(op.questions,responses);
      const updated=(await this.discover(id)).features;
      if(!updated.tools||op.taskId&&!updated.tasks||await this.approvedTool(conf,op.tool)!==op.contract)fail('Tool contract or permission changed. Start a new operation.',409);
      if(op.taskId){
        const fresh=complete(await this.rpc(conf,'tasks/get',{taskId:op.taskId},caps));
        if(fresh.taskId!==op.taskId)fail('Remote task identity changed.',502);
        const open=fresh.status==='input_required'?questions(fresh.inputRequests).filter(q=>!op.answered.includes(q.key)):[];
        if(JSON.stringify(canonical(open))!==JSON.stringify(canonical(op.questions))){
          this.apply(op,fresh);fail('The remote questions changed. Review the refreshed task before responding.',409);
        }
      }
      // Reserve the exact response before I/O. A timeout, crash, or double click cannot replay it automatically.
      op.version++;op.status='response_sent';op.questions=[];op.message=shortError();
      if(op.taskId)op.answered.push(...Object.keys(inputResponses));
      this.save(op);
      if(op.taskId){
        complete(await this.rpc(conf,'tasks/update',{taskId:op.taskId,inputResponses},caps));
        op.message='Response sent. Refresh the remote task for its outcome.';this.save(op);return this.public(op);
      }
      checkToolTargets(conf,op.tool,op.args);
      const params={name:op.tool,arguments:op.args,inputResponses};
      if(op.requestState!==undefined)params.requestState=op.requestState;
      const r=await this.rpc(conf,'tools/call',params,caps);
      if(r.resultType==='task'&&!op.features.tasks)fail('Unnegotiated remote task.',502);
      return this.apply(op,r);
    }finally{this.inFlight.delete(handle);}
  }
}

export async function extensionRoute(req,res,url,service,{json,getBody,emit}){
  if(!url.pathname.startsWith('/api/extensions/'))return false;
  if(!service){json(res,403,{error:'Configure a private gateway token for extension access.'});return true;}
  if(req.method!=='POST'){json(res,405,{error:'Use POST.'});return true;}
  try{
    const b=await getBody(req),route=url.pathname.slice('/api/extensions/'.length);
    let result;
    if(route==='discover')result=await service.discover(b.id);
    else if(route==='list')result=await service.list(b);
    else if(route==='read')result=await service.read(b);
    else if(route==='start')result=await service.start(b);
    else if(route==='pending')result={items:service.pending(b.id)};
    else if(route==='step')result=await service.step(b);
    else fail('Unknown extension route.',404);
    emit('extension_'+route,b.id,b.name||null);json(res,200,result);
  }catch(e){json(res,e.status||400,{error:String(e.message||'MCP request failed.').slice(0,240)});}
  return true;
}
