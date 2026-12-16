/** Minimal stdio MCP JSON-RPC test server using real initialize/tools/list/tools/call. */
import readline from 'node:readline';
const tools=[{name:'sum',description:'Add two finite numbers. Pure and read-only.',inputSchema:{type:'object',properties:{a:{type:'number'},b:{type:'number'}},required:['a','b'],additionalProperties:false}}];
for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
 let req;try{req=JSON.parse(line)}catch{continue}
 if(req.id===undefined)continue;
 const output={jsonrpc:'2.0',id:req.id};try{
 if(req.method==='initialize')output.result={protocolVersion:'2025-11-25',capabilities:{tools:{listChanged:false}},serverInfo:{name:'jarvis-demo',version:'1.0.0'}};
 else if(req.method==='tools/list')output.result={tools};
 else if(req.method==='tools/call'&&req.params?.name==='sum'){
  const {a,b}=req.params.arguments||{};if(!Number.isFinite(a)||!Number.isFinite(b))throw Error('Finite numeric parameters required');output.result={content:[{type:'text',text:String(a+b)}],isError:false};
 }else output.error={code:-32601,message:'Method or tool not found'};
 }catch(e){output.error={code:-32602,message:e.message}}process.stdout.write(JSON.stringify(output)+'\n');
}
