import {createSkillTurn} from './chat-orchestrator.mjs';
import {googleConfig,googleRoute} from './chat-google.mjs';
import {supervisorRoute, observeSupervisor, resumeSupervisor, closeSupervisor} from './supervisor.mjs';
import {hostInferenceStatus} from './host-inference.mjs';
import {routePolicy} from './adaptive-routes.mjs';
import {modelRegistryRoute,allocationReports} from './model-registry-api.mjs';
import {thetaConfig,thetaRoute,closeTheta} from './theta-api.mjs';
import {dataTaskRoute, resumeDataTasks, closeDataTasks} from './data-tasks.mjs';
import {handlePass38Bridge} from "./pass38-bridge.mjs";
// PASS33_LOCAL_FILES_TRUST
import {fileVaultApiRoute, withLocalFileContext} from "./file-vault-api.js";
import {studioConfig} from './voice-studio.mjs';
import { voiceRoute, voiceConfig } from './realtime-voice.mjs';
import {guiRoute} from './gui-api.mjs';
import {voiceTaskRoute} from './voice-tasks.mjs';
import {researchRoute} from './research-index.mjs';
import {specialistRoute} from './specialists.mjs';
import {guiConfig} from './gui-model.mjs';
import { perceptionRoute } from './perception-api.mjs';
import { evidenceApiRoute } from './evidence-api.js';
import {intakeConfig} from './memory-firewall.mjs';
import { memoryApiRoute, memoryIntakeRoute, recallForChat } from './memory-recall.mjs';
import {trustApiRoute} from "./trust-api.js";
// PASS33_UNIFIED_APPS
import {handleApps} from "./apps-api.mjs";
// PASS32_INTELLIGENCE
import {handleIntelligence} from "./intelligence-api.mjs";
// JARVIS_DOWNLOADS_PASS30
import { handleDownloads } from "./download-api.mjs";
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {handoffProfiles} from './session-handoff.mjs';
import {reasoningBudgets, inferenceRoutes, enforceInferenceOrigins } from './inference-router.mjs';
import { generateAssistantReply, getInferenceStatus, streamAssistantReply } from './inference.js';
import {conversationRoute,closeConversationHost,conversationBudgets} from './conversation-host.mjs';
import {decisionApi} from './decision-api.mjs';
import { AgentHandoffStore, agentCapabilities } from './agent-protocol.js';
import { JsonWorkspaceStore } from './store.js';

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function expandHome(value) {
  if (!value) return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

function numberEnv(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const resolvedConfigs = new WeakSet();
export function readConfig(env = process.env, overrides = {}) {
  if (resolvedConfigs.has(overrides)) return overrides;
  const rootDir = path.resolve(overrides.rootDir || env.JARVIS_ROOT_DIR || process.cwd());
  const dataDir = path.resolve(expandHome(overrides.dataDir || env.JARVIS_DATA_DIR || path.join(os.homedir(), 'jarvis', 'data', 'server')));
  const provider = overrides.provider || env.JARVIS_PROVIDER || 'auto';
  const routes = provider === 'router' ? inferenceRoutes(overrides.inferenceRoutes ?? env.JARVIS_INFERENCE_ROUTES, env) : undefined;
  const config = {
    studio:studioConfig(env),
    google:overrides.google??googleConfig(env),
    chatTimeZone:overrides.chatTimeZone??env.JARVIS_CHAT_TIME_ZONE??env.JARVIS_GOOGLE_TIME_ZONE??'America/Toronto',
    routePolicy:routePolicy(overrides.adaptiveRoutes??env.JARVIS_ADAPTIVE_ROUTES,overrides.routeResources??env.JARVIS_ROUTE_RESOURCES,routes),
    registryOwnerUid: overrides.registryOwnerUid ?? env.JARVIS_REGISTRY_OWNER_UID ?? '',
    theta: thetaConfig(env),
    exaApiKey: overrides.exaApiKey ?? env.JARVIS_EXA_API_KEY ?? '',
    exaDailyLimit: overrides.exaDailyLimit ?? numberEnv(env.JARVIS_EXA_DAILY_LIMIT,10),
    dataTaskPython: overrides.dataTaskPython || env.JARVIS_DATA_TASK_PYTHON || 'python3',
    vaultScript: overrides.vaultScript || env.JARVIS_VAULT_SCRIPT || path.join(rootDir,'runtime','vault','jarvis_vault.py'),
    trustHome: overrides.trustHome || env.JARVIS_TRUST_HOME || path.join(dataDir,'trust'),
    trustScript: overrides.trustScript || env.JARVIS_TRUST_SCRIPT || path.join(rootDir,'runtime','trust','jarvis_trust.py'),
    trustCatalog: overrides.trustCatalog || env.JARVIS_TRUST_CATALOG || path.join(rootDir,'runtime','trust','repos.json'),
    host: overrides.host || env.JARVIS_HOST || '127.0.0.1',
    port: overrides.port ?? numberEnv(env.JARVIS_PORT, 3000),
    memoryIntake:intakeConfig(env,overrides,overrides.authMode||env.JARVIS_AUTH_MODE||'development'),
    mcpPort: overrides.mcpPort ?? numberEnv(env.JARVIS_MCP_PORT, 3200),
    rootDir,
    dataDir,
    authMode: overrides.authMode || env.JARVIS_AUTH_MODE || 'development',
    devToken: overrides.devToken ?? env.JARVIS_DEV_TOKEN ?? '',
    handoffProfiles:handoffProfiles(overrides.handoffProfiles??env.JARVIS_HANDOFF_PROFILES),
    provider, inferenceRoutes:routes, reasoningBudgets:reasoningBudgets(overrides.reasoningBudgets??env.JARVIS_REASONING_BUDGETS), voice:voiceConfig(env,overrides),conversationBudgets:conversationBudgets(env,overrides),
    model: overrides.model || env.JARVIS_MODEL || '',
    llamaUrl: (overrides.llamaUrl || env.JARVIS_LLAMA_URL || 'http://127.0.0.1:8080').replace(/\/$/, ''),
    ollamaUrl: (overrides.ollamaUrl || env.JARVIS_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, ''),
    llmAsmUrl: (overrides.llmAsmUrl || env.JARVIS_LLM_ASM_URL || '').replace(/\/+$/, ''),
    llmAsmMode: overrides.llmAsmMode || env.JARVIS_LLM_ASM_MODE || 'baremetal',
    llmAsmApiKey: overrides.llmAsmApiKey ?? env.JARVIS_LLM_ASM_API_KEY ?? '',
    millieUrl: overrides.millieUrl ?? env.JARVIS_MILLIE_URL ?? 'http://127.0.0.1:28297',
    millieApiKey: overrides.millieApiKey ?? env.JARVIS_MILLIE_API_KEY ?? '',
    gui: guiConfig(env,overrides),
    specialistEvaluationFile: overrides.specialistEvaluationFile ?? env.JARVIS_SPECIALIST_EVALUATION_FILE,
    evidenceUrl: overrides.evidenceUrl ?? env.JARVIS_EVIDENCE_URL ?? '',
    evidenceToken: overrides.evidenceToken ?? env.JARVIS_EVIDENCE_TOKEN ?? '',
    evidenceModel: overrides.evidenceModel ?? env.JARVIS_EVIDENCE_MODEL ?? 'mistralai/Mistral-Multimodal-Embed-1B',
    evidenceDimensions: overrides.evidenceDimensions ?? Number(env.JARVIS_EVIDENCE_DIMENSIONS || ((overrides.evidenceModel ?? env.JARVIS_EVIDENCE_MODEL) === 'google/embeddinggemma-2' ? 768 : 1024)),
    inferenceTimeoutMs: overrides.inferenceTimeoutMs ?? numberEnv(env.JARVIS_INFERENCE_TIMEOUT_MS, 120000),
    firebaseProjectId: overrides.firebaseProjectId || env.FIREBASE_PROJECT_ID || '',
    firebaseWeb: overrides.firebaseWeb || {
      apiKey: env.FIREBASE_WEB_API_KEY || '',
      authDomain: env.FIREBASE_AUTH_DOMAIN || '',
      projectId: env.FIREBASE_PROJECT_ID || '',
      appId: env.FIREBASE_APP_ID || ''
    }
  };
  resolvedConfigs.add(config);
  return config;
}

function validateConfig(config, { startup = false } = {}) {
  if (!['development', 'firebase'].includes(config.authMode)) {
    throw new Error(`Unsupported auth mode: ${config.authMode}`);
  }
  if (!['auto', 'llamacpp', 'ollama', 'llmasm', 'millie', 'router'].includes(config.provider)) {
    throw new Error(`Unsupported inference provider: ${config.provider}`);
  }
  if (config.provider === 'llmasm') {
    if (!['baremetal', 'linux'].includes(config.llmAsmMode)) throw new Error('JARVIS_LLM_ASM_MODE must be baremetal or linux');
    config.llmAsmUrl = configuredOrigin(config.llmAsmUrl, 'JARVIS_LLM_ASM_URL');
    validateServiceKey(config.llmAsmApiKey, 'JARVIS_LLM_ASM_API_KEY');
  }
  if (config.provider === 'millie') {
    config.millieUrl = configuredOrigin(config.millieUrl, 'JARVIS_MILLIE_URL');
    validateServiceKey(config.millieApiKey, 'JARVIS_MILLIE_API_KEY');
  }
  if (config.evidenceUrl) {
    config.evidenceUrl = configuredOrigin(config.evidenceUrl, 'JARVIS_EVIDENCE_URL');
    validateServiceKey(config.evidenceToken, 'JARVIS_EVIDENCE_TOKEN');
    if (typeof config.evidenceModel !== 'string' || !config.evidenceModel.trim() || config.evidenceModel.length > 256) throw new Error('Invalid JARVIS_EVIDENCE_MODEL');
    if (!Number.isSafeInteger(config.evidenceDimensions) || config.evidenceDimensions < 1 || config.evidenceDimensions > 4096) throw new Error('JARVIS_EVIDENCE_DIMENSIONS must be between 1 and 4096');
  }
  if(!Number.isInteger(config.exaDailyLimit)||config.exaDailyLimit<1||config.exaDailyLimit>100)throw Error('JARVIS_EXA_DAILY_LIMIT must be between 1 and 100.');
  enforceInferenceOrigins(config);
  if (!Number.isSafeInteger(config.inferenceTimeoutMs) || config.inferenceTimeoutMs < 1 || config.inferenceTimeoutMs > 2147483647) throw new Error('JARVIS_INFERENCE_TIMEOUT_MS must be a positive timeout in milliseconds');
  if (startup && config.authMode === 'development' && !config.devToken) {
    throw new Error('JARVIS_DEV_TOKEN is required when JARVIS_AUTH_MODE=development');
  }
  if (startup && config.authMode === 'firebase' && (!config.firebaseWeb?.apiKey || !config.firebaseWeb?.projectId)) {
    throw new Error('Firebase web configuration is required when JARVIS_AUTH_MODE=firebase');
  }
}

function configuredOrigin(value, setting) {
  let endpoint;
  try { endpoint = new URL(value); } catch {}
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw new Error(`${setting} must be an HTTP(S) origin without a path or credentials`);
  }
  return endpoint.origin;
}

function validateServiceKey(value, setting) {
  if (typeof value !== 'string' || /[\r\n]/.test(value) || value.length > 2048) throw new Error(`Invalid ${setting}`);
}

function securityHeaders() {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY'
  };
}

function sendJson(res, status, payload) {
  const body = `${JSON.stringify(payload)}\n`;
  res.writeHead(status, {
    ...securityHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

async function readJson(req, maxBytes = 1024 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'request_too_large', 'Request body exceeds its size limit');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON');
  }
}

async function writeSse(res, event, data, signal) {
  if (signal.aborted || res.destroyed) throw new HttpError(499, 'inference_cancelled', 'Generation cancelled.');
  if (!res.headersSent) {
    res.writeHead(200, { ...securityHeaders(), 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
  }
  // The existing browser client expects LF-delimited JARVIS events.
  if (res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) return;
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      res.off('drain', ready); res.off('close', closed); res.off('error', closed);
      signal.removeEventListener('abort', closed);
    };
    const ready = () => { cleanup(); resolve(); };
    const closed = () => { cleanup(); reject(new HttpError(499, 'inference_cancelled', 'Generation cancelled.')); };
    res.once('drain', ready); res.once('close', closed); res.once('error', closed);
    signal.addEventListener('abort', closed, { once: true });
    if (signal.aborted || res.destroyed) closed();
  });
}

function finishSse(res, event, data) {
  // End frames are bounded, even if the client stops reading after the inference deadline.
  const timer = setTimeout(() => res.destroy(), 5000);
  timer.unref?.();
  const cleanup = () => { clearTimeout(timer); res.off('finish', cleanup); res.off('close', cleanup); };
  res.once('finish', cleanup);
  res.once('close', cleanup);
  res.end(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function assistantRoute(req, res, config, user, store, streaming) {
  const uid=user.uid;
  const controller = new AbortController();
  const disconnected = () => { if (!res.writableEnded) controller.abort(); };
  req.once('aborted', disconnected);
  res.once('close', disconnected);
  try {
    const request = await readJson(req);
    // A hands-free request can only generate an answer on this host. Discard
    // every capability-bearing field before file, memory or skill resolution.
    if(request?.handsFree===true){
      const body={message:request.message,messages:request.messages,generate:true,
        inferenceScope:'host',maxTokens:220,promptMode:'compact'};
      const result=await generateAssistantReply(config,body,{signal:controller.signal});
      if(!res.destroyed){
        if(streaming){
          await writeSse(res,'delta',{text:result.reply},controller.signal);
          finishSse(res,'complete',result.usage);
        }else sendJson(res,200,result);
      }
      return;
    }
    const body = await withLocalFileContext(config, uid, request);
    const allocations=()=>allocationReports(config,user);
    const skills=createSkillTurn({request,config,user,store,modelStatus:getInferenceStatus,
      status:streaming ? (text,signal)=>writeSse(res,'status',{text},signal||controller.signal) : undefined});
    // Resolve only for a validated model generation. File attachments never select additional memories.
    const recall = request?.memoryProject !== undefined
      ? () => recallForChat(config.dataDir, uid, request.memoryProject, request.message,request.memoryBookmark,config)
      : undefined;
    if (!streaming) {
      const result = await generateAssistantReply(config, body, { signal: controller.signal, recall, skills, allocations });
      if (!res.destroyed) sendJson(res, 200, result);
      return;
    }
    try {
      const result = await streamAssistantReply(config, body, {
        signal: controller.signal, recall, skills, allocations,
        onDelta: (text, signal = controller.signal) => writeSse(res, 'delta', { text }, signal)
      });
      if (result.auth) await writeSse(res,'auth',result.auth,controller.signal);
      if (!res.destroyed && !controller.signal.aborted) finishSse(res, 'complete', result.usage);
    } catch (error) {
      if (res.destroyed || controller.signal.aborted) return;
      if (!res.headersSent) throw error;
      finishSse(res, 'error', { code: error.code || 'inference_error', message: error.code ? error.message : 'Inference stream failed.' });
    }
  } finally {
    req.off('aborted', disconnected);
    res.off('close', disconnected);
  }
}

function bearerToken(req) {
  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  return match?.[1]?.trim() || '';
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

let firebaseAuthPromise = null;
async function firebaseAuth(config) {
  if (!firebaseAuthPromise) {
    firebaseAuthPromise = (async () => {
      const [{ applicationDefault, getApps, initializeApp }, { getAuth }] = await Promise.all([
        import('firebase-admin/app'),
        import('firebase-admin/auth')
      ]);
      const app = getApps()[0] || initializeApp({
        credential: applicationDefault(),
        ...(config.firebaseProjectId ? { projectId: config.firebaseProjectId } : {})
      });
      return getAuth(app);
    })();
  }
  return firebaseAuthPromise;
}

async function authenticate(req, config) {
  const token = bearerToken(req);
  if (!token) throw new HttpError(401, 'not_authenticated', 'Bearer token required');
  if (config.authMode === 'development') {
    if (!config.devToken) throw new HttpError(503, 'development_auth_unconfigured', 'JARVIS_DEV_TOKEN is not configured');
    if (!safeEqual(token, config.devToken)) throw new HttpError(401, 'invalid_token', 'Invalid development token');
    return { uid: 'local-dev', mode: 'development' };
  }
  if (config.authMode === 'firebase') {
    try {
      const decoded = await (await firebaseAuth(config)).verifyIdToken(token, true);
      return { uid: decoded.uid, mode: 'firebase', claims: decoded };
    } catch (error) {
      if(['auth/too-many-requests','auth/quota-exceeded','app/quota-exceeded'].includes(error?.code)||error?.httpResponse?.status===429)
        throw new HttpError(429,'auth_throttled','Sign-in is temporarily limited. Wait before trying again.');
      throw new HttpError(401, 'invalid_token', 'Invalid Firebase ID token');
    }
  }
  throw new HttpError(500, 'auth_mode_invalid', `Unsupported auth mode: ${config.authMode}`);
}

function publicConfig(config) {
  if (config.authMode === 'firebase') {
    return { authMode: 'firebase', firebase: config.firebaseWeb, agentProtocol: 'jarvis.agent.v1' };
  }
  return { authMode: 'development', agentProtocol: 'jarvis.agent.v1' };
}

function mimeType(file) {
  return {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
    '.webmanifest': 'application/manifest+json'
  }[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

async function regularFile(candidate) {
  try {
    return (await fs.stat(candidate)).isFile() ? candidate : null;
  } catch {
    return null;
  }
}

async function resolveStaticFile(config, pathname) {
  if (pathname === '/' || pathname === '/index.html') return regularFile(path.join(config.rootDir, 'index.html'));
  if(['/sw.js','/manifest.webmanifest','/speech/flite-011.bin','/speech/COPYING.txt','/speech/vosk-008.js','/speech/VOSK-APACHE-2.0.txt',
      '/speech/en015-0.bin','/speech/en015-1.bin','/speech/en015-2.bin','/speech/VOSK-NOTICE.txt'].includes(pathname)){
    return regularFile(path.join(config.rootDir,'dist',pathname));
  }
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const relative = decoded.replace(/^\/+/, '');
  if (!relative || relative.split('/').includes('..')) return null;
  for (const root of [path.join(config.rootDir, 'public'), path.join(config.rootDir, 'Public')]) {
    const candidate = path.resolve(root, relative);
    if (candidate === root || candidate.startsWith(`${root}${path.sep}`)) {
      const found = await regularFile(candidate);
      if (found) return found;
    }
  }
  return null;
}

async function serveFrontend(req, res, config, pathname) {
  const found = await resolveStaticFile(config, pathname);
  const file = found || await regularFile(path.join(config.rootDir, 'index.html'));
  if (!file) throw new HttpError(404, 'not_found', 'Frontend index.html was not found');
  const body = await fs.readFile(file);
  res.writeHead(200, { ...securityHeaders(), 'Content-Type': mimeType(file), 'Content-Length': body.length });
  if (req.method === 'HEAD') res.end(); else res.end(body);
}

function positiveInt(value, fallback, min, max) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new HttpError(400, 'invalid_request', 'Invalid numeric query parameter');
  }
  return parsed;
}

async function handleApi(req, res, url, config, store, agentStore) {
  const { pathname } = url;
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, service: 'jarvis-api', protocol: 'jarvis.agent.v1' });
  }
  if (req.method === 'GET' && pathname === '/api/config') {
    return sendJson(res, 200, publicConfig(config));
  }

  if (pathname==='/api/memory/intake')return memoryIntakeRoute(req,res,config,sendJson,readJson);
  if (pathname==='/api/chat/google/callback')return googleRoute(req,res,url,config,null,sendJson);
  const user = await authenticate(req, config);
  if(pathname==='/api/supervisor')return supervisorRoute(req,res,url,config,store,user.uid,sendJson,readJson);
  if(pathname==='/api/host/inference'&&req.method==='GET'){
    if(user.mode!=='development'&&(user.mode!=='firebase'||!config.registryOwnerUid||user.uid!==config.registryOwnerUid))
      return sendJson(res,403,{message:'Host diagnostics are restricted to the operator.'});
    const status=await hostInferenceStatus(config);
    return sendJson(res,200,{...status,routing:config.routePolicy.mode,approved:allocationReports(config,user)?.size??0,resourceLimits:config.routePolicy.limits.size});
  }
  observeSupervisor(req,res,url,config,store,user.uid);
  if (pathname==='/api/chat/google/status'||pathname==='/api/chat/google')return googleRoute(req,res,url,config,user.uid,sendJson);
  if (pathname==='/api/model-registry'||pathname.startsWith('/api/model-registry/'))return modelRegistryRoute(req,res,url,config,user,sendJson,readJson);
  if (pathname==='/api/theta'||pathname.startsWith('/api/theta/')) return thetaRoute(req,res,url,config,user,sendJson,readJson);
  if (pathname==='/api/data-tasks' || pathname.startsWith('/api/data-tasks/')) return dataTaskRoute(req,res,url,config,user.uid,sendJson,readJson);
  if (pathname.startsWith('/api/research/'))return researchRoute(req,res,url,config,user.uid,sendJson,readJson);
  if (pathname==='/api/specialists'||pathname.startsWith('/api/specialists/'))return specialistRoute(req,res,url,config,store,user.uid,sendJson,readJson);
  if (pathname==='/api/voice/tasks')return voiceTaskRoute(req,res,config,user.uid,sendJson,readJson);
  if (pathname.startsWith('/api/voice/')) return voiceRoute(req,res,url,config,sendJson);
  if (pathname==='/api/sessions' || pathname.startsWith('/api/sessions/')) return conversationRoute(req,res,url,config,user.uid,sendJson,readJson,streamAssistantReply);
  if (pathname.startsWith('/api/decide/')) return decisionApi(req,res,url,config,user.uid,sendJson,readJson,store,getInferenceStatus);
  if (pathname.startsWith('/api/gui/')) return guiRoute(req,res,url,config,user.uid,sendJson,readJson);
  if (pathname.startsWith('/api/perception/')) return perceptionRoute(req,res,url,config,sendJson);
  if (pathname.startsWith('/api/memory/')) return memoryApiRoute(req, res, url, config, user, sendJson, readJson);
  if (pathname.startsWith('/api/evidence/')) return evidenceApiRoute(req, res, url, config, user, sendJson, readJson);
  if (await handleApps(req,res,url,user,config,store)) return;
  if (url.pathname.startsWith('/api/files/')) { await fileVaultApiRoute(req,res,url,config,user,sendJson,readJson); return; }
  if (url.pathname.startsWith('/api/trust/')) { await trustApiRoute(req,res,url,config,user,sendJson,readJson); return; }
  if (await handleIntelligence(req,res,url,user,config)) return;
  if (await handleDownloads(req, res, url, user, config)) return;

  if (req.method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, await store.getWorkspace(user.uid));
  }
  if (req.method === 'PUT' && pathname === '/api/state') {
    const body = await readJson(req);
    return sendJson(res, 200, await store.putWorkspace(user.uid, body.expectedRevision, body.workspace));
  }
  if (req.method === 'GET' && pathname === '/api/history') {
    const limit = positiveInt(url.searchParams.get('limit'), 50, 1, 100);
    const beforeRaw = url.searchParams.get('before');
    const before = beforeRaw === null ? null : positiveInt(beforeRaw, null, 1, Number.MAX_SAFE_INTEGER);
    return sendJson(res, 200, await store.listHistory(user.uid, { before, limit }));
  }
  if (req.method === 'POST' && pathname === '/api/history/import') {
    const body = await readJson(req);
    return sendJson(res, 200, await store.importHistory(user.uid, body.batchId, body.messages));
  }
  if (req.method === 'POST' && pathname === '/api/history') {
    return sendJson(res, 200, await store.appendHistory(user.uid, await readJson(req)));
  }
  if (req.method === 'GET' && pathname === '/api/inference/status') {
    return sendJson(res, 200, await getInferenceStatus(config));
  }
  if (req.method === 'POST' && pathname === '/api/assistant') {
    return assistantRoute(req, res, config, user, store, false);
  }
  if (req.method === 'POST' && pathname === '/api/assistant/stream') {
    return assistantRoute(req, res, config, user, store, true);
  }
  if (req.method === 'GET' && pathname === '/api/agent/capabilities') {
    return sendJson(res, 200, agentCapabilities(config));
  }
  if (req.method === 'GET' && pathname === '/api/agent/handoffs') {
    const limit = positiveInt(url.searchParams.get('limit'), 50, 1, 100);
    return sendJson(res, 200, { handoffs: await agentStore.list(user.uid, limit) });
  }
  if (req.method === 'POST' && pathname === '/api/agent/handoffs') {
    const result = await agentStore.submit(await readJson(req), user.uid);
    return sendJson(res, result.existing ? 200 : 202, result);
  }

  throw new HttpError(404, 'not_found', 'API route not found');
}

export function createJarvisServer(options = {}) {
  // Each server owns its workers even when a launcher reuses already-normalized settings.
  const config = {...readConfig(options.env || process.env, options.config || {})};
  validateConfig(config);
  const store = options.store || new JsonWorkspaceStore(config.dataDir);
  const agentStore = options.agentStore || new AgentHandoffStore(config.dataDir);

  const server=http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (await handlePass38Bridge(req,res,url,config)) return;
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, config, store, agentStore);
        return;
      }
      if (!['GET', 'HEAD'].includes(req.method || 'GET')) {
        throw new HttpError(405, 'method_not_allowed', 'Method not allowed');
      }
      await serveFrontend(req, res, config, url.pathname);
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 500;
      const code = error?.code || (status >= 500 ? 'internal_error' : 'request_failed');
      const message = status >= 500 && code === 'internal_error'
        ? 'Internal server error'
        : String(error?.message || 'Request failed');
      if (status >= 500) console.error(error);
      if (!res.headersSent) sendJson(res, status, { error: code, message }); else res.end();
    }
  });
  server.once('listening',()=>resumeSupervisor(config,store));
  server.once('close',()=>closeSupervisor(config));
  server.once('listening',()=>resumeDataTasks(config));
  server.once('close',()=>closeTheta(config));
  server.once('close',()=>closeDataTasks(config));
  server.once('close',()=>closeConversationHost(config));
  return server;
}

async function main() {
  const config = readConfig();
  validateConfig(config, { startup: true });
  const server = createJarvisServer({ config });
  server.listen(config.port, config.host, () => {
    console.log(`JARVIS API listening on http://${config.host}:${config.port}`);
    console.log(`auth=${config.authMode} provider=${config.provider} data=${config.dataDir}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

const entry = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (entry && import.meta.url === entry) {
  main().catch((error) => {
    console.error(error?.stack || error);
    process.exitCode = 1;
  });
}
