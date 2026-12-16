// Authenticated caller is supplied by handleApi. Bytes can only come from that caller's vault references.
import path from 'node:path';
import { isIP } from 'node:net';
import { vaultCall, openVerified } from './file-vault-api.js';

const MODEL = 'mistralai/Mistral-Multimodal-Embed-1B';
const DIMENSIONS = 1024;
const INPUTS = new Map([
  ['.png', ['image', 'image/png']], ['.jpg', ['image', 'image/jpeg']], ['.jpeg', ['image', 'image/jpeg']],
  ['.webp', ['image', 'image/webp']], ['.mp4', ['video', 'video/mp4']], ['.txt', ['text', 'text/plain']],
  ['.md', ['text', 'text/plain']]
]);
const BYTE_LIMITS = { text: 16 * 1024, image: 8 * 1024 ** 2, video: 32 * 1024 ** 2 };
const active = new WeakSet();
const failure = (status, code, message) => Object.assign(new Error(message), { status, code });

function companion(config) {
  let url;
  try { url = new URL(config.evidenceUrl); } catch {}
  const host = url?.hostname.replace(/^\[|\]$/g, '') || '';
  const ipv4 = isIP(host) === 4;
  const loopback = host === 'localhost' || host === '::1' || (ipv4 && host.startsWith('127.'));
  const lan = ipv4 && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  const localV6 = isIP(host) === 6 && /^f[cd]/i.test(host);
  if (!url || !['http:', 'https:'].includes(url.protocol) || ![loopback, lan, localV6].some(Boolean)
      || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw failure(503, 'evidence_configuration', 'Configure a loopback or private LAN embedding-service origin.');
  }
  if (!loopback && !config.evidenceToken) throw failure(503, 'evidence_configuration', 'Set an embedding-service token for LAN transfer.');
  return url.origin;
}

async function remote(config, endpoint, contents) {
  const url = companion(config) + endpoint;
  const headers = { Accept: 'application/json' };
  if (config.evidenceToken) headers.Authorization = 'Bearer ' + config.evidenceToken;
  if (contents) {
    headers['Content-Type'] = contents.mime;
    headers['X-Jarvis-Embedding-Role'] = contents.role;
  }
  let response;
  try {
    response = await fetch(url, {
      method: contents ? 'POST' : 'GET', headers, body: contents?.bytes, redirect: 'error',
      signal: AbortSignal.timeout(contents ? 90000 : 2000)
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 422) throw failure(422, 'unsupported_input', 'The embedding service could not decode this file. Use supported text, an image or a short MP4.');
      if (response.status === 429) throw failure(429, 'evidence_busy', 'The embedding service is processing another input.');
      throw failure(502, 'evidence_unavailable', 'The embedding service rejected the request. Check its configuration.');
    }
    let size = 0;
    const chunks = [];
    for await (const part of response.body) {
      size += part.length;
      if (size > 256 * 1024) throw failure(502, 'invalid_embedding', 'The embedding service returned an oversized response.');
      chunks.push(part);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error.status) throw error;
    throw failure(error.name === 'TimeoutError' ? 504 : 502, 'evidence_unavailable', 'The configured embedding service did not return a valid response.');
  }
}

function modelSpace(config, data) {
  const model = config.evidenceModel ?? MODEL;
  const dimensions = config.evidenceDimensions ?? DIMENSIONS;
  if (data?.model !== model || typeof data.revision !== 'string' || !/^[0-9a-f]{40,64}$/.test(data.revision) || data.dimensions !== dimensions) {
    throw failure(502, 'embedding_model_mismatch', 'The embedding service must report the configured model and dimensions, and a valid revision.');
  }
  return JSON.stringify([data.model, data.revision, dimensions, 1]);
}
function checkVector(config, data) {
  const space = modelSpace(config, data);
  const vector = data.embedding;
  if (!Array.isArray(vector) || vector.length !== data.dimensions || !vector.every(Number.isFinite)
      || !Number.isFinite(Math.hypot(...vector)) || Math.hypot(...vector) === 0) {
    throw failure(502, 'invalid_embedding', 'The embedding service returned an invalid vector.');
  }
  return { space, vector, dimensions: data.dimensions };
}
export async function embedMemoryText(config, text, role='document') {
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > BYTE_LIMITS.text || !['document','query'].includes(role)) {
    throw failure(400, 'embedding_input', 'Select bounded nonempty project text and a valid embedding role.');
  }
  return checkVector(config, await remote(config, '/embed', {mime:'text/plain',bytes:Buffer.from(text),role}));
}

function checkRef(ref) {
  if (typeof ref !== 'string' || !/^[a-f0-9]{32}$/.test(ref)) throw failure(400, 'invalid_ref', 'Select an approved File Vault entry.');
}
function fileVersion(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}
async function selected(config, uid, ref) {
  checkRef(ref);
  const info = await vaultCall(config, uid, 'locate', { ref });
  const input = INPUTS.get(path.extname(info.name).toLowerCase());
  if (!input) throw failure(415, 'unsupported_input', 'Select a TXT, MD, PNG, JPEG, WebP or short MP4 file.');
  const [modality, mime] = input;
  const { handle } = await openVerified(info);
  try {
    const stat = await handle.stat({ bigint: true });
    const size = Number(stat.size);
    if (!size || size > BYTE_LIMITS[modality]) throw failure(413, 'evidence_size', 'This file is empty or exceeds the size limit for its type.');
    if (fileVersion(stat) !== info.version) throw failure(409, 'source_changed', 'The selected file changed. Select it again.');
    const bytes = Buffer.alloc(size);
    let total = 0;
    while (total < size) {
      const { bytesRead } = await handle.read(bytes, total, size - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== size || fileVersion(await handle.stat({ bigint: true })) !== info.version) throw failure(409, 'source_changed', 'The selected file changed during reading.');
    return { ref, version: info.version, grantVersion: info.grantVersion, modality, mime, bytes };
  } finally { await handle.close(); }
}
function validateBody(body, fields) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !fields.includes(key))) {
    throw failure(400, 'invalid_request', 'Use an approved file reference or a text query.');
  }
}
export async function evidenceApiRoute(req, res, url, config, user, sendJson, readJson) {
  const pathname = url.pathname;
  const uid = user.uid;
  if (req.method === 'GET' && pathname === '/api/evidence/status') {
    const model = config.evidenceModel ?? MODEL;
    const status = { provider: model === MODEL ? 'clipstral' : model === 'google/embeddinggemma-2' ? 'embeddinggemma2' : 'custom', model, dimensions: config.evidenceDimensions ?? DIMENSIONS, configured: Boolean(config.evidenceUrl), available: false };
    if (!status.configured) return sendJson(res, 200, { ...status, reason: 'not_configured' });
    try {
      const data = await remote(config, '/health');
      const space = modelSpace(config, data);
      const count = await vaultCall(config, uid, 'evidence-count', { space });
      return sendJson(res, 200, { ...status, available: true, revision: data.revision, ...count });
    } catch (error) { return sendJson(res, 200, { ...status, reason: error.code ?? 'evidence_unavailable' }); }
  }
  if (req.method === 'DELETE' && pathname.startsWith('/api/evidence/index/')) {
    const ref = pathname.slice('/api/evidence/index/'.length);
    checkRef(ref);
    return sendJson(res, 200, await vaultCall(config, uid, 'evidence-forget', { ref }));
  }
  const indexing = pathname === '/api/evidence/index';
  if (req.method !== 'POST' || !(indexing || pathname === '/api/evidence/search')) throw failure(404, 'not_found', 'Unknown evidence route.');
  if (!config.evidenceUrl) throw failure(503, 'not_configured', 'Connect a local embedding service to use evidence search.');
  const body = await readJson(req);
  validateBody(body, indexing ? ['ref'] : ['ref', 'text', 'limit']);
  if (indexing) checkRef(body.ref);
  if (!indexing && (('ref' in body) === ('text' in body))) throw failure(400, 'invalid_request', 'Choose one query: text or a selected file.');
  const limit = body.limit ?? 10;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 30) throw failure(400, 'invalid_limit', 'Choose between 1 and 30 results.');
  if (active.has(config)) throw failure(429, 'evidence_busy', 'The evidence index is already processing an input.');
  active.add(config);
  try {
    let input;
    if ('ref' in body) input = await selected(config, uid, body.ref);
    else {
      if (typeof body.text !== 'string' || !body.text.trim() || Buffer.byteLength(body.text) > 4096) throw failure(400, 'invalid_query', 'Enter up to 4 KiB of query text.');
      input = { mime: 'text/plain', bytes: Buffer.from(body.text) };
    }
    if (config.evidenceModel === 'google/embeddinggemma-2' && input.modality === 'video') throw failure(415, 'unsupported_input', 'This encoder is configured for text and images.');
    input.role = indexing ? 'document' : 'query';
    const result = checkVector(config, await remote(config, '/embed', input));
    const record = { ...result, limit, ref: input.ref, modality: input.modality, version: input.version, grantVersion: input.grantVersion };
    const action = indexing ? 'evidence-put' : 'evidence-search';
    const response = await vaultCall(config, uid, action, record);
    return sendJson(res, 200, response);
  } finally { active.delete(config); }
}
