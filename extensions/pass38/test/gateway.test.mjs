import test from 'node:test';
import assert from 'node:assert/strict';
import {validateConfig, policyForTool, normalizeRegistryResults, ApprovalVault, sanitizeToolResult} from '../gateway-core.mjs';

test('config refuses unsafe URLs and arbitrary names', () => {
  assert.throws(() => validateConfig([{id:'x', url:'http://evil.example/mcp'}]), /HTTPS|loopback/);
  assert.throws(() => validateConfig([{id:'../x', url:'https://example.com/mcp'}]), /id/i);
  assert.deepEqual(validateConfig([{id:'local',url:'http://127.0.0.1:3989/mcp'}])[0].id,'local');
  assert.throws(()=>validateConfig([{id:'x',url:'https://user:secret@example.com/mcp'}]),/credentials/i);
});

test('policy is deny-by-default except explicitly read-only tools', () => {
  assert.equal(policyForTool({annotations:{readOnlyHint:true}}), 'approval');
  assert.equal(policyForTool({name:'clock',annotations:{readOnlyHint:true}}, ['clock']), 'read');
  assert.equal(policyForTool({name:'clock',annotations:{readOnlyHint:true,destructiveHint:true}}, ['clock']), 'approval');
  assert.equal(policyForTool({annotations:{readOnlyHint:true,destructiveHint:true}}), 'approval');
  assert.equal(policyForTool({name:'read_file'}), 'approval');
});

test('one-time approvals bind server, tool and exact arguments', () => {
  const vault=new ApprovalVault();
  const id=vault.issue({serverId:'fs',toolName:'write_file',args:{path:'a',text:'x'}});
  assert.equal(vault.consume(id,{serverId:'fs',toolName:'write_file',args:{path:'a',text:'wrong'}}),false);
  assert.equal(vault.consume(id,{serverId:'fs',toolName:'write_file',args:{path:'a',text:'x'}}),false);
  const second=vault.issue({serverId:'fs',toolName:'write_file',args:{path:'a',text:'x'}});
  assert.equal(vault.consume(second,{serverId:'fs',toolName:'write_file',args:{path:'a',text:'x'}}),true);
  assert.equal(vault.consume(second,{serverId:'fs',toolName:'write_file',args:{path:'a',text:'x'}}),false);
});

test('registry entries do not imply configured connectivity', () => {
 const list=normalizeRegistryResults({servers:[{server:{name:'io.github.example/test',description:'Test',repository:{url:'https://github.com/example/test'}}}],metadata:{nextCursor:'abc'}});
 assert.equal(list.items.length,1);
 assert.equal(list.items[0].name,'io.github.example/test');
 assert.equal(list.items[0].status,'catalog');
 assert.equal(list.nextCursor,'abc');
});

test('tool content is bounded and avoids leaking binary/base64',()=>{
 const result=sanitizeToolResult({content:[{type:'text',text:'a'.repeat(50000)},{type:'image',data:'secret',mimeType:'image/png'}]});
 assert.ok(JSON.stringify(result).length<15000);
 assert.equal(result.content[1].type,'image');
 assert.equal('data' in result.content[1], false);
});

test('configured trusted read-only tool names must be explicit and validated', () => {
  assert.deepEqual(validateConfig([{id:'local',url:'http://127.0.0.1:3999/mcp',allowReadOnlyTools:['clock']}])[0].allowReadOnlyTools,['clock']);
  assert.throws(()=>validateConfig([{id:'local',url:'http://127.0.0.1:3999/mcp',allowReadOnlyTools:['*']}]), /allowReadOnlyTools/);
  assert.throws(()=>validateConfig([{id:'local',url:'http://127.0.0.1:3999/mcp',allowReadOnlyTools:['a','a']}]), /allowReadOnlyTools/);
});
