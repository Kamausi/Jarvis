import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { createJarvisServer, readConfig } from '../src/server.js';
import { benchmarkMillie } from '../scripts/benchmark-millie.mjs';

const MODEL = 'millie-2-q3';
const login = { Authorization: 'Bearer local-browser-token', 'Content-Type': 'application/json' };
const props = { model_alias: MODEL, default_generation_settings: { n_ctx: 32768 }, runtime: { backend: 'vulkan', attention: 'native', yarn_factor: 1, expert_backing: 'disk', kv_backing: 'host', privatePath: '/not-for-clients' } };
async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}
function send(res, body) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); }
async function setup(t, options = {}) {
  const calls = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    calls.push({ route: req.url, key: req.headers.authorization, body });
    if (req.url === '/health') return send(res, { status: 'ok' });
    if (req.url === '/props') return send(res, options.props || props);
    if (req.url === '/v1/models') return send(res, { object: 'list', data: [{ id: MODEL, object: 'model' }] });
    if (req.url !== '/v1/chat/completions' || body?.stream !== true || Object.hasOwn(body, 'temperature')) { res.writeHead(400); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (delta, finish_reason, usage) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) })}\n\n`);
    event({ role: 'assistant' }, null);
    event({ content: 'Hello 🌱' }, null);
    if (options.truncate) { res.end(); return; }
    event({}, 'stop', { prompt_tokens: 81, completion_tokens: 4, total_tokens: 85, prompt_tokens_details: { cached_tokens: options.cachedTokens ?? 48 } });
    res.end('data: [DONE]\n\n');
  });
  const base = await listen(upstream);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'millie-jarvis-test-'));
  const server = createJarvisServer({ env: {}, config: { provider: 'millie', dataDir: dir, authMode: 'development', devToken: 'local-browser-token',
    millieUrl: base, millieApiKey: 'separate-proxy-token', model: options.model || '', inferenceTimeoutMs: 2000 } });
  const origin = await listen(server);
  t.after(async () => {
    for (const srv of [upstream, server]) { srv.closeAllConnections(); await new Promise(resolve => srv.close(resolve)); }
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { calls, origin, dir, status: () => fetch(`${origin}/api/inference/status`, { headers: login }).then(r => r.json()),
    chat: (route = 'assistant') => fetch(`${origin}/api/${route}`, { method: 'POST', headers: login, body: JSON.stringify({ message: 'Hello', generate: true, maxTokens: 12, temperature: 0.4 }) }) };
}

test('Millie is explicit, defaults to the released origin, and rejects a path containing credentials', () => {
  const config = readConfig({ JARVIS_PROVIDER: 'millie' });
  assert.equal(config.millieUrl, 'http://127.0.0.1:28297');
  assert.throws(() => createJarvisServer({ env: {}, config: { provider: 'millie', millieUrl: 'https://name:password@example.test/v1' } }));
});

test('Millie discovers capacity/model using its own metadata and keeps server secrets out of public status', async t => {
  const app = await setup(t);
  const denied = await fetch(app.origin + '/api/inference/status');
  assert.equal(denied.status, 401);
  assert.equal(app.calls.length, 0);
  const status = await app.status();
  assert.equal(status.available, true);
  assert.equal(status.model, MODEL);
  assert.equal(status.telemetry.contextCapacity, 32768);
  assert.equal(status.capabilities.temperature, false);
  assert.equal(status.capabilities.tools, false);
  assert.deepEqual(status.runtime, { backend: 'vulkan', attention: 'native', experts: 'disk', kv: 'host', yarnFactor: 1 });
  assert.doesNotMatch(JSON.stringify(status), /proxy-token|not-for-clients|browser-token/);
  assert.deepEqual(app.calls.map(c => c.route).sort(), ['/health', '/props', '/v1/models']);
  assert.ok(app.calls.every(c => c.key === 'Bearer separate-proxy-token'));
});

test('both JARVIS chat modes use Millie SSE and preserve model-reported counts', async t => {
  const app = await setup(t);
  const result = await (await app.chat()).json();
  assert.equal(result.reply, 'Hello 🌱');
  assert.equal(result.usage.tokenCount, 4);
  assert.equal(result.usage.promptTokens, 81);
  assert.equal(result.usage.cachedPromptTokens, 48);
  assert.ok(result.usage.firstTokenMs >= 0);
  const streamed = await (await app.chat('assistant/stream')).text();
  assert.match(streamed, /event: delta\ndata: {"text":"Hello 🌱"}/);
  assert.match(streamed, /event: complete/);
  const completions = app.calls.filter(c => c.route === '/v1/chat/completions');
  assert.equal(completions.length, 2);
  for (const { body, key } of completions) {
    assert.equal(key, 'Bearer separate-proxy-token');
    assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'stream']);
    assert.equal(body.max_tokens, 12); assert.equal(body.model, MODEL); assert.equal(body.stream, true);
    assert.deepEqual(body.messages.map(m => m.role), ['system', 'user']);
  }
});

test('mismatched model and inconsistent metadata do not start generation', async t => {
  const mismatched = await setup(t, { model: 'millie-2-ternary' });
  assert.equal((await mismatched.status()).reason, 'model_unavailable');
  assert.equal((await mismatched.chat()).status, 503);
  assert.equal(mismatched.calls.some(c => c.route.includes('completions')), false);
  const broken = await setup(t, { props: { ...props, model_alias: 'other-active-alias' } });
  assert.equal((await broken.status()).reason, 'inference_invalid_response');
});

test('truncated Millie streams cannot turn partial output into a successful JSON reply', async t => {
  const app = await setup(t, { truncate: true });
  const result = await app.chat();
  assert.equal(result.status, 502);
  assert.equal((await result.json()).error, 'inference_incomplete_stream');
  assert.equal(app.calls.filter(c => c.route.includes('completions')).length, 1);
});

test('benchmark measures the entire JARVIS path and keeps unknown device/cache state distinct', async t => {
  const app = await setup(t, { cachedTokens: 0 });
  const file = path.join(app.dir, 'storage-sample');
  await fs.writeFile(file, Buffer.alloc(4096));
  const sensor = path.join(app.dir, 'temp');
  const battery = path.join(app.dir, 'energy-now');
  await Promise.all([fs.writeFile(sensor, '45300'), fs.writeFile(battery, '2170000')]);
  const report = await benchmarkMillie(['--runs', '2', '--storage-file', file, '--max-tokens', '12',
    '--temperature-mc-file', sensor, '--battery-uwh-file', battery], { JARVIS_BENCH_URL: app.origin, JARVIS_BENCH_TOKEN: 'local-browser-token' });
  assert.equal(report.samples.length, 2);
  assert.equal(report.samples[0].outputTokens, 4);
  assert.equal(report.samples[0].cachedPromptTokens, 0);
  assert.equal(report.samples[0].cache, 'no_prefix_reuse_reported');
  assert.equal(report.readiness.launchToObservedReadyMs, null);
  assert.equal(report.nativeMetrics.thermalState, null);
  assert.equal(report.localRead.bytes, 4096);
  assert.equal(report.samples[0].device.before.temperatureC, 45.3);
  assert.equal(report.samples[0].device.after.remainingBatteryWh, 2.17);
  assert.equal(report.samples[0].device.netBatteryDecreaseWh, 0);
  assert.equal(report.sensorSources.batteryMicroWattHours, battery);
  assert.doesNotMatch(JSON.stringify(report), /proxy-token|browser-token|Hello 🌱/);
});
