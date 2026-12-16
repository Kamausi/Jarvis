import test from 'node:test';
import assert from 'node:assert/strict';
import {createDemoMcp} from '../integration/demo-mcp-server.mjs';
test('local MCP protocol fixture initializes and advertises only a read-only tool',async()=>{
 const server=createDemoMcp();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const uri=`http://127.0.0.1:${server.address().port}/mcp`;
  const query=async(method,params={})=>{const x=await fetch(uri,{method:'POST',headers:{'content-type':'application/json','accept':'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});assert.equal(x.status,200);return x.json();};
  const init=await query('initialize',{protocolVersion:'2026-07-28',capabilities:{},clientInfo:{name:'test',version:'1.0.0'}});
  assert.equal(init.result.serverInfo.name,'jarvis-pass37-safe-fixture');
  const tools=await query('tools/list');assert.equal(tools.result.tools.length,1);assert.equal(tools.result.tools[0].annotations.readOnlyHint,true);
  const result=await query('tools/call',{name:'get_info',arguments:{}});assert.match(result.result.content[0].text,/local MCP fixture/);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
