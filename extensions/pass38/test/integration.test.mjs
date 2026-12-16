import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const hash=b=>createHash('sha256').update(b).digest('hex');
const pinned='c3bcf6f0042dac24fd2f632bccc50d0e33ea96c2b39cda81f6d76da300629008';

test('tool integration never injects links into the original dashboard or navigation',async()=>{
 const home=await readFile(path.join(root,'index.html'));
 const baseline=await readFile(path.join(root,'docs/pass33-original-index.html'));
 assert.equal(hash(baseline),pinned); // protected original for reversible rollback
 assert.match(home.toString(),/createJarvisBustRenderer/); // approved in-core renderer only
 const html=home.toString('utf8');
 assert.match(html,/hud-dashboard/);
 // The local workbench is reachable from Agent Fleet. The front dashboard and
 // both navigation menus stay identical to the protected original.
 for (const [start,end] of [
  ['function dashboardPage()', '// The core uses raw WebGL'],
  ['const nav=', 'const parent='],
  ['const dashboardChildren=', 'function showDrawer(']
 ]) {
  const section = text => {
   const a=text.indexOf(start), b=text.indexOf(end,a);
   assert.ok(a>=0 && b>a, start);
   return text.slice(a,b);
  };
  assert.equal(section(html),section(baseline.toString('utf8')),start);
 }
});
test('Pass 38 workbench and neural bust are served as standalone assets',async()=>{
 const [workbench,bust]=await Promise.all([
  readFile(path.join(root,'public/workbench.html'),'utf8'),
  readFile(path.join(root,'public/neural-bust.html'),'utf8')
 ]);
 assert.match(workbench,/agent-api/);
 assert.match(bust,/LIP INTERFACE/);
});
