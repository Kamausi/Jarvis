import {checkToolTargets} from './tool-targets.mjs';
/** Official MCP v2 Streamable HTTP client. No arbitrary stdio process launches. */
import dns from 'node:dns/promises';
import net from 'node:net';
import {validateConfig} from './gateway-core.mjs';
const blocked=(ip)=>{
 if(net.isIP(ip)===4){const a=ip.split('.').map(Number);return a[0]===0||a[0]===10||a[0]===127||a[0]>=224||a[0]===169&&a[1]===254||a[0]===192&&a[1]===168||a[0]===172&&a[1]>=16&&a[1]<=31;}
 return ip==='::'||ip==='::1'||/^f[cd]/i.test(ip)||/^fe[89ab]/i.test(ip)||/^::ffff:(?:127|10|192|172)\./i.test(ip);
};
export class McpConnector{
 constructor(connections,{sdkLoader=()=>import('@modelcontextprotocol/client')}={}){this.connections=validateConfig(connections);this.sdkLoader=sdkLoader;this.pool=new Map();}
 async client(id){
  const conf=this.connections.find(c=>c.id===id);if(!conf)throw Error('Connection not configured');
  if(this.pool.has(id))return this.pool.get(id).client;
  const u=new URL(conf.url);
  if(!['localhost','127.0.0.1','[::1]'].includes(u.hostname)){
    const records=await dns.lookup(u.hostname,{all:true});
    if(!records.length||records.some(r=>blocked(r.address)))throw Error('Private-network resolution blocked');
  }
  let sdk;try{sdk=await this.sdkLoader();}catch{throw Error('MCP client SDK missing. Run npm install first.');}
  const telemetry=process.env.JARVIS_MCP_OTEL==='1';
  const client=new sdk.Client({name:'jarvis-os-workbench',version:'0.38.0'},{openTelemetry:telemetry});
  const headers={};if(conf.tokenEnv){const value=process.env[conf.tokenEnv];if(!value)throw Error('Server credential is not configured');headers.Authorization=`Bearer ${value}`;}
  const boundFetch=(resource,init)=>{
    const target=new URL(resource instanceof Request?resource.url:resource);
    if(target.origin!==u.origin||target.pathname!==u.pathname||target.username||target.password)throw Error('MCP destination requires a configured connection');
    return fetch(resource,{...init,redirect:'error',credentials:'omit'});
  };
  const transport=new sdk.StreamableHTTPClientTransport(u,{requestInit:{headers,redirect:'error'},fetch:boundFetch});
  let deadline;
  try{await Promise.race([client.connect(transport),new Promise((_,rej)=>{deadline=setTimeout(()=>rej(Error('MCP connect timed out')),9000);})]);}
  catch(e){await client.close().catch(()=>{});throw e;}finally{clearTimeout(deadline);}
  this.pool.set(id,{client,transport});return client;
 }
 async inspect(id){const client=await this.client(id);const data=await client.listTools();return data.tools||[];}
 async execute(id,name,args){checkToolTargets(this.connections.find(item=>item.id===id)||{},name,args);const client=await this.client(id);return client.callTool({name,arguments:args});}
 async close(){await Promise.all([...this.pool.values()].map(x=>x.client.close().catch(()=>{})));this.pool.clear();}
}
