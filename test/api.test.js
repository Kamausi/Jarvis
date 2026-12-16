import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createJarvisServer } from '../src/server.js';

async function withServer(run) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-api-'));
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-root-'));
  await fs.writeFile(path.join(rootDir, 'index.html'), '<!doctype html><title>JARVIS</title>');
  const server = createJarvisServer({
    config: {
      host: '127.0.0.1', port: 0, rootDir, dataDir,
      authMode: 'development', devToken: 'test-token', provider: 'auto',
      llamaUrl: 'http://127.0.0.1:1', ollamaUrl: 'http://127.0.0.1:2', inferenceTimeoutMs: 100
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await run(base, { dataDir, rootDir }); }
  finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dataDir, { recursive: true, force: true });
    await fs.rm(rootDir, { recursive: true, force: true });
  }
}

const auth = { Authorization: 'Bearer test-token' };
const jsonHeaders = { ...auth, 'Content-Type': 'application/json' };

test('development API requires bearer authentication and never exposes the secret in config', async () => {
  await withServer(async (base) => {
    const config = await fetch(`${base}/api/config`).then((r) => r.json());
    assert.deepEqual(config, { authMode: 'development', agentProtocol: 'jarvis.agent.v1' });
    assert.equal(JSON.stringify(config).includes('test-token'), false);

    const denied = await fetch(`${base}/api/state`);
    assert.equal(denied.status, 401);

    const allowed = await fetch(`${base}/api/state`, { headers: auth });
    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), {
      exists: false, revision: 0, workspace: { tasks: [], messages: [] }
    });
  });
});

test('workspace writes use revision compare-and-swap', async () => {
  await withServer(async (base) => {
    const body = {
      expectedRevision: 0,
      workspace: { tasks: [{ id: 't1', text: 'Test JARVIS', done: false }], messages: [] }
    };
    const saved = await fetch(`${base}/api/state`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify(body) });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { revision: 1 });

    const stale = await fetch(`${base}/api/state`, { method: 'PUT', headers: jsonHeaders, body: JSON.stringify(body) });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error, 'revision_conflict');
  });
});

test('history append, imports, and pagination are idempotent', async () => {
  await withServer(async (base) => {
    const entry = { id: 'm1', role: 'user', text: 'hello' };
    const first = await fetch(`${base}/api/history`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(entry) }).then((r) => r.json());
    assert.deepEqual(first, { seq: 1, created: true });
    const second = await fetch(`${base}/api/history`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(entry) }).then((r) => r.json());
    assert.deepEqual(second, { seq: 1, created: false });

    const importBody = { batchId: 'batch_12345678', messages: [{ role: 'assistant', text: 'hi' }] };
    const imported = await fetch(`${base}/api/history/import`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(importBody) }).then((r) => r.json());
    assert.deepEqual(imported, { imported: 1, existing: false });
    const repeated = await fetch(`${base}/api/history/import`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify(importBody) }).then((r) => r.json());
    assert.deepEqual(repeated, { imported: 1, existing: true });

    const page = await fetch(`${base}/api/history?limit=1`, { headers: auth }).then((r) => r.json());
    assert.equal(page.messages.length, 1);
    assert.equal(page.messages[0].seq, 2);
    assert.equal(page.nextBefore, 2);

    const older = await fetch(`${base}/api/history?limit=50&before=2`, { headers: auth }).then((r) => r.json());
    assert.deepEqual(older.messages.map((m) => m.seq), [1]);
    assert.equal(older.nextBefore, null);
  });
});

test('assistant works deterministically with generation disabled even with no local model running', async () => {
  await withServer(async (base) => {
    const response = await fetch(`${base}/api/assistant`, {
      method: 'POST', headers: jsonHeaders,
      body: JSON.stringify({ message: 'status', messages: [], generate: false })
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.match(data.reply, /JARVIS local API is online/i);
    assert.equal(data.inference.available, false);
  });
});

test('external-agent bridge advertises approval-by-default and stores idempotent ChatGPT dot handoffs', async () => {
  await withServer(async (base) => {
    const capabilities = await fetch(`${base}/api/agent/capabilities`, { headers: auth }).then((r) => r.json());
    assert.equal(capabilities.protocol, 'jarvis.agent.v1');
    assert.equal(capabilities.handoff.executesAutomatically, false);
    assert.equal(capabilities.handoff.approvalRequired, true);
    assert.equal(capabilities.security.autonomousSpending, false);
    assert.ok(capabilities.compatibleAgentClasses.includes('chatgpt-dot'));

    const handoff = {
      id: 'dot-task-0001', provider: 'chatgpt-dot', agentId: 'future-dot',
      goal: 'Review the JARVIS repository and propose a safe change.',
      context: 'Do not modify production without approval.',
      requestedActions: ['read repository', 'propose patch']
    };
    const firstResponse = await fetch(`${base}/api/agent/handoffs`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify(handoff)
    });
    assert.equal(firstResponse.status, 202);
    const first = await firstResponse.json();
    assert.equal(first.existing, false);
    assert.equal(first.handoff.status, 'pending_review');
    assert.equal(first.handoff.approvalRequired, true);

    const repeatResponse = await fetch(`${base}/api/agent/handoffs`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify(handoff)
    });
    assert.equal(repeatResponse.status, 200);
    assert.equal((await repeatResponse.json()).existing, true);

    const listed = await fetch(`${base}/api/agent/handoffs`, { headers: auth }).then((r) => r.json());
    assert.equal(listed.handoffs.length, 1);
    assert.equal(listed.handoffs[0].provider, 'chatgpt-dot');
  });
});

test('static serving blocks traversal and preserves SPA fallback', async () => {
  await withServer(async (base, { rootDir }) => {
    await fs.mkdir(path.join(rootDir, 'public'), { recursive: true });
    await fs.writeFile(path.join(rootDir, 'public', 'app.js'), 'console.log("ok")');

    const asset = await fetch(`${base}/app.js`);
    assert.equal(asset.status, 200);
    assert.match(await asset.text(), /console\.log/);

    const spa = await fetch(`${base}/settings/deep-link`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /JARVIS/);

    const traversal = await fetch(`${base}/%2e%2e/%2e%2e/etc/passwd`);
    assert.equal(traversal.status, 200);
    assert.match(await traversal.text(), /JARVIS/);
  });
});

test('decision form can count private open tasks once, refuses action upgrades and never stores the prompt',async()=>{
 await withServer(async (base,{dataDir})=>{
  const route=(url,b)=>fetch(base+url,{method:'POST',headers:jsonHeaders,body:JSON.stringify(b)});
  const decision='/api/decide/route',receipts='/api/decide/receipts';
  assert.equal((await fetch(base+receipts)).status,401);
  let r=await fetch(base+'/api/state',{method:'PUT',headers:jsonHeaders,body:JSON.stringify({expectedRevision:0,workspace:{tasks:[{id:'t1',text:'Private item',done:false}],messages:[]}})});
  assert.equal(r.status,200);
  const read=await(await route(decision,{text:'How many open tasks do I have?',privacy:'private',action:'read'})).json();
  assert.equal(read.route,'task-counts');
  assert.equal((await fs.stat(path.join(dataDir,'decision-receipts.sqlite'))).mode & 0o777,0o600);
  const endpoint=receipts+'/'+read.id+'/read';
  assert.equal((await route(endpoint,{uid:'other-user'})).status,400);
  assert.deepEqual((await(await route(endpoint,{})).json()).counts,{open:1,completed:0,total:1});
  await fetch(base+'/api/state',{method:'PUT',headers:jsonHeaders,body:JSON.stringify({expectedRevision:1,workspace:{tasks:[],messages:[]}})});
  assert.equal((await(await route(endpoint,{})).json()).counts.open,1);
  const purchase=await(await route(decision,{text:'Private purchase prompt',privacy:'private',action:'purchase'})).json();
  assert.equal(purchase.route,'blocked');assert.equal((await route(receipts+'/'+purchase.id+'/read',{})).status,403);
  const list=await(await fetch(base+receipts,{headers:auth})).text();
  assert.doesNotMatch(list,/Private purchase prompt|Private item|other-user/);
 });
});
