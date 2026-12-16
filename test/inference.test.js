import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import test from 'node:test';

import { createJarvisServer, readConfig } from '../src/server.js';

const MODEL = 'qwen3.5-35b-a3b';
const APP_TOKEN = 'jarvis-test-private-token';
const BACKEND_TOKEN = 'separate-upstream-test-token';
const auth = { Authorization: `Bearer ${APP_TOKEN}` };
const headers = { ...auth, 'Content-Type': 'application/json' };
const health = {
  status: 'ok', engine: 'llm.asm', model: 'Qwen3.5-35B-A3B-Q4_K_M',
  gpu: 'RTX 3090 GA102', temp_c: 61, pstate: 0,
  vram_used_mib: 22000, vram_total_mib: 24576,
  ctx_used: 219, ctx_max: 32768, last_tps: 212.4,
  ip: '192.168.1.250', port: 8080, rx_pkts: 12, tx_pkts: 17
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function bounded(promise, label, ms = 2500) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms); })
    ]);
  } finally { clearTimeout(timer); }
}

function sendJson(res, data, status = 200) {
  const text = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function completion(content = 'A real mock backend reply.', usage = undefined) {
  return {
    id: 'chatcmpl-test', object: 'chat.completion', model: MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    ...(usage ? { usage } : {})
  };
}

function chunk(text, finishReason = null) {
  return {
    id: 'chatcmpl-asm', object: 'chat.completion.chunk', model: MODEL,
    choices: [{ index: 0, delta: text === null ? {} : { content: text }, finish_reason: finishReason }]
  };
}

function frame(data, newline = '\n') {
  return `data: ${typeof data === 'string' ? data : JSON.stringify(data)}${newline}${newline}`;
}

function startSse(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  res.flushHeaders();
}

function finishSse(res, { text = 'Streaming reply.', usage, finishReason = 'stop', done = true } = {}) {
  if (!res.headersSent) startSse(res);
  if (text) res.write(frame(chunk(text)));
  if (finishReason) res.write(frame(chunk(null, finishReason)));
  if (usage) res.write(frame({ id: 'chatcmpl-asm', choices: [], usage }));
  if (done) res.write(frame('[DONE]'));
  res.end();
}

async function readEvents(response, onEvent = () => {}) {
  assert.match(response.headers.get('content-type') || '', /text\/event-stream/);
  const decoder = new TextDecoder();
  let buffer = '';
  let raw = '';
  const events = [];
  function drain() {
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let event = 'message';
      const data = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!data.length) continue;
      const parsed = { event, data: JSON.parse(data.join('\n')) };
      events.push(parsed);
      onEvent(parsed);
    }
  }
  for await (const bytes of response.body) {
    const text = decoder.decode(bytes, { stream: true });
    raw += text;
    buffer += text;
    drain();
  }
  const tail = decoder.decode();
  raw += tail;
  buffer += tail;
  drain();
  assert.equal(raw.includes('\r'), false, 'JARVIS event framing uses LF separators');
  assert.equal(buffer.trim(), '', 'JARVIS must terminate every emitted SSE event');
  return { events, raw };
}

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-inference-'));
  const records = [];
  const mockErrors = [];
  const sockets = new Set();
  const upstream = http.createServer(async (req, res) => {
    try {
      const pieces = [];
      for await (const part of req) pieces.push(part);
      const raw = Buffer.concat(pieces).toString('utf8');
      const record = {
        method: req.method, path: req.url, headers: { ...req.headers }, raw,
        body: raw ? JSON.parse(raw) : undefined
      };
      records.push(record);
      if (req.url === '/health') return sendJson(res, options.health ?? health);
      if (req.url === '/v1/models') {
        return sendJson(res, { object: 'list', data: (options.models ?? [MODEL]).map(id => ({ id, object: 'model' })) });
      }
      if (req.url === '/api/tags') return sendJson(res, { models: [{ name: MODEL }] });
      if (req.url === '/v1/chat/completions' || req.url === '/api/chat') {
        if (options.chat) return await options.chat(req, res, record);
        return sendJson(res, completion());
      }
      return sendJson(res, { error: { message: 'Unexpected mock route' } }, 404);
    } catch (error) {
      mockErrors.push(error);
      if (!res.headersSent) sendJson(res, { error: { message: error.message } }, 500);
      else res.destroy();
    }
  });
  upstream.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;
  await fs.writeFile(path.join(directory, 'index.html'), '<!doctype html><title>JARVIS</title>');
  const config = {
    host: '127.0.0.1', port: 0, rootDir: directory, dataDir: path.join(directory, 'data'),
    authMode: 'development', devToken: APP_TOKEN,
    provider: 'llmasm', llmAsmUrl: upstreamBase, llmAsmMode: 'baremetal', model: MODEL,
    llamaUrl: upstreamBase, ollamaUrl: upstreamBase, inferenceTimeoutMs: 1500,
    ...options.config
  };
  let server;
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    const closes = [new Promise(resolve => upstream.close(resolve))];
    if (server) {
      server.closeAllConnections();
      closes.push(new Promise(resolve => server.close(resolve)));
    }
    await Promise.all(closes);
    await fs.rm(directory, { recursive: true, force: true });
    assert.deepEqual(mockErrors, [], 'the HTTP mock must not fail internally');
  });
  server = createJarvisServer({ env: {}, config });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, upstreamBase, config, records,
    chatRequests: () => records.filter(record => ['/v1/chat/completions', '/api/chat'].includes(record.path)),
    post: (body, route = '/api/assistant', extra = {}) => fetch(`${base}${route}`, {
      method: 'POST', headers, body: JSON.stringify({ message: 'Hello', generate: true, ...body }), ...extra
    }),
    status: () => fetch(`${base}/api/inference/status`, { headers: auth }).then(res => res.json())
  };
}

test('llm.asm configuration is explicit and uses a separate backend credential', () => {
  const config = readConfig({
    JARVIS_PROVIDER: 'llmasm', JARVIS_LLM_ASM_URL: 'http://192.168.1.40:8080/',
    JARVIS_LLM_ASM_MODE: 'linux', JARVIS_LLM_ASM_API_KEY: BACKEND_TOKEN
  });
  assert.equal(config.provider, 'llmasm');
  assert.equal(config.llmAsmUrl, 'http://192.168.1.40:8080');
  assert.equal(config.llmAsmMode, 'linux');
  assert.equal(config.llmAsmApiKey, BACKEND_TOKEN);
  assert.equal(readConfig({ JARVIS_PROVIDER: 'llmasm' }).llmAsmMode, 'baremetal');
  for (const llmAsmUrl of ['', 'file:///etc/passwd', 'ftp://host', 'http://user:secret@host', 'http://host/v1', 'http://host/?secret=1']) {
    assert.throws(() => createJarvisServer({ env: {}, config: { provider: 'llmasm', llmAsmUrl } }), /URL|origin|HTTP|llm\.asm|LLM_ASM/i);
  }
});

test('inference status, JSON chat and streaming chat require authentication before contacting the backend', async t => {
  const app = await fixture(t);
  for (const route of ['/api/inference/status', '/api/assistant', '/api/assistant/stream']) {
    for (const authorization of [undefined, 'Bearer wrong-token']) {
      const response = await fetch(`${app.base}${route}`, {
        method: route.includes('status') ? 'GET' : 'POST',
        headers: { ...(authorization ? { Authorization: authorization } : {}), 'Content-Type': 'application/json' },
        ...(!route.includes('status') ? { body: JSON.stringify({ message: 'Hello', generate: true }) } : {})
      });
      assert.equal(response.status, 401);
      await response.text();
    }
  }
  assert.equal(app.records.length, 0);
});

test('status reports discovered hardware and capabilities without exposing either credential', async t => {
  const app = await fixture(t, { config: { llmAsmApiKey: BACKEND_TOKEN } });
  const status = await app.status();
  assert.equal(status.available, true);
  assert.equal(status.backend, 'llm.asm');
  assert.equal(status.deployment, 'baremetal');
  assert.equal(status.model, MODEL);
  assert.equal(status.capabilities.streaming, true);
  assert.equal(status.capabilities.tools, false);
  assert.equal(status.capabilities.temperature, false);
  assert.equal(status.capabilities.maxOutputTokens, 2048);
  assert.equal(status.capabilities.maxPromptBytes, 15360);
  assert.equal(status.capabilities.maxRequestBytes, 20480);
  assert.equal(status.telemetry.reportedGpu, health.gpu);
  assert.equal(status.telemetry.tempC, health.temp_c);
  assert.equal(status.telemetry.vramUsedMiB, health.vram_used_mib);
  assert.equal(status.telemetry.vramTotalMiB, health.vram_total_mib);
  assert.equal(status.telemetry.contextCapacity, health.ctx_max);
  assert.equal(status.telemetry.lastDecodeTokensPerSecond, health.last_tps);
  assert.ok(Number.isFinite(Date.parse(status.telemetry.sampledAt)));
  const publicConfig = await fetch(`${app.base}/api/config`).then(response => response.json());
  for (const secret of [APP_TOKEN, BACKEND_TOKEN]) {
    assert.equal(JSON.stringify({ status, publicConfig }).includes(secret), false);
  }
  assert.ok(app.records.every(record => record.headers.authorization === `Bearer ${BACKEND_TOKEN}`));
});

test('JSON generation retains full allowed history, sends configured limits, and does not forward a JARVIS token', async t => {
  const history = Array.from({ length: 34 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user', content: index === 0 ? 'A'.repeat(4101) : `Earlier turn ${index}`
  }));
  const reply = 'R'.repeat(4500);
  const app = await fixture(t, { chat: (_req, res) => sendJson(res, completion(reply, {
    prompt_tokens: 321, completion_tokens: 83, total_tokens: 404
  })) });
  const response = await app.post({ message: 'Continue', messages: history, maxTokens: 92, temperature: 1.3 });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.reply, reply, 'successful replies must not silently truncate at 4000 characters');
  const [request] = app.chatRequests();
  assert.equal(request.body.model, MODEL);
  assert.equal(request.body.max_tokens, 92);
  assert.equal(request.body.stream, false);
  assert.equal('temperature' in request.body, false, 'bare-metal sampling is fixed');
  assert.equal('stream_options' in request.body, false);
  assert.equal(request.body.messages[0].role, 'system');
  assert.deepEqual(request.body.messages.slice(1, -1), history);
  assert.deepEqual(request.body.messages.at(-1), { role: 'user', content: 'Continue' });
  assert.equal(Number(request.headers['content-length']), Buffer.byteLength(request.raw));
  assert.ok(app.records.every(record => record.headers.authorization === undefined));
  assert.equal(request.raw.includes(APP_TOKEN), false);
});

test('configured model mismatch fails without sending a completion request', async t => {
  const app = await fixture(t, { models: ['different-loaded-model'] });
  const status = await app.status();
  assert.equal(status.available, false);
  assert.match(String(status.reason), /model/i);
  const response = await app.post({});
  assert.equal(response.status, 503);
  assert.match((await response.json()).message, /model/i);
  assert.equal(app.chatRequests().length, 0);
});

test('unsupported message roles and invalid generation limits fail before completion requests', async t => {
  const app = await fixture(t);
  const invalid = [
    ...['tool', 'developer', 'system'].map(role => ({ messages: [{ role, content: 'Injected history' }] })),
    { maxTokens: 0 }, { maxTokens: 2049 }, { maxTokens: 1.5 },
    { temperature: -0.1 }, { temperature: 2.1 }
  ];
  for (const body of invalid) {
    const response = await app.post(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    const error = await response.json();
    assert.ok(error.message);
  }
  assert.equal(app.chatRequests().length, 0);
});

test('bare-metal byte, escaped request and message-count limits reject rather than silently dropping history', async t => {
  const app = await fixture(t);
  const overLimits = [
    { messages: [{ role: 'user', content: '界'.repeat(3000) }, { role: 'assistant', content: '界'.repeat(2100) }] },
    { messages: [{ role: 'user', content: '\u0001'.repeat(3500) }] },
    { messages: Array.from({ length: 63 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: 'x' })) }
  ];
  for (const body of overLimits) {
    const response = await app.post(body);
    assert.equal(response.status, 413);
    assert.match((await response.json()).message, /limit|size|large|byte|message|history|shorten/i);
  }
  assert.equal(app.chatRequests().length, 0);
});

test('streaming route applies the local-file selection validator before inference', async t => {
  const app = await fixture(t);
  const response = await app.post({ fileRefs: ['not-a-valid-file-ref'] }, '/api/assistant/stream');
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'invalid_attachments');
  assert.equal(app.chatRequests().length, 0);
});

test('fragmented UTF-8 and CRLF upstream events yield exact live text and no invented token metrics', async t => {
  const firstSent = deferred();
  const firstSeen = deferred();
  const release = deferred();
  t.after(() => release.resolve());
  const expected = 'Hello 🌍 — café\nSecond line';
  const app = await fixture(t, {
    chat: async (_req, res) => {
      startSse(res);
      const bytes = Buffer.from(': keep-alive\r\n\r\n' + frame(chunk(expected), '\r\n'));
      for (let cursor = 0; cursor < bytes.length; cursor += 3) {
        res.write(bytes.subarray(cursor, cursor + 3));
        await nextTurn();
      }
      firstSent.resolve();
      await release.promise;
      res.end(frame(chunk(null, 'length'), '\r\n') + frame('[DONE]', '\r\n'));
    }
  });
  const response = await app.post({ maxTokens: 7, temperature: 1 }, '/api/assistant/stream');
  assert.equal(response.status, 200);
  const reading = readEvents(response, event => { if (event.event === 'delta') firstSeen.resolve(); });
  await bounded(firstSent.promise, 'mock content sent');
  await bounded(firstSeen.promise, 'delta delivered before upstream finishes');
  release.resolve();
  const { events } = await bounded(reading, 'complete stream');
  assert.equal(events.filter(event => event.event === 'delta').map(event => event.data.text).join(''), expected);
  assert.equal(events.filter(event => event.event === 'error').length, 0);
  const completed = events.filter(event => event.event === 'complete');
  assert.equal(completed.length, 1);
  assert.equal(events.at(-1).event, 'complete');
  assert.equal(completed[0].data.backend, 'llm.asm');
  assert.equal(completed[0].data.model, MODEL);
  assert.equal(completed[0].data.finishReason, 'length');
  assert.ok(Number.isFinite(completed[0].data.elapsedMs));
  assert.ok(Number.isFinite(completed[0].data.firstTokenMs));
  assert.ok(completed[0].data.firstTokenMs <= completed[0].data.elapsedMs);
  assert.ok(Number.isFinite(Date.parse(completed[0].data.completedAt)));
  assert.equal(completed[0].data.tokenCount == null, true);
  assert.equal(completed[0].data.tokenRate == null, true);
  const request = app.chatRequests()[0].body;
  assert.equal(request.stream, true);
  assert.equal(request.max_tokens, 7);
  assert.equal('temperature' in request, false);
  assert.equal('stream_options' in request, false);
  const status = await app.status();
  assert.equal(status.lastRequest.finishReason, 'length');
  assert.equal(status.lastRequest.tokenCount == null, true);
});

test('Linux mode forwards supported sampling and includes measured streamed usage', async t => {
  const app = await fixture(t, {
    health: { status: 'ok' }, config: { llmAsmMode: 'linux', llmAsmApiKey: BACKEND_TOKEN },
    chat: (_req, res) => finishSse(res, {
      usage: { prompt_tokens: 10, completion_tokens: 9, total_tokens: 19 }, text: 'Nine measured tokens.'
    })
  });
  const response = await app.post({ maxTokens: 17, temperature: 0.25 }, '/api/assistant/stream');
  const { events } = await readEvents(response);
  const completed = events.find(event => event.event === 'complete').data;
  assert.equal(completed.tokenCount, 9);
  assert.ok(Number.isFinite(completed.tokenRate) && completed.tokenRate >= 0);
  const request = app.chatRequests()[0];
  assert.equal(request.body.temperature, 0.25);
  assert.equal(request.body.max_tokens, 17);
  assert.deepEqual(request.body.stream_options, { include_usage: true });
  assert.equal(request.headers.authorization, `Bearer ${BACKEND_TOKEN}`);
  const status = await app.status();
  assert.equal(status.deployment, 'linux');
  assert.equal(status.capabilities.temperature, true);
  assert.equal(status.capabilities.maxRequestBytes, 61440);
  assert.equal(status.lastRequest.tokenCount, 9);
  assert.equal(status.telemetry?.tempC == null, true, 'Linux status-only health must not invent GPU readings');
});

test('malformed or incomplete upstream streams emit failure without success or retry', async t => {
  const tails = [
    'data: {broken-json}\n\n',
    frame(chunk(null, 'stop')),
    frame('[DONE]'),
    frame({ error: { message: 'GPU backend failed' } })
  ];
  for (const tail of tails) {
    await t.test(`tail ${tails.indexOf(tail) + 1}`, async sub => {
      const app = await fixture(sub, {
        chat: (_req, res) => { startSse(res); res.end(frame(chunk('Partial text')) + tail); }
      });
      const response = await app.post({}, '/api/assistant/stream');
      const { events } = await readEvents(response);
      assert.equal(events.filter(event => event.event === 'complete').length, 0);
      const failures = events.filter(event => event.event === 'error');
      assert.equal(failures.length, 1);
      assert.equal(typeof failures[0].data.message, 'string');
      assert.equal(typeof failures[0].data.code, 'string');
      assert.equal(app.chatRequests().length, 1);
    });
  }
});

test('upstream rejection is reported without retrying or leaking the backend key', async t => {
  const app = await fixture(t, {
    config: { llmAsmApiKey: BACKEND_TOKEN },
    chat: (_req, res) => sendJson(res, { error: { message: 'Inference engine not loaded', type: 'server_error' } }, 503)
  });
  const response = await app.post({});
  assert.equal(response.status, 502);
  const error = await response.json();
  assert.equal(error.error, 'inference_upstream_error');
  assert.match(error.message, /engine|upstream|backend|inference server/i);
  assert.equal(JSON.stringify(error).includes(BACKEND_TOKEN), false);
  assert.equal(app.chatRequests().length, 1);
});

test('a busy bare-metal engine rejects overlapping generation and serves cached telemetry without polling', async t => {
  const generating = deferred();
  const release = deferred();
  t.after(() => release.resolve());
  const app = await fixture(t, {
    chat: async (_req, res) => {
      startSse(res);
      res.write(frame(chunk('Working')));
      generating.resolve();
      await release.promise;
      finishSse(res, { text: '' });
    }
  });
  await app.status();
  const pending = app.post({}, '/api/assistant/stream');
  await bounded(generating.promise, 'inference started');
  const response = await pending;
  const reading = readEvents(response);
  const pollsBefore = app.records.filter(record => record.path === '/health').length;
  const busy = await app.status();
  assert.equal(busy.busy, true);
  assert.equal(busy.telemetry.tempC, health.temp_c);
  assert.equal(app.records.filter(record => record.path === '/health').length, pollsBefore);
  const denied = await app.post({ message: 'Second request' });
  assert.equal(denied.status, 429);
  assert.equal((await denied.json()).error, 'inference_busy');
  assert.equal(app.chatRequests().length, 1);
  release.resolve();
  assert.equal((await bounded(reading, 'first generation complete')).events.at(-1).event, 'complete');
  assert.equal((await app.status()).busy, false);
});

test('a timed-out generation aborts upstream work and releases the engine for the next request', async t => {
  const closed = deferred();
  let calls = 0;
  const app = await fixture(t, {
    config: { inferenceTimeoutMs: 150 },
    chat: (_req, res) => {
      calls += 1;
      if (calls === 1) res.once('close', closed.resolve);
      else sendJson(res, completion('Recovered after timeout.'));
    }
  });
  const response = await app.post({});
  assert.equal(response.status, 504);
  assert.equal((await response.json()).error, 'inference_timeout');
  await bounded(closed.promise, 'upstream aborted after timeout');
  assert.equal(app.chatRequests().length, 1, 'timeouts are not retried');
  const recovery = await app.post({ message: 'Try a new request' });
  assert.equal(recovery.status, 200);
  assert.equal((await recovery.json()).reply, 'Recovered after timeout.');
});

test('a stalled stream reports its timeout after partial text instead of claiming completion', async t => {
  const closed = deferred();
  const app = await fixture(t, {
    config: { inferenceTimeoutMs: 150 },
    chat: (_req, res) => {
      startSse(res);
      res.write(frame(chunk('Partial response')));
      res.once('close', closed.resolve);
    }
  });
  const response = await app.post({}, '/api/assistant/stream');
  const { events } = await bounded(readEvents(response), 'stream timeout');
  assert.equal(events.filter(event => event.event === 'delta').map(event => event.data.text).join(''), 'Partial response');
  assert.equal(events.some(event => event.event === 'complete'), false);
  assert.equal(events.at(-1).event, 'error');
  assert.equal(events.at(-1).data.code, 'inference_timeout');
  await bounded(closed.promise, 'stalled upstream closed');
  assert.equal(app.chatRequests().length, 1);
});

test('oversized upstream JSON fails clearly instead of returning a truncated success', async t => {
  const app = await fixture(t, {
    chat: (_req, res) => sendJson(res, completion('X'.repeat(270000)))
  });
  const response = await app.post({});
  assert.equal(response.status, 502);
  const error = await response.json();
  assert.ok(error.error);
  assert.match(error.message, /large|size|limit/i);
  assert.equal('reply' in error, false);
  assert.equal(app.chatRequests().length, 1);
});

test('client cancellation closes the upstream stream and frees the engine', async t => {
  const generated = deferred();
  const closed = deferred();
  let calls = 0;
  const app = await fixture(t, {
    chat: (_req, res) => {
      calls += 1;
      if (calls > 1) return sendJson(res, completion('Recovered after cancellation.'));
      startSse(res);
      res.write(frame(chunk('Initial content')));
      res.once('close', closed.resolve);
      generated.resolve();
    }
  });
  const controller = new AbortController();
  const response = await app.post({}, '/api/assistant/stream', { signal: controller.signal });
  await bounded(generated.promise, 'upstream generation');
  const reader = response.body.getReader();
  await bounded(reader.read(), 'first JARVIS event');
  controller.abort();
  await reader.cancel().catch(() => {});
  await bounded(closed.promise, 'upstream close after client disconnect');
  const recovery = await app.post({ message: 'New request' });
  assert.equal(recovery.status, 200);
  assert.equal((await recovery.json()).reply, 'Recovered after cancellation.');
  assert.equal(app.chatRequests().length, 2);
});

test('llama.cpp retains JSON and streaming compatibility', async t => {
  const app = await fixture(t, {
    config: { provider: 'llamacpp' },
    chat: (_req, res, request) => request.body.stream
      ? finishSse(res, { text: 'llama.cpp stream' }) : sendJson(res, completion('llama.cpp JSON'))
  });
  const json = await app.post({});
  assert.equal(json.status, 200);
  assert.equal((await json.json()).reply, 'llama.cpp JSON');
  const response = await app.post({}, '/api/assistant/stream');
  const { events } = await readEvents(response);
  assert.equal(events.filter(event => event.event === 'delta').map(event => event.data.text).join(''), 'llama.cpp stream');
  assert.equal(events.find(event => event.event === 'complete').data.backend, 'llama.cpp');
});

test('Ollama retains JSON and fragmented NDJSON streaming with reported token counts', async t => {
  const app = await fixture(t, {
    config: { provider: 'ollama' },
    chat: async (_req, res, request) => {
      if (!request.body.stream) return sendJson(res, { message: { role: 'assistant', content: 'Ollama JSON' }, done: true });
      const wire = [
        { model: MODEL, message: { role: 'assistant', content: 'Ollama 🌍' }, done: false },
        { model: MODEL, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 3 }
      ].map(value => JSON.stringify(value) + '\n').join('');
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      const bytes = Buffer.from(wire);
      for (let cursor = 0; cursor < bytes.length; cursor += 5) {
        res.write(bytes.subarray(cursor, cursor + 5));
        await nextTurn();
      }
      res.end();
    }
  });
  const json = await app.post({});
  assert.equal(json.status, 200);
  assert.equal((await json.json()).reply, 'Ollama JSON');
  const response = await app.post({}, '/api/assistant/stream');
  const { events } = await readEvents(response);
  assert.equal(events.filter(event => event.event === 'delta').map(event => event.data.text).join(''), 'Ollama 🌍');
  const complete = events.find(event => event.event === 'complete').data;
  assert.equal(complete.backend, 'ollama');
  assert.equal(complete.tokenCount, 3);
  assert.equal(complete.finishReason, 'stop');
});
