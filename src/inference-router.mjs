import { isIP } from 'node:net';

const TASKS = ['general', 'coding', 'reasoning', 'summarization', 'extraction'];
const URL_SETTING = { llamacpp: 'llamaUrl', ollama: 'ollamaUrl', millie: 'millieUrl', llmasm: 'llmAsmUrl' };
// These are operator-selectable caps for initial local trials, not estimates of model capacity.
export const evaluationProfiles = Object.freeze({
  'openfrognano-4b':Object.freeze({maxInputBytes:4096,maxOutputTokens:512,contextTokens:4096}),
  'qwen4-35b-a3b':Object.freeze({maxInputBytes:8192,maxOutputTokens:512,contextTokens:8192})
});
const VALID_KEYS = ['profile','id', 'provider', 'origin', 'model', 'tasks', 'maxInputBytes', 'maxOutputTokens', 'keyEnv', 'llmAsmMode'];
const invalid = message => { throw new Error('Invalid JARVIS_INFERENCE_ROUTES: ' + message); };

export function privateInferenceOrigin(value) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    invalid('each origin must be an HTTP(S) origin with no credentials, path, query or fragment');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ip = isIP(host);
  if (host === 'localhost') url.hostname = '127.0.0.1';
  if (host === 'localhost' || (ip === 4 && host.startsWith('127.')) || host === '::1') return { origin: url.origin, location: 'host' };
  const [first, second] = host.split('.').map(Number);
  const privateV4 = ip === 4 && (first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168));
  const uniqueLocalV6 = ip === 6 && /^f[cd]/i.test(host);
  if (!privateV4 && !uniqueLocalV6) invalid('use a loopback, RFC 1918 IPv4 or unique-local IPv6 address');
  return { origin: url.origin, location: 'lan' };
}

export function inferenceRoutes(raw, env) {
  let routes = raw;
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw) > 32768) invalid('configuration exceeds 32 KiB');
    try { routes = JSON.parse(raw); } catch { invalid('expected a JSON array'); }
  }
  if (!Array.isArray(routes) || !routes.length || routes.length > 8) invalid('supply one to eight endpoints');
  const ids = new Set(), targets = new Set();
  return routes.map(row => {
    if (!row || typeof row !== 'object' || Object.keys(row).some(key => !VALID_KEYS.includes(key))) invalid('unknown endpoint field');
    const { id, provider, model } = row;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id) || ids.has(id)) invalid('endpoint IDs must be unique lowercase labels');
    if (!Object.hasOwn(URL_SETTING, provider)) invalid('unsupported provider');
    if (typeof model !== 'string' || !model.trim() || model.trim() !== model || model.length > 256 || /[\x00-\x1f\x7f]/.test(model)) invalid('specify the exact advertised model ID');
    const { origin, location } = privateInferenceOrigin(row.origin);
    const target = JSON.stringify([origin,provider,model]);
    if (targets.has(target)) invalid('duplicate inference target');
    // The llm.asm appliance serializes generation for the entire origin, across all advertised model IDs.
    const asmKey = provider === 'llmasm' && 'asm:' + origin;
    if (asmKey && targets.has(asmKey)) invalid('only one llm.asm endpoint per appliance');
    ids.add(id); targets.add(target); if (asmKey) targets.add(asmKey);
    if(row.profile!==undefined && (typeof row.profile!=='string'||!Object.hasOwn(evaluationProfiles,row.profile)||provider!=='llamacpp'))invalid('choose a supported llama.cpp evaluation profile');
    const profile=evaluationProfiles[row.profile];
    const tasks = row.tasks ?? (profile?['coding']:['any']);
    if (!Array.isArray(tasks) || !tasks.length || tasks.some(task => task !== 'any' && !TASKS.includes(task)) ||
        tasks.length !== new Set(tasks).size || (tasks.includes('any') && tasks.length !== 1)) invalid('invalid task list');
    const maxInputBytes = row.maxInputBytes ?? profile?.maxInputBytes ?? 65536;
    const maxOutputTokens = row.maxOutputTokens ?? profile?.maxOutputTokens ?? 2048;
    if(profile&&(maxInputBytes>profile.maxInputBytes||maxOutputTokens>profile.maxOutputTokens))invalid('profile limits can only be reduced');
    if (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 256 || maxInputBytes > 1048576) invalid('maxInputBytes must be 256–1048576');
    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 2048) invalid('maxOutputTokens must be 1–2048');
    if (row.llmAsmMode !== undefined && (provider !== 'llmasm' || !['linux','baremetal'].includes(row.llmAsmMode))) invalid('invalid llmAsmMode');
    let key = '';
    if (row.keyEnv !== undefined) {
      if (typeof row.keyEnv !== 'string' || !/^JARVIS_ROUTE_KEY_[A-Z0-9_]{1,64}$/.test(row.keyEnv)) invalid('use a dedicated JARVIS_ROUTE_KEY_ environment variable');
      key = env[row.keyEnv];
      if (typeof key !== 'string' || !key.trim() || key.length > 2048 || /[^\x21-\x7e]/.test(key)) invalid('an endpoint credential is missing or invalid');
    }
    const config = { provider, model, [URL_SETTING[provider]]: origin, routeKey:key, routeInputBudget:maxInputBytes, llmAsmMode:row.llmAsmMode || 'baremetal' };
    return {id, provider, model, location, tasks:[...tasks], maxInputBytes, maxOutputTokens, config,...(profile?{profile:row.profile}:{})};
  });
}

function badRequest(text) { throw Object.assign(new Error(text),{status:400,code:'invalid_inference_route'}); }
export function requestTask(body) {
  if (body.inferenceTask !== undefined) {
    if (!TASKS.includes(body.inferenceTask)) badRequest('Unknown inferenceTask for text chat.');
    return { task:body.inferenceTask, source:'requested' };
  }
  const text = body.message.split('\n\nUSER-SELECTED LOCAL FILE EXCERPTS')[0].trim();
  const rules = [
    ['summarization', /\b(summarize|summarise|summarization|summary of|condense)\b/i],
    ['extraction', /\b(extract|transcribe|parse these|convert to (json|csv))\b/i],
    ['coding', /(```|\b(debug|refactor|stack trace|unit tests?|write (?:a |the )?(?:function|script|program)|fix (?:this|the) (?:code|bug))\b)/i],
    ['reasoning', /\b(prove|derive|tradeoffs?|trade-offs?|reason through|compare (?:these|the) (?:designs|approaches|options))\b/i]
  ];
  return { task:rules.find(([,pattern])=>pattern.test(text))?.[0] || 'general', source:'automatic' };
}

export function reasoningBudgets(value) {
  if(value==null||value==='')return null;
  let input=value;
  if(typeof value==='string'){try{input=JSON.parse(value);}catch{throw Error('Invalid JARVIS_REASONING_BUDGETS JSON.');}}
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.entries(input).some(([task,cap])=>
     !TASKS.includes(task)||!Number.isSafeInteger(cap)||cap<1||cap>2048))throw Error('Use task names and output limits of 1–2048 tokens.');
  return Object.freeze({...input});
}

export function planRoutes(routes, body, messages, maxTokens) {
  const { task, source } = requestTask(body);
  const scope = body.inferenceScope ?? 'configured';
  if (!['configured','host'].includes(scope)) badRequest('inferenceScope must be configured or host.');
  const bytes = messages.reduce((sum,entry)=>sum + Buffer.byteLength(entry.content),0);
  const candidates = routes.filter(route =>
    (scope !== 'host' || route.location === 'host') && (route.tasks.includes(task) || route.tasks.includes('any')) &&
    maxTokens <= route.maxOutputTokens && bytes <= route.maxInputBytes);
  // Stable sorting leaves administrator order as the final tie-breaker.
  candidates.sort((a,b)=> Number(a.tasks.includes('any')) - Number(b.tasks.includes('any')) ||
    Number(a.location === 'lan') - Number(b.location === 'lan'));
  return { task, source, scope, candidates };
}

// Validate standalone endpoints too, including the secondary engine queried by auto mode.
// Canonicalizing localhost here pins it to loopback before any readiness or authentication request.
export function enforceInferenceOrigins(config) {
  const providers=config.provider==='auto'?['llamacpp','ollama']:[config.provider];
  for(const provider of providers){
    const setting=URL_SETTING[provider];
    if(setting)config[setting]=privateInferenceOrigin(config[setting]).origin;
  }
  if(config.evidenceUrl)config.evidenceUrl=privateInferenceOrigin(config.evidenceUrl).origin;
}

export function eligibleProviders(config,scope) {
  if(scope !== undefined && scope !== 'host' && scope !== 'configured') badRequest('inferenceScope must be configured or host.');
  if(config.provider==='router')return [];
  const providers=config.provider==='auto'?['llamacpp','ollama']:[config.provider];
  const eligible=providers.filter(provider=>{
    const raw=config[URL_SETTING[provider]];
    if(!raw && config.provider==='auto')return false;
    const {location}=privateInferenceOrigin(raw);
    return scope!=='host'||location==='host';
  });
  if(!eligible.length)throw Object.assign(new Error('This request requires a loopback inference endpoint.'),{status:422,code:'inference_no_matching_route'});
  return eligible;
}
