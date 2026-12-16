import {createServer} from 'node:http';
import {readFile,realpath,stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ApprovalVault,constantTimeEqual,policyForTool,sanitizeToolResult,starterCatalog,categories,normalizeRegistryResults,validateConfig,validateArgs} from './gateway-core.mjs';
import {McpConnector} from './mcp-connector.mjs';
import {EffectLedger,validRequest} from './effect-ledger.mjs';
import {PluginAccess} from './plugin-access.mjs';
import {JobOrchestrator} from './orchestrator.mjs';
import {WorkflowProcedures} from '../../src/workflow-procedures.mjs';
import {WorkflowPlanner,plannerConfig} from '../../src/workflow-planner.mjs';
import {RecurringProcedures,recurringRoute} from '../../src/recurring-procedures.mjs';
import {workflowRoute} from '../../src/workflow-api.mjs';
import {contractFingerprint} from '../../src/workflow-contract.mjs';
import {ActorRuntime,workbenchObservers,actorRoute} from '../../src/actor-runtime.mjs';
import {McpExtensions,extensionRoute} from './mcp-extensions.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const fileMap={'/':'index.html','/neural':'neural-core.html'};
const statusCodes={'Bad request':400,'Unauthorized':401,'Forbidden':403};
const json=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(data));};
const getBody=async req=>{let n=0,chunks=[];for await(const chunk of req){n+=chunk.length;if(n>16000)throw Error('Request too large');chunks.push(chunk);}try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Error('Invalid JSON');}};
export function createWorkbench({connections=[],plugins=[],pluginEnv=process.env,adapter=null,fetchFn=fetch,plannerOptions=null,scheduleOptions={},mutations=false,secret=null,approvalSecret=null,appRoot=null,jobStore=null,effectStore=null,schedulingPolicy='fifo'}={}){
 connections=validateConfig(connections);
 adapter??=new McpConnector(connections);
 if(plugins.length&&!secret)throw Error('Plugin configuration requires an authenticated owner gateway.');
 const effectFile=effectStore??(jobStore?path.resolve(jobStore)+'.effects.sqlite':null);
 if(effectFile&&!path.isAbsolute(effectFile))throw Error('Effect storage requires an absolute path.');
 const effects=new EffectLedger(effectFile??':memory:');
 const pluginAccess=new PluginAccess(plugins,connections,effects.instrument(adapter,'plugin'),pluginEnv);
 const workflowAdapter=effects.instrument(adapter,'workflow');
 adapter=effects.instrument(adapter,'direct');
 const planner=new WorkflowPlanner(secret?plannerOptions:null,connections,adapter);
 let planning=false;
 const vault=new ApprovalVault(),events=[],cache=new Map(),live=new Set();
 if(approvalSecret!==null&&(typeof approvalSecret!=='string'||approvalSecret.length<16))throw Error('Approval secret must have at least 16 characters');
 const appPath=appRoot?path.resolve(appRoot):null;
 const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2'};
 const emit=(type,serverId,toolName,jobId=null,pluginId=null)=>{events.unshift({time:new Date().toISOString(),type,serverId,toolName,jobId,...(pluginId?{pluginId}:{})});events.length=Math.min(events.length,60);};
 let procedures=null,actors=null;
 // An unavailable observer store must not disrupt the job it is observing.
 function notifyActors(topic) {
  try {actors?.signal(topic);}catch {emit('monitor-store-unavailable',null,null);}
 }
 const jobs=jobStore?new JobOrchestrator({file:path.resolve(jobStore),connections,adapter:workflowAdapter,mutations,approvalSecret,schedulingPolicy,effects,authorizeProcedure:ref=>procedures.authorize(ref),onEvent:e=>{emit(e.type,e.serverId,e.toolName,e.jobId);notifyActors('jobs.changed');}}):null;
 if(jobs && secret)procedures=new WorkflowProcedures(path.resolve(jobStore)+'.procedures.sqlite',jobs,connections,adapter);
 if(procedures)actors=new ActorRuntime(path.resolve(jobStore)+'.actors.sqlite',workbenchObservers(jobs,procedures));
 const schedules=procedures ? new RecurringProcedures(procedures,scheduleOptions) : null;
 const extensions=secret ? new McpExtensions(connections,{store:jobStore ? path.resolve(jobStore)+'.extensions.sqlite' : ':memory:'}) : null;
 const server=createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://127.0.0.1');
   const host=String(req.headers.host||'');
   // The gateway is for loopback use. Reject unexpected Host/Origin to reduce local CSRF and rebinding exposure.
   if(!/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host))return json(res,403,{error:'Forbidden host'});
   const origin=req.headers.origin;
   if(origin&&origin!==`http://${host}`)return json(res,403,{error:'Cross-origin requests blocked'});
   if(await pluginAccess.handle(req,res,url,{json,getBody,emit,adminSecrets:[secret,approvalSecret,...connections.filter(c=>c.tokenEnv).map(c=>process.env[c.tokenEnv])]}))return;
   if(url.pathname.startsWith('/api/') && pluginAccess.matches(req.headers.authorization).length)return json(res,403,{error:'Plugin credentials cannot access owner routes.'});
   if(url.pathname.startsWith('/api/')&&secret&&!constantTimeEqual(req.headers.authorization||'',`Bearer ${secret}`))return json(res,401,{error:'Unauthorized'});
   if(req.method==='GET'&&url.pathname==='/api/health')return json(res,200,{ok:true,configured:connections.length,live:live.size,mutationsEnabled:mutations&&!!approvalSecret&&!!effectFile,appMounted:!!appPath,workflowPlannerEnabled:planner.available,tasksEnabled:!!jobs,proceduresEnabled:!!procedures,actorsEnabled:!!actors});
   if(url.pathname==='/api/workflow-proposal'){
    if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
    if(planning)return json(res,429,{error:'A proposal is already in progress.'});
    planning=true;
    try{return json(res,200,await planner.propose(await getBody(req)));}
    catch(error){return json(res,error.status||400,{error:String(error.message).slice(0,240)});}
    finally{planning=false;}
   }
   if(await recurringRoute(req,res,url,schedules,{json,getBody}))return;
   if(await actorRoute(req,res,url,actors,{json,getBody}))return;
   if(await extensionRoute(req,res,url,extensions,{json,getBody,emit}))return;
   if(await workflowRoute(req,res,url,procedures,{json,getBody,jobs})){
    if(req.method==='POST' && res.statusCode<300)notifyActors('procedures.changed');
    return;
   }
   if(url.pathname==='/api/jobs'||url.pathname.startsWith('/api/jobs/')){
    if(!jobs)return json(res,503,{error:'Durable task store not configured'});
    try{
     if(req.method==='GET'&&url.pathname==='/api/jobs/schedule')return secret?json(res,200,await jobs.schedule()):json(res,403,{error:'Configure authenticated gateway access.'});
     if(req.method==='GET'&&url.pathname==='/api/jobs')return json(res,200,{items:await jobs.list()});
     if(req.method==='POST'&&url.pathname==='/api/jobs')return json(res,201,{job:await jobs.create(await getBody(req))});
     const match=url.pathname.match(/^\/api\/jobs\/([0-9a-f-]{36})(?:\/(start|approve|cancel|resume|events|ack|trajectory|reconcile))?$/i);
     if(!match)return json(res,404,{error:'Unknown task endpoint'});
     const [,id,action]=match;
     if(action==='trajectory'||action==='reconcile'){
      if(!secret)return json(res,403,{error:'Configure authenticated gateway access.'});
      if(action==='trajectory'&&req.method==='GET')return json(res,200,await jobs.trajectory(id));
      if(action==='reconcile'&&req.method==='POST')return json(res,200,{job:await jobs.reconcile(id)});
      return json(res,405,{error:'Method not allowed'});
     }
     if(action==='events'||action==='ack'){
      if(!secret)return json(res,403,{error:'Configure authenticated gateway access to use event delivery.'});
      if(req.method==='GET'&&action==='events'){
       const after=url.searchParams.get('after'),limit=url.searchParams.get('limit');
       return json(res,200,await jobs.replay(id,url.searchParams.get('client'),after===null?null:Number(after),limit===null?50:Number(limit)));
      }
      if(req.method==='POST'&&action==='ack'){const b=await getBody(req);return json(res,200,await jobs.acknowledge(id,b.client,b.through));}
      return json(res,405,{error:'Method not allowed'});
     }
     if(req.method==='GET'&&!action)return json(res,200,{job:await jobs.get(id)});
     if(req.method!=='POST'||!action)return json(res,405,{error:'Method not allowed'});
     if(action==='start')return json(res,200,{job:await jobs.start(id)});
     if(action==='cancel')return json(res,200,{job:await jobs.cancel(id)});
     if(action==='approve')return json(res,200,{job:await jobs.approve(id,req.headers['x-jarvis-approval']||'')});
     if(action==='resume'){const body=await getBody(req);return json(res,200,{job:await jobs.resume(id,{acknowledgeSideEffects:body.acknowledgeSideEffects===true})});}
    }catch(e){const msg=String(e?.message||e).slice(0,220);
     const status=e.status|| (msg==='Job not found'?404:/passphrase|approval|disabled/.test(msg.toLowerCase())?403:400);
     return json(res,status,{error:msg});
    }
   }
   if(req.method==='GET'&&url.pathname==='/api/catalog')return json(res,200,{items:starterCatalog,categories,verifiedCount:starterCatalog.length});
   if(req.method==='GET'&&url.pathname==='/api/connections')return json(res,200,{items:connections.map(c=>({id:c.id,name:c.name,url:c.url,status:live.has(c.id)?'live':'configured'}))});
   if(req.method==='GET'&&url.pathname==='/api/mcp/trajectories'){
    if(!secret)return json(res,403,{error:'Configure authenticated gateway access.'});
    const before=Number(url.searchParams.get('before')??Number.MAX_SAFE_INTEGER);
    if(!Number.isSafeInteger(before)||before<1)return json(res,400,{error:'Invalid call cursor.'});
    const calls=effects.recentCalls(before);
    return json(res,200,{calls,before:calls.length===100?calls.at(-1).sequence:null});
   }
   if(req.method==='GET'&&url.pathname==='/api/events')return json(res,200,{events:events.slice(0,20)});
   if(req.method==='GET'&&url.pathname==='/api/registry'){
    const q=String(url.searchParams.get('q')||'').trim().slice(0,80);
    const featured=url.searchParams.get('featured')==='1';
    if(!featured&&q.length<2)return json(res,200,{items:[],nextCursor:null});
    const query=new URL('https://registry.modelcontextprotocol.io/v0.1/servers');
    if(!featured)query.searchParams.set('search',q);query.searchParams.set('version','latest');query.searchParams.set('limit',featured?'50':'30');
    const cursor=url.searchParams.get('cursor');if(cursor&&cursor.length<512)query.searchParams.set('cursor',cursor);
    const upstream=await fetchFn(query,{signal:AbortSignal.timeout(7000)});
    if(!upstream.ok)throw Error(`Registry unavailable (${upstream.status})`);
    const data=await upstream.json();return json(res,200,normalizeRegistryResults(data));
   }
   if(req.method==='POST'&&url.pathname==='/api/mcp/inspect'){
    const b=await getBody(req);if(typeof b.id!=='string'||!connections.some(x=>x.id===b.id))return json(res,404,{error:'Connection not configured'});
    const tools=await adapter.inspect(b.id);cache.set(b.id,tools);live.add(b.id);emit('inspected',b.id,null);
    return json(res,200,{id:b.id,tools:tools.map(t=>({name:t.name,description:String(t.description||'').slice(0,300),inputSchema:t.inputSchema||{},contract:contractFingerprint(connections.find(c=>c.id===b.id),t),policy:policyForTool(t,connections.find(c=>c.id===b.id)?.allowReadOnlyTools)}))});
   }
   if(req.method==='POST'&&url.pathname==='/api/mcp/effect'){
    const b=await getBody(req);
    if(!secret || !validRequest(b.requestId))return json(res,403,{error:'Authenticated operation ID required.'});
    const effect=effects.receipt('direct:'+b.requestId);
    return effect?json(res,200,{effect,history:effects.history('direct:'+b.requestId)}):json(res,404,{error:'Unknown operation.'});
   }
   if(req.method==='POST'&&url.pathname==='/api/mcp/reconcile'){
    const b=await getBody(req);
    if(!secret||!validRequest(b.requestId))return json(res,403,{error:'Authenticated operation ID required.'});
    validateArgs(b.args);
    const id='direct:'+b.requestId,connection=connections.find(c=>c.id===b.id);
    if(!connection||!effects.receipt(id))return json(res,404,{error:'Unknown operation.'});
    const tools=await adapter.inspect(connection.id),tool=tools.find(t=>t.name===b.toolName);
    if(!tool||policyForTool(tool,connection.allowReadOnlyTools)==='read')return json(res,409,{error:'Mutation contract unavailable.'});
    try{
     const effect=await effects.reconcile({id,connection,tool,tools,args:b.args,adapter});
     emit('receipt-checked',b.id,b.toolName);
     return json(res,200,{effect,history:effects.history(id)});
    }catch(error){return json(res,error.status||502,{error:String(error.message).slice(0,200)});}
   }
   if(req.method==='POST'&&url.pathname==='/api/mcp/approval'){
    if(!mutations||!approvalSecret)return json(res,403,{error:'Tool approvals are disabled by server policy'});
    if(!effectFile)return json(res,503,{error:'Configure durable effect storage before authorizing a mutation.'});
    if(!constantTimeEqual(req.headers['x-jarvis-approval']||'',approvalSecret))return json(res,403,{error:'Administrator approval passphrase required'});
    const b=await getBody(req);validateArgs(b.args);const tool=cache.get(b.id)?.find(t=>t.name===b.toolName);
    if(!tool)return json(res,403,{error:'Inspect server and select an advertised tool first'});
    const conn=connections.find(c=>c.id===b.id);
    if(b.requestId!==undefined&&!validRequest(b.requestId))return json(res,400,{error:'Invalid operation ID.'});
    const id=vault.issue({requestId:b.requestId,serverId:b.id,toolName:b.toolName,args:b.args,contract:contractFingerprint(conn,tool)});emit('approved',b.id,b.toolName);
    return json(res,200,{approvalId:id,expiresSeconds:60});
   }
   if(req.method==='POST'&&url.pathname==='/api/mcp/call'){
    const b=await getBody(req);validateArgs(b.args);const tool=cache.get(b.id)?.find(t=>t.name===b.toolName);
    if(!tool)return json(res,403,{error:'Inspect connection before calling advertised tools'});
    const conn=connections.find(c=>c.id===b.id);
    const tools=await adapter.inspect(b.id);
    const current=tools.find(t=>t.name===b.toolName);
    if(!current||contractFingerprint(conn,current)!==contractFingerprint(conn,tool))return json(res,409,{error:'Tool contract changed. Inspect the server and review its current permissions.'});
    const contract=contractFingerprint(conn,current);
    const policy=policyForTool(current,conn.allowReadOnlyTools);
    if(policy!=='read'&&(!mutations||!vault.consume(b.approvalId,{requestId:b.requestId,serverId:b.id,toolName:b.toolName,args:b.args,contract})))return json(res,403,{error:'Explicit approval required; mutations disabled by default'});
    if(policy!=='read'){
     const requestId=b.requestId??b.approvalId;
     try{
      const effect=await effects.invoke({id:'direct:'+requestId,connection:conn,tool:current,tools,args:b.args,adapter});
      emit('effect-confirmed',b.id,b.toolName);return json(res,200,{policy,requestId,effect,result:effect.result});
     }catch(error){
      emit('effect-check-required',b.id,b.toolName);return json(res,error.status||502,{error:String(error.message).slice(0,220),requestId,effect:effects.receipt('direct:'+requestId)});
     }
    }
    const result=await adapter.execute(b.id,b.toolName,b.args);emit(result?.isError?'tool-error':'executed',b.id,b.toolName);
    return json(res,200,{result:sanitizeToolResult(result),policy});
   }
   // Mount the user's existing JARVIS application in a subpath, without modifying it.
   // Read-only static serving; never expose source configs, git, local JSON or credentials.
   if(req.method==='GET'&&appPath&&(url.pathname==='/jarvis'||url.pathname.startsWith('/jarvis/'))){
    let route=url.pathname.replace(/^\/jarvis\/?/,'');
    try{route=decodeURIComponent(route);}catch{return json(res,400,{error:'Invalid path encoding'});}
    if(!route||route.endsWith('/'))route+='index.html';
    if(route.split(/[\\/]/).some(part=>part==='..'||part.startsWith('.')))return json(res,403,{error:'Forbidden path'});
    const target=path.resolve(appPath,route);
    if(!target.startsWith(appPath+path.sep))return json(res,403,{error:'Forbidden path'});
    const type=mime[path.extname(target).toLowerCase()];if(!type)return json(res,403,{error:'File type unavailable'});
    let real;try{real=await realpath(target);}catch{return json(res,404,{error:'Application asset not found'});}
    if(!real.startsWith(appPath+path.sep))return json(res,403,{error:'Forbidden symbolic link'});
    const file=await readFile(real);
    res.writeHead(200,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff'});return res.end(file);
   }
   if(req.method==='GET'&&fileMap[url.pathname]){
    const data=await readFile(path.join(root,'public',fileMap[url.pathname]));
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'"});
    return res.end(data);
   }
   return json(res,404,{error:'Not found'});
  }catch(e){const msg=String(e?.message||'Unknown error');const status=msg==='Invalid JSON'||msg==='Request too large'||msg.includes('Arguments')?400:502;return json(res,status,{error:msg.slice(0,200)});}
 });
 return {server,jobs,actors,schedules,close:async()=>{await schedules?.close();await actors?.close();await jobs?.close();await adapter.close?.();await new Promise(resolve=>server.close(resolve));procedures?.close();extensions?.close();effects.close();},events};
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const file=process.env.JARVIS_MCP_CONFIG||path.join(root,'servers.local.json');
 let conf;
 try{conf=JSON.parse(await readFile(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;conf={};}
 const {server}=createWorkbench({connections:conf.connections??[],plugins:conf.plugins??[],plannerOptions:plannerConfig(process.env),mutations:process.env.JARVIS_MCP_ALLOW_MUTATIONS==='true',secret:process.env.JARVIS_MCP_UI_TOKEN||null,approvalSecret:process.env.JARVIS_MCP_APPROVAL_SECRET||null,appRoot:process.env.JARVIS_APP_ROOT||null,jobStore:process.env.JARVIS_TASK_STORE||path.join(root,'.jarvis-private','jobs.json')});
 const port=Number(process.env.PORT||3200);server.listen(port,'127.0.0.1',()=>console.log(`JARVIS MCP Workbench listening on http://127.0.0.1:${port}`));
}
