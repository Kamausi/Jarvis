/** Local MCP Streamable HTTP protocol fixture (not a general-purpose MCP server).
 * Serves a single read-only get_info tool for safe end-to-end experiments.
 */
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const protocols=['2026-07-28','2025-11-25'];
function response(id,result){return {jsonrpc:'2.0',id,result};}
export function createDemoMcp(){
 return createServer(async(req,res)=>{
  if(req.url!=='/mcp'||req.method!=='POST'){res.writeHead(404);res.end();return;}
  if(req.headers.origin && !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(req.headers.origin)){res.writeHead(403);res.end();return;}
  let chunks=[],length=0;
  for await(const c of req){length+=c.length;if(length>16000){res.writeHead(413);res.end();return;}chunks.push(c);}
  let data;try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{res.writeHead(400);res.end();return;}
  const requested=data.method==='initialize'?data.params?.protocolVersion:req.headers['mcp-protocol-version'];
  const version=protocols.includes(requested)?requested:protocols[0];
  const send=obj=>{res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','mcp-protocol-version':version});res.end(JSON.stringify(obj));};
  if(data.method==='notifications/initialized'){res.writeHead(202);res.end();return;}
  if(!Object.hasOwn(data,'id')){res.writeHead(202);res.end();return;}
  if(data.method==='initialize')return send(response(data.id,{protocolVersion:version,capabilities:{tools:{listChanged:false}},serverInfo:{name:'jarvis-pass37-safe-fixture',version:'0.37.0'}}));
  if(data.method==='tools/list')return send(response(data.id,{tools:[{name:'get_info',description:'Read fixture status; no files or accounts are accessed',inputSchema:{type:'object',properties:{},additionalProperties:false},outputSchema:{type:'object',properties:{ready:{type:'boolean'}},required:['ready'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false}}]}));
  if(data.method==='tools/call'&&data.params?.name==='get_info')return send(response(data.id,{isError:false,structuredContent:{ready:true},content:[{type:'text',text:'JARVIS local MCP fixture is responding. This is a demo tool, not a live external integration.'}]}));
  return send({jsonrpc:'2.0',id:data.id,error:{code:-32601,message:'Method not found'}});
 });
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const port=Number(process.env.MCP_DEMO_PORT||3999);
 createDemoMcp().listen(port,'127.0.0.1',()=>console.log('Demo MCP fixture listening on http://127.0.0.1:'+port+'/mcp'));
}
