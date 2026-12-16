import test from 'node:test';import assert from 'node:assert/strict';
import {McpSession,SERVER_CATALOG} from '../src/mcp-client.mjs';
test('demo MCP session negotiates protocol, lists tools, and executes approved read-only call',async()=>{
 const m=new McpSession('jarvis-demo');try{await m.connect();const tools=await m.listTools();assert.ok(tools.some(t=>t.name==='sum'));
 const result=await m.callTool('sum',{a:2,b:3},true);assert.equal(result.content[0].text,'5');
 await assert.rejects(m.callTool('sum',{a:1,b:1},false));await assert.rejects(m.callTool('shell',{cmd:'rm -rf'},true));
 }finally{await m.close()}
});
test('only allowlisted MCP catalog servers are connectable',async()=>{
 assert.ok(SERVER_CATALOG.some(x=>x.id==='jarvis-demo'));assert.throws(()=>new McpSession('evil'));
});
