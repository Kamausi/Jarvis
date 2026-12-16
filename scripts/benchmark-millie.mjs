import {privateInferenceOrigin} from '../src/inference-router.mjs';
import { open, readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

function boundedInteger(input, label, maximum) {
  const value = Number(input);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`${label} must be between 1 and ${maximum}.`);
  return value;
}

async function measureFileRead(filename) {
  const file = await open(filename, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size) throw new Error('Choose a nonempty regular file for the optional read measurement.');
    const limit = Math.min(stat.size, 64 * 1024 * 1024);
    const buffer = Buffer.alloc(1024 * 1024);
    let bytes = 0;
    const start = performance.now();
    while (bytes < limit) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, limit - bytes), bytes);
      if (bytesRead === 0) break;
      bytes += bytesRead;
    }
    const elapsedMs = performance.now() - start;
    return { bytes, elapsedMs, mibPerSecond: bytes / (1024 * 1024) / (elapsedMs / 1000), scope: 'sequential buffered read on the benchmark client, OS cache state unknown' };
  } finally { await file.close(); }
}

export async function readCounter(filename, units) {
  const file = await open(filename, 'r');
  try {
    const buffer = Buffer.alloc(128);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    const text = buffer.subarray(0, bytesRead).toString().trim();
    const number = Number(text);
    if (!/^-?\d+$/.test(text) || bytesRead === buffer.length || !Number.isSafeInteger(number) ||
        (units === 'uWh' && number < 0)) throw new Error(`Expected an integer ${units} counter at the chosen path.`);
    return number;
  } finally { await file.close(); }
}

async function deviceSample(options) {
  const sample = { sampledAt: new Date().toISOString() };
  if (options['temperature-mc-file']) sample.temperatureC = await readCounter(options['temperature-mc-file'], 'm°C') / 1000;
  if (options['battery-uwh-file']) sample.remainingBatteryWh = await readCounter(options['battery-uwh-file'], 'uWh') / 1e6;
  return sample;
}

export async function benchmarkMillie(args = process.argv.slice(2), env = process.env) {
  const { values } = parseArgs({ args, options: {
    runs: { type: 'string', default: '3' }, 'max-tokens': { type: 'string', default: '128' },
    'prompt-file': { type: 'string' }, 'storage-file': { type: 'string' },
    'wait-seconds': { type: 'string', default: '1' }, 'launched-at': { type: 'string' },
    'temperature-mc-file': { type: 'string' }, 'battery-uwh-file': { type: 'string' }
  } });
  const runs = boundedInteger(values.runs, 'runs', 100);
  const maxTokens = boundedInteger(values['max-tokens'], 'max-tokens', 2048);
  const waitSeconds = boundedInteger(values['wait-seconds'], 'wait-seconds', 3600);
  const launchedAt = values['launched-at'] ? Date.parse(values['launched-at']) : null;
  if (launchedAt !== null && (!Number.isFinite(launchedAt) || launchedAt > Date.now())) throw new Error('launched-at must be a past ISO timestamp for this server launch.');
  const origin = new URL(privateInferenceOrigin(env.JARVIS_BENCH_URL || 'http://127.0.0.1:3000').origin);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('JARVIS_BENCH_URL must be the JARVIS HTTP(S) origin.');
  const token = env.JARVIS_BENCH_TOKEN || env.JARVIS_DEV_TOKEN;
  if (!token) throw new Error('Set the JARVIS authentication token in JARVIS_BENCH_TOKEN or JARVIS_DEV_TOKEN.');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const prompt = values['prompt-file'] ? (await readFile(values['prompt-file'], 'utf8')).trim() : 'Explain how a storage-backed mixture-of-experts language model can generate text on a device with limited RAM.';
  if (!prompt || prompt.length > 4000) throw new Error('The JARVIS chat benchmark accepts a prompt of 1–4000 characters.');
  async function request(route, body) {
    const response = await fetch(origin.origin + route, { headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(body ? 3600000 : 7000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`JARVIS ${route} returned HTTP ${response.status}.`); }
    return response.json();
  }
  const started = performance.now();
  let status;
  let sawUnavailable = false;
  while (true) {
    status = await request('/api/inference/status');
    if (status.provider !== 'millie') throw new Error('Select JARVIS_PROVIDER=millie before measuring this engine.');
    if (status.available) break;
    sawUnavailable = true;
    if (performance.now() - started >= waitSeconds * 1000) throw new Error(`Millie did not become ready (${status.reason || 'offline'}).`);
    await pause(500);
  }
  const firstReadyAt = Date.now();
  const sensorSources = {
    temperatureMilliCelsius: values['temperature-mc-file'] || null,
    batteryMicroWattHours: values['battery-uwh-file'] || null
  };
  const useSensors = Object.values(sensorSources).some(Boolean);
  const samples = [];
  for (let i = 0; i < runs; i++) {
    const before = useSensors ? await deviceSample(values) : null;
    const start = performance.now();
    const result = await request('/api/assistant', { message: prompt, generate: true, maxTokens });
    const elapsedMs = performance.now() - start;
    const after = useSensors ? await deviceSample(values) : null;
    if (result?.usage?.backend !== 'Millie 2' || result.usage.model !== status.model || !result.reply) throw new Error('The benchmark received no verified reply from the expected model.');
    const { firstTokenMs, tokenCount, promptTokens, cachedPromptTokens, finishReason } = result.usage;
    const measured = number => Number.isSafeInteger(number) && number >= 0 ? number : null;
    samples.push({ run: i + 1, elapsedMs, firstContentAtBackendMs: measured(firstTokenMs), outputTokens: measured(tokenCount),
      promptTokens: measured(promptTokens), cachedPromptTokens: measured(cachedPromptTokens),
      cache: measured(cachedPromptTokens) === null ? 'unknown' : cachedPromptTokens > 0 ? 'prefix_reused' : 'no_prefix_reuse_reported',
      clientOutputTokensPerSecond: measured(tokenCount) === null ? null : tokenCount * 1000 / Math.max(1, elapsedMs), finishReason,
      ...(useSensors ? { device: { before, after, netBatteryDecreaseWh: values['battery-uwh-file'] ? before.remainingBatteryWh - after.remainingBatteryWh : null } } : {}) });
  }
  return {
    measuredAt: new Date().toISOString(), model: status.model, runtime: status.runtime, configuredContextTokens: status.telemetry?.contextCapacity,
    readiness: { firstObservedReadyAt: new Date(firstReadyAt).toISOString(), sawUnavailable,
      launchToObservedReadyMs: launchedAt === null ? null : firstReadyAt - launchedAt, launchTimeSource: launchedAt === null ? null : 'operator-provided clock time; upper bound' },
    requestedMaxTokens: maxTokens, samples,
    localRead: values['storage-file'] ? await measureFileRead(values['storage-file']) : null,
    sensorSources: useSensors ? { ...sensorSources, scope: 'operator-selected files on the benchmark client' } : null,
    nativeMetrics: { prefillMs: null, decodeOnlyTokensPerSecond: null, thermalState: null, reason: 'Not exposed by the chat protocol. Local sensors and whole-device energy readings are reported separately when supplied.' }
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await benchmarkMillie(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
