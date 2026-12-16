import {shortlistTools,reviewedSchema,schemaHash} from './tool-selection.mjs';
import {workerEnvironment} from './worker-environment.mjs';
/** Authenticated local-owner APIs: diagnostics, decisions, game environment, encrypted backups and curated MCP tools. */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {VaultBackup} from './backup-core.mjs';
import {rankCandidates,assembleContext,routeTriage} from './agent-core.mjs';
import {GameSession} from './game-adapter.mjs';
import {McpSession,SERVER_CATALOG} from './mcp-client.mjs';
import {evaluateLearnedPolicy} from './rl-eval.mjs';
const stores=new Map();
const RL_SCRIPT=path.join(path.dirname(fileURLToPath(import.meta.url)),'rl','train.py');
class ApiFault extends Error{constructor(code,message,status=400){super(message);this.code=code;this.status=status}}
const reject=(code,message,status=400)=>{throw new ApiFault(code,message,status)};
function isLocal(req){return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)}
function assertOwner(req,user){if(user?.mode!=='development'||user?.uid!=='local-dev'||!isLocal(req))reject('owner_required','This feature requires an authenticated local JARVIS owner.',403);
 if(req.headers['sec-fetch-site']==='cross-site')reject('cross_origin','Cross-site requests denied',403);
 if(req.headers.origin){try{const o=new URL(req.headers.origin);if(!['127.0.0.1','localhost','[::1]'].includes(o.hostname)||o.host!==req.headers.host)reject('cross_origin','Request origin is not the JARVIS server',403)}catch(e){if(e instanceof ApiFault)throw e;reject('cross_origin','Invalid origin',403)}}
 if(req.method==='POST'&&!String(req.headers['content-type']||'').startsWith('application/json'))reject('content_type','JSON required',415);
}
function send(res,status,data){const b=JSON.stringify(data)+'\n';res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Length':Buffer.byteLength(b)});res.end(b)}
async function json(req){let chunks=[],length=0;for await(const c of req){length+=c.length;if(length>65536)reject('too_large','Request exceeds 64 KiB',413);chunks.push(c)}try{const o=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!o||typeof o!=='object'||Array.isArray(o))throw Error();return o;}catch{reject('invalid_json','Expected a JSON object')}}
function hostStats(){const mem=process.memoryUsage();return {kind:'api-host',platform:process.platform,uptimeSeconds:Math.floor(process.uptime()),processResidentBytes:mem.rss,systemFreeBytes:os.freemem(),systemTotalBytes:os.totalmem(),loadAverage:os.loadavg(),capturedAt:new Date().toISOString(),note:'These are measurements of the JARVIS API host, not Android device telemetry.'}}
async function state(config){const key=path.resolve(config.dataDir);if(!stores.has(key)){const root=path.join(key,'intelligence');await fs.mkdir(root,{recursive:true,mode:0o700});const game=new GameSession();const store={root,game,backup:new VaultBackup(key),mcp:null,started:Date.now(),rl:{status:'idle',episode:0,episodes:0,successes:0}};
 try{const raw=JSON.parse(await fs.readFile(path.join(root,'game-trace.json'),'utf8'));store.game.replay(raw.trace);}catch{}
 try{const learned=JSON.parse(await fs.readFile(path.join(root,'learned-policy.json'),'utf8'));const result=evaluateLearnedPolicy(learned);store.rl={status:'completed',episode:learned.episodes,episodes:learned.episodes,successes:learned.successes,result,restored:true};}catch{}
 stores.set(key,store)}return stores.get(key);}
async function saveGame(s){const f=path.join(s.root,'game-trace.json');await fs.writeFile(f,JSON.stringify({schema:1,trace:s.game.state().trace}),{mode:0o600});}
export async function shutdownIntelligence(){for(const s of stores.values()){await s.mcp?.close();if(s.rl?.process&&!s.rl.process.killed)s.rl.process.kill('SIGTERM')}stores.clear()}
export async function handleIntelligence(req,res,url,user,config){if(!url.pathname.startsWith('/api/intelligence'))return false;
 try{assertOwner(req,user);const s=await state(config);const route=url.pathname,method=req.method;
 if(method==='GET'&&route==='/api/intelligence/status'){send(res,200,{schema:'jarvis.intelligence.v1',host:hostStats(),game:s.game.state(),mcp:{active:s.mcp?.ready===true,server:s.mcp?.entry.id||null},features:{encryptedSnapshots:true,gameEnvironment:true,decisionShortlisting:true,stdioMcp:true,externalAutomation:false}});return true;}
 if(method==='POST'&&route==='/api/intelligence/decide'){const b=await json(req);send(res,200,routeTriage(b.query,b.candidates));return true;}
 if(method==='POST'&&route==='/api/intelligence/context'){const b=await json(req);send(res,200,assembleContext(b.records,b.budget));return true;}
 if(method==='GET'&&route==='/api/intelligence/game'){send(res,200,s.game.state());return true;}
 if(method==='POST'&&route==='/api/intelligence/game/reset'){await json(req);const data=s.game.reset();await saveGame(s);send(res,200,data);return true;}
 if(method==='POST'&&route==='/api/intelligence/game/step'){const b=await json(req);const data=s.game.step(b.action);await saveGame(s);send(res,200,data);return true;}
 if(method==='POST'&&route==='/api/intelligence/game/auto'){const b=await json(req);const count=b.steps===undefined?1:b.steps;if(!Number.isInteger(count)||count<1||count>50)reject('budget','One to fifty automatic steps allowed');let result=s.game.state();for(let i=0;i<count&&!result.terminated;i++){const a=result.policy.next;if(!a)break;result=s.game.step(a)}await saveGame(s);send(res,200,result);return true;}
 if(method==='POST'&&route==='/api/intelligence/game/rl/start'){const b=await json(req);const count=b.episodes??3500;if(!Number.isInteger(count)||count<100||count>20000)reject('invalid_budget','Episodes must be from 100 to 20,000');if(s.rl.status==='running')reject('already_running','Training is already running',409);
  s.rl={status:'running',episode:0,episodes:count,successes:0,startedAt:new Date().toISOString(),result:null};
  const proc=spawn('python3',[RL_SCRIPT,'--episodes',String(count),'--output',path.join(s.root,'learned-policy.json')],{stdio:['ignore','pipe','pipe'],windowsHide:true,env:{...workerEnvironment(),PYTHONDONTWRITEBYTECODE:'1'}});s.rl.process=proc;let buffer='',errorOutput='';
  proc.stdout.setEncoding('utf8');proc.stdout.on('data',chunk=>{buffer+=chunk;if(buffer.length>65536)buffer=buffer.slice(-32768);let idx;while((idx=buffer.indexOf('\n'))!==-1){const line=buffer.slice(0,idx);buffer=buffer.slice(idx+1);try{const evt=JSON.parse(line);if(evt.event==='progress'){s.rl.episode=evt.episode;s.rl.successes=evt.successes;}if(evt.event==='complete'){s.rl.episode=evt.episodes;s.rl.successes=evt.successes;s.rl.result=evt.replay;}}catch{}}});
  proc.stderr.on('data',chunk=>{errorOutput=(errorOutput+chunk.toString()).slice(-2048)});
  proc.on('error',e=>{s.rl.status='failed';s.rl.error=e.message;s.rl.process=null});proc.on('close',code=>{if(s.rl.status==='running')s.rl.status=code===0&&s.rl.result?'completed':'failed';if(s.rl.status==='failed')s.rl.error=errorOutput||'Training terminated';s.rl.finishedAt=new Date().toISOString();s.rl.process=null;});
  send(res,202,{status:'running',episodes:count});return true;}
 if(method==='GET'&&route==='/api/intelligence/game/rl/status'){const {process:_child,...publicState}=s.rl;send(res,200,publicState);return true;}
 if(method==='GET'&&route==='/api/intelligence/game/rl/evaluate'){if(s.rl.status!=='completed'||!s.rl.result)reject('not_trained','Train a policy first',409);send(res,200,{...s.rl.result,policy:'learned Q-table',trainingEpisodes:s.rl.episodes});return true;}
 if(method==='GET'&&route==='/api/intelligence/backups'){send(res,200,{backups:await s.backup.list()});return true;}
 if(method==='POST'&&route==='/api/intelligence/backups'){const b=await json(req);send(res,201,await s.backup.create(b.passphrase));return true;}
 const backupPath=/^\/api\/intelligence\/backups\/([0-9a-f-]{36})\/(preview|restore)$/.exec(route);
 if(method==='POST'&&backupPath){const b=await json(req);send(res,200,backupPath[2]==='preview'?await s.backup.preview(backupPath[1],b.passphrase):await s.backup.restore(backupPath[1],b.passphrase,b.confirm));return true;}
 if(method==='GET'&&route==='/api/intelligence/mcp'){send(res,200,{servers:SERVER_CATALOG.map(x=>({id:x.id,name:x.name,class:x.class,repo:x.repo,cost:x.cost,platform:x.platform,status:x.status})),connected:s.mcp?.ready?s.mcp.entry.id:null});return true;}
 if(method==='POST'&&route==='/api/intelligence/mcp/connect'){const b=await json(req);if(b.confirm!==true)reject('approval','Confirm MCP server connection',403);if(s.mcp)await s.mcp.close();s.mcp=new McpSession(b.serverId);const info=await s.mcp.connect();send(res,200,{server:info.serverInfo,protocolVersion:info.protocolVersion});return true;}
 if(method==='POST'&&route==='/api/intelligence/mcp/disconnect'){await json(req);await s.mcp?.close();s.mcp=null;send(res,200,{disconnected:true});return true;}
 if(method==='POST'&&['/api/intelligence/mcp/select','/api/intelligence/mcp/schema'].includes(route)){
   if(!s.mcp?.ready)reject('disconnected','Connect an MCP server first',409);
   const body=await json(req),tools=await s.mcp.listTools();
   const result=route.endsWith('/select')?await shortlistTools(tools,body.query):reviewedSchema(tools,body);
   send(res,200,result);return true;
 }
 if(method==='GET'&&route==='/api/intelligence/mcp/tools'){if(!s.mcp?.ready)reject('disconnected','Connect an MCP server first',409);send(res,200,{tools:(await s.mcp.listTools()).map(t=>({...t,schemaHash:schemaHash(t)}))});return true;}
 if(method==='POST'&&route==='/api/intelligence/mcp/call'){const b=await json(req);if(!s.mcp?.ready)reject('disconnected','Connect an MCP server first',409);send(res,200,await s.mcp.callTool(b.name,b.arguments,b.approved,b.schemaHash));return true;}
 reject('not_found','Unknown Intelligence endpoint',404);
 }catch(e){if(res.headersSent){res.destroy?.();return true;}send(res,e instanceof ApiFault?e.status:400,{error:e instanceof ApiFault?e.code:'operation_failed',message:String(e.message).slice(0,200)});return true;}
}
