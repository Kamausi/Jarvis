import test from 'node:test';
import assert from 'node:assert/strict';
import {createWorkbench} from '../server.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const read={name:'clock',description:'Current time',annotations:{readOnlyHint:true},inputSchema:{type:'object'}};
const write={name:'delete_notes',description:'Delete notes',inputSchema:{type:'object'}};
const fake={inspect:async()=>[read,write],execute:async(id,name)=>({content:[{type:'text',text:id+' '+name}]})};
async function withServer(options,fn){
 const dir=await mkdtemp(join(tmpdir(),'jarvis-direct-'));
 const wb=createWorkbench({effectStore:join(dir,'effects.sqlite'),connections:[{id:'ref',url:'http://127.0.0.1:9999/mcp',allowReadOnlyTools:['clock']}],adapter:fake,...options});
 await new Promise(resolve=>wb.server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+wb.server.address().port;
 const request=async (path,data,opts={})=>{const result=await fetch(url+path,{method:data?'POST':'GET',headers:{'Content-Type':'application/json',...opts.headers},body:data?JSON.stringify(data):undefined});return {status:result.status,body:await result.json()};};
 try{await fn(request,url);}finally{await wb.close();await rm(dir,{recursive:true,force:true});}
}
test('configured connection starts unverified and tool list requires handshake',async()=>{
 await withServer({},async request=>{
  const conf=await request('/api/connections');assert.equal(conf.body.items[0].status,'configured');
  const call=await request('/api/mcp/call',{id:'ref',toolName:'clock',args:{}});assert.equal(call.status,403);
  const inspected=await request('/api/mcp/inspect',{id:'ref'});assert.equal(inspected.body.tools.length,2);
  assert.equal(inspected.body.tools[0].policy,'read');assert.equal(inspected.body.tools[1].policy,'approval');
  const read=await request('/api/mcp/call',{id:'ref',toolName:'clock',args:{}});assert.equal(read.status,200);
  const denied=await request('/api/mcp/call',{id:'ref',toolName:'delete_notes',args:{}});assert.equal(denied.status,403);
 });
});
test('one-time approval only works after mutation mode is enabled',async()=>{
 await withServer({mutations:true,approvalSecret:'a-very-long-approval-secret'},async request=>{
  await request('/api/mcp/inspect',{id:'ref'});
  const unauthorized=await request('/api/mcp/approval',{id:'ref',toolName:'delete_notes',args:{notes:'a'}});assert.equal(unauthorized.status,403);
  const grant=await request('/api/mcp/approval',{id:'ref',toolName:'delete_notes',args:{notes:'a'}},{headers:{'X-Jarvis-Approval':'a-very-long-approval-secret'}});
  assert.equal(grant.status,200);
  const bad=await request('/api/mcp/call',{id:'ref',toolName:'delete_notes',args:{notes:'b'},approvalId:grant.body.approvalId});assert.equal(bad.status,403);
  const replay=await request('/api/mcp/call',{id:'ref',toolName:'delete_notes',args:{notes:'a'},approvalId:grant.body.approvalId});assert.equal(replay.status,403);
  const grant2=await request('/api/mcp/approval',{id:'ref',toolName:'delete_notes',args:{notes:'a'}},{headers:{'X-Jarvis-Approval':'a-very-long-approval-secret'}});
  const good=await request('/api/mcp/call',{id:'ref',toolName:'delete_notes',args:{notes:'a'},approvalId:grant2.body.approvalId});assert.equal(good.status,200);
 });
});
test('cross-origin request is blocked and token authentication is required',async()=>{
 await withServer({secret:'safe-secret'},async (request)=>{
  const u=await request('/api/health');assert.equal(u.status,401);
  const auth=await request('/api/health',undefined,{headers:{Authorization:'Bearer safe-secret'}});assert.equal(auth.status,200);
  const cross=await request('/api/catalog',undefined,{headers:{Origin:'https://malicious.example',Authorization:'Bearer safe-secret'}});assert.equal(cross.status,403);
 });
});

test('sensitive tools cannot be approved without an administrator passphrase',async()=>{
  await withServer({mutations:true},async request=>{
    await request('/api/mcp/inspect',{id:'ref'});
    const result=await request('/api/mcp/approval',{id:'ref',toolName:'delete_notes',args:{}});
    assert.equal(result.status,403);
  });
});

test('existing JARVIS application can be mounted without replacing the workbench',async()=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=await mkdtemp(join(tmpdir(),'jarvis-host-'));
  try{
    await writeFile(join(dir,'index.html'),'<h1>Original JARVIS app preserved</h1>');
    await withServer({appRoot:dir},async (_request,url)=>{
      const page=await fetch(url+'/jarvis/');
      assert.equal(page.status,200);
      assert.match(await page.text(),/Original JARVIS app preserved/);
      const traversal=await fetch(url+'/jarvis/%2e%2e/README.md');
      assert.notEqual(traversal.status,200);
    });
  }finally{await rm(dir,{recursive:true,force:true});}
});
