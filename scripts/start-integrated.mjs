/** Launch original JARVIS Pass 33 and the protected Pass 38 gateway side by side.
 * Pass 33 index.html is intentionally not touched.
 */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createJarvisServer,readConfig} from '../src/server.js';
import {plannerConfig} from '../src/workflow-planner.mjs';
import {createWorkbench} from '../extensions/pass38/server.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const startListening=(server,port,host)=>new Promise((resolve,reject)=>{
 server.once('error',reject);
 server.listen(port,host,()=>{server.removeListener('error',reject);resolve();});
});

export async function startIntegrated({env=process.env,options={}}={}){
 const config=readConfig(env,{rootDir:root,...options});
 if(config.authMode!=='development')throw Error('This local launcher supports JARVIS_AUTH_MODE=development only. Use the original Firebase deployment flow separately.');
 if(!config.devToken||config.devToken.length<16)throw Error('Set JARVIS_DEV_TOKEN to a private token of at least 16 characters.');
 if(config.host!=='127.0.0.1'&&config.host!=='localhost')throw Error('Integrated launcher must use JARVIS_HOST=127.0.0.1');
 const confFile=env.JARVIS_MCP_CONFIG||path.join(root,'extensions','pass38','servers.local.json');
 let manifest={};
 try{manifest=JSON.parse(await readFile(confFile,'utf8'));}
 catch(e){if(e.code!=='ENOENT')throw e;}
 const gateway=createWorkbench({
  connections:manifest.connections??[],plugins:manifest.plugins??[],pluginEnv:env,schedulingPolicy:env.JARVIS_QUEUE_POLICY||'fifo',plannerOptions:plannerConfig(env),
  mutations:env.JARVIS_MCP_ALLOW_MUTATIONS==='true',
  secret:env.JARVIS_MCP_UI_TOKEN||config.devToken,
  approvalSecret:env.JARVIS_MCP_APPROVAL_SECRET||null,
  jobStore:env.JARVIS_TASK_STORE||path.join(config.dataDir,'mcp','jobs.json'),
 });
 await startListening(gateway.server,config.mcpPort,'127.0.0.1');
 const app=createJarvisServer({config});
 try{await startListening(app,config.port,config.host);}
 catch(e){await gateway.close();throw e;}
 const close=async()=>{
  if(app.listening)await new Promise(resolve=>app.close(resolve));
  await gateway.close();
 };
 return {app,gateway,config,close};
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===path.resolve(process.argv[1])){
 startIntegrated().then(({config,close})=>{
  console.log('JARVIS Pass 33 original dashboard: http://127.0.0.1:'+config.port+'/');
  console.log('MCP & Agent Tasks workbench: http://127.0.0.1:'+config.port+'/workbench/');
  console.log('Approved neural bust: http://127.0.0.1:'+config.port+'/neural-bust/');
  let closing=false;
  const shut=()=>{if(closing)return;closing=true;close().then(()=>process.exit(0),e=>{console.error(e);process.exit(1);});};
  process.once('SIGINT',shut);process.once('SIGTERM',shut);
 }).catch(e=>{console.error(e?.stack||String(e));process.exitCode=1;});
}
