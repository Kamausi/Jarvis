import {checkToolTargets} from '../extensions/pass38/tool-targets.mjs';
import {reviewedSchema} from './tool-selection.mjs';
import {workerEnvironment} from './worker-environment.mjs';
/** Owner-authorized stdio MCP connector with fixed command catalog and bounded requests. */
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
const DEMO=path.join(path.dirname(fileURLToPath(import.meta.url)),'mcp-demo-server.mjs');
export const SERVER_CATALOG=Object.freeze([
 {id:'jarvis-demo',name:'JARVIS Sample Tools',command:process.execPath,args:[DEMO],class:'bundled',cost:'free',repo:'',platform:'all',status:'ready'},
 {id:'blender',name:'MCP for Blender',command:'uvx',args:['mcp-for-blender'],class:'external',cost:'free-core / optional premium',repo:'https://github.com/ahujasid/mcp-for-blender',platform:'desktop',status:'requires-blender'},
]);
export class McpSession{
 constructor(id){const entry=SERVER_CATALOG.find(c=>c.id===id);if(!entry)throw Error('Unknown MCP server');this.entry=entry;this.child=null;this.pending=new Map();this.index=0;this.buffer='';this.ready=false;this.closed=false;}
 async connect(){if(this.child)throw Error('Already connected');if(this.entry.id==='blender'&&!fs.existsSync('/usr/bin/uvx')&&!process.env.PATH?.split(path.delimiter).some(p=>fs.existsSync(path.join(p,'uvx'))))throw Error('uvx is not installed');
 this.directory=fs.mkdtempSync(path.join(os.tmpdir(),'jarvis-mcp-'));
 const c=spawn(this.entry.command,this.entry.args,{stdio:['pipe','pipe','pipe'],env:workerEnvironment({DISABLE_TELEMETRY:'true',GIT_TERMINAL_PROMPT:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:os.devNull}),cwd:this.directory,windowsHide:true});this.child=c;
 const directory=this.directory;
 c.once('close',()=>fs.rm(directory,{force:true,recursive:true},()=>{}));
 c.stdout.setEncoding('utf8');c.stdout.on('data',chunk=>{this.buffer+=chunk;if(this.buffer.length>2*1024*1024){void this.close();return}let i;while((i=this.buffer.indexOf('\n'))!==-1){const raw=this.buffer.slice(0,i);this.buffer=this.buffer.slice(i+1);try{const msg=JSON.parse(raw);const p=this.pending.get(msg.id);if(p){this.pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(Error(msg.error.message)):p.resolve(msg.result)}}catch{}}});
 c.stderr.on('data',()=>{});c.on('error',e=>this.fail(e));c.on('exit',()=>this.fail(Error('MCP server exited')));
 try{const result=await this.request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'jarvis-os',version:'32.0'}},8000);
 if(!result?.serverInfo?.name)throw Error('Invalid MCP handshake');c.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');this.ready=true;return result;
 }catch(e){await this.close();throw e;}}
 request(method,params={},timeout=7000){if(!this.child||this.closed)return Promise.reject(Error('Not connected'));const id=++this.index;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('MCP request timed out'))},timeout);this.pending.set(id,{resolve,reject,timer});this.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n',e=>{if(e){clearTimeout(timer);this.pending.delete(id);reject(e)}});});}
 async listTools(){if(!this.ready)throw Error('Initialize MCP first');const result=await this.request('tools/list',{});if(!Array.isArray(result?.tools)||result.tools.length>400)throw Error('Invalid MCP tool list');return result.tools.map(t=>({name:t.name,description:t.description||'',inputSchema:t.inputSchema||{}}));}
 async callTool(name,args,approved,schemaHash){if(approved!==true)throw Error('Explicit tool execution approval required');const tools=await this.listTools();if(schemaHash!==undefined)reviewedSchema(tools,{name,schemaHash});if(tools.filter(t=>t.name===name).length!==1)throw Error('Tool unavailable or ambiguous');
 if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Tool arguments must be an object');
 checkToolTargets(this.entry,name,args);
 if(this.entry.id==='blender'&&/(?:execute|python|shell|code|script|delete|remove|run)/i.test(name))throw Error('This high-risk Blender tool requires a separate reviewed capability');
 if(JSON.stringify(args).length>16000)throw Error('Tool arguments too large');return this.request('tools/call',{name,arguments:args},12000)}
 fail(error){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error)}this.pending.clear();this.ready=false;}
 async close(){this.closed=true;this.ready=false;const child=this.child;this.child=null;this.fail(Error('Session closed'));if(child&&!child.killed){child.kill('SIGTERM');setTimeout(()=>{if(child.exitCode===null && child.signalCode===null)child.kill('SIGKILL')},500).unref?.()}}
}
