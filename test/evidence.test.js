import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createJarvisServer } from '../src/server.js';
import { vaultCall } from '../src/file-vault-api.js';

const revision = 'a'.repeat(64);
const model = 'mistralai/Mistral-Multimodal-Embed-1B';
const root = path.resolve(import.meta.dirname, '..');
const script = path.join(root, 'runtime/vault/jarvis_vault.py');

async function listening(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}

async function fixture(t, options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-evidence-'));
  const source = path.join(dir, 'source');
  await fs.mkdir(source);
  const history = [];
  const modes = { vector: true, revision };
  const mock = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    history.push({ url: req.url, auth: req.headers.authorization, role:req.headers['x-jarvis-embedding-role'], bytes });
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer embedding-fixture') { res.writeHead(403); return res.end('{}'); }
    const metadata = { dimensions: options.evidenceDimensions || 1024, model: options.evidenceModel || model, revision: modes.revision };
    if (req.url === '/health') return res.end(JSON.stringify(metadata));
    if (modes.beforeEmbedding) await modes.beforeEmbedding();
    const embedding = Array(modes.vector ? metadata.dimensions : 3).fill(0);
    embedding[bytes.includes(Buffer.from('forest')) ? 0 : 1] = 1;
    return res.end(JSON.stringify({ ...metadata, embedding }));
  });
  const evidenceUrl = await listening(mock);
  const config = { rootDir: root, vaultScript: script, dataDir: path.join(dir, 'data'),
    authMode: 'development', devToken: 'jarvis-fixture', evidenceUrl, evidenceToken: 'embedding-fixture', ...options };
  const app = createJarvisServer({ config });
  const base = await listening(app);
  t.after(async () => {
    await Promise.all([app, mock].map(server => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); }));
    await fs.rm(dir, { recursive: true, force: true });
  });
  function vault(uid, ...args) {
    return JSON.parse(execFileSync('python3', [script, ...args], { input: '{}',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', JARVIS_VAULT_UID: uid, JARVIS_VAULT_DB: path.join(config.dataDir, 'vault/index.sqlite') } }));
  }
  async function populate(uid) {
    const grant = vault(uid, 'grant', source);
    vault(uid, 'index');
    const items = (await vaultCall(config, uid, 'search', {})).items;
    return { grant, refs: Object.fromEntries(items.map(item => [item.name, item.ref])) };
  }
  async function call(route, method = 'GET', body, auth = true) {
    const response = await fetch(base + route, { method, headers: {
      ...(auth ? { Authorization: 'Bearer jarvis-fixture' } : {}), ...(body ? { 'Content-Type': 'application/json' } : {})
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { code: response.status, body: await response.json() };
  }
  return { dir, source, history, modes, populate, vault, call, config };
}

test('authorized evidence supports cross-modal retrieval, durable source refs and removal', async t => {
  const f = await fixture(t);
  // A test provider supplies vectors to exercise the complete HTTP/vault path without model weights.
  await fs.writeFile(path.join(f.source, 'tree.png'), Buffer.concat([Buffer.from([137,80,78,71]), Buffer.from('forest')]));
  await fs.writeFile(path.join(f.source, 'ocean.txt'), 'ocean waves');
  const { refs } = await f.populate('local-dev');
  assert.equal((await f.call('/api/evidence/status', 'GET', null, false)).code, 401);
  assert.equal(f.history.length, 0);
  const index = ref => f.call('/api/evidence/index', 'POST', { ref });
  assert.equal((await index(refs['tree.png'])).body.modality, 'image');
  assert.equal((await index(refs['ocean.txt'])).body.modality, 'text');
  assert.equal((await index(refs['tree.png'])).code, 200);
  assert.equal((await f.call('/api/evidence/status')).body.indexed, 2);
  const text = (await f.call('/api/evidence/search', 'POST', { text: 'forest trail', limit: 1 })).body;
  assert.deepEqual(text.items.map(item => [item.name, item.score]), [['tree.png', 1]]);
  assert.ok(!('vector' in text.items[0]) && !('path' in text.items[0]));
  const related = (await f.call('/api/evidence/search', 'POST', { ref: refs['ocean.txt'] })).body;
  assert.equal(related.items[0].ref, refs['ocean.txt']);
  assert.ok(f.history.every(req => req.auth === 'Bearer embedding-fixture'));
  const before = f.history.length;
  assert.equal((await f.call('/api/evidence/search', 'POST', { text: 'forest', url: 'https://example.com' })).code, 400);
  assert.equal((await f.call('/api/evidence/index', 'POST', { ref: '/tmp/file' })).code, 400);
  assert.equal(f.history.length, before);
  const deletePath = '/api/evidence/index/' + refs['ocean.txt'];
  assert.deepEqual((await f.call(deletePath, 'DELETE')).body, { removed: true });
  assert.deepEqual((await f.call(deletePath, 'DELETE')).body, { removed: false });
  const raw = execFileSync('python3', ['-c',
    "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);print(c.execute('select count(*),length(vector) from evidence_vectors').fetchone())",
    path.join(f.config.dataDir, 'vault/index.sqlite')], { encoding: 'utf8' });
  assert.match(raw, /\(1, 4096\)/);
});

test('edited, revoked and other-user evidence cannot be returned or embedded', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.source, 'note.txt'), 'forest');
  const { grant, refs } = await f.populate('local-dev');
  const other = await f.populate('other-user');
  const ref = refs['note.txt'];
  assert.equal((await f.call('/api/evidence/index', 'POST', { ref })).code, 200);
  const requests = f.history.length;
  assert.equal((await f.call('/api/evidence/search', 'POST', { ref: other.refs['note.txt'] })).code, 404);
  assert.equal(f.history.length, requests);
  await fs.writeFile(path.join(f.source, 'note.txt'), 'a different source');
  assert.deepEqual((await f.call('/api/evidence/search', 'POST', { text: 'forest' })).body.items, []);
  assert.equal((await f.call('/api/evidence/index', 'POST', { ref })).code, 200);
  f.vault('local-dev', 'revoke', grant.root);
  assert.deepEqual((await f.call('/api/evidence/search', 'POST', { text: 'forest' })).body.items, []);
  await f.populate('local-dev');
  assert.equal((await f.call('/api/evidence/status')).body.indexed, 0);
});

test('dimension or model snapshot mismatch cannot mix vector spaces', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.source, 'note.txt'), 'forest');
  const { refs } = await f.populate('local-dev');
  const ref = refs['note.txt'];
  f.modes.vector = false;
  assert.equal((await f.call('/api/evidence/index', 'POST', { ref })).code, 502);
  assert.equal((await f.call('/api/evidence/status')).body.indexed, 0);
  f.modes.vector = true;
  await f.call('/api/evidence/index', 'POST', { ref });
  f.modes.revision = 'b'.repeat(64);
  assert.deepEqual((await f.call('/api/evidence/search', 'POST', { text: 'forest' })).body.items, []);
  assert.equal((await f.call('/api/evidence/status')).body.indexed, 0);
});

test('a separately configured encoder can index and query its own three-dimensional space', async t => {
  const f = await fixture(t, { evidenceModel: 'lab/demo-encoder', evidenceDimensions: 3 });
  await fs.writeFile(path.join(f.source, 'note.txt'), 'forest');
  const { refs } = await f.populate('local-dev');
  const indexed = await f.call('/api/evidence/index', 'POST', { ref: refs['note.txt'] });
  assert.equal(indexed.code, 200);
  assert.equal((await f.call('/api/evidence/status')).body.provider, 'custom');
  const found = await f.call('/api/evidence/search', 'POST', { text: 'forest' });
  assert.equal(found.body.items[0].score, 1);
});

test('revoking an approved root while a file is being encoded prevents the pending write', async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.source, 'note.txt'), 'forest');
  const { grant, refs } = await f.populate('local-dev');
  let received, resume;
  const started = new Promise(resolve => { received = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  f.modes.beforeEmbedding = () => { received(); return gate; };
  const pending = f.call('/api/evidence/index', 'POST', { ref: refs['note.txt'] });
  await started;
  try {
    f.vault('local-dev', 'revoke', grant.root);
    await f.populate('local-dev');
  } finally { resume(); }
  // Regranting a folder does not revive an index request made under an earlier grant.
  assert.equal((await pending).body.error, 'source_changed');
  assert.equal((await f.call('/api/evidence/status')).body.indexed, 0);
});

test('EmbeddingGemma routes search and document prompts separately and refuses video with the text/image profile',async t=>{
 const f=await fixture(t,{evidenceModel:'google/embeddinggemma-2',evidenceDimensions:768});
 await fs.writeFile(path.join(f.source,'tree.png'),'forest');
 await fs.writeFile(path.join(f.source,'clip.mp4'),'ftyp test');
 const {refs}=await f.populate('local-dev');
 assert.equal((await f.call('/api/evidence/status')).body.provider,'embeddinggemma2');
 assert.equal((await f.call('/api/evidence/index','POST',{ref:refs['tree.png']})).code,200);
 assert.equal((await f.call('/api/evidence/search','POST',{text:'forest'})).body.items[0].ref,refs['tree.png']);
 assert.deepEqual(f.history.filter(r=>r.url==='/embed').map(x=>x.role),['document','query']);
 const count=f.history.length;
 assert.equal((await f.call('/api/evidence/index','POST',{ref:refs['clip.mp4']})).code,415);
 assert.equal(f.history.length,count);
});
