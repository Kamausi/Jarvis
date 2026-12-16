import { createHash, randomUUID } from 'node:crypto';
import { privateInferenceOrigin } from './inference-router.mjs';
import { SYSTEM_PROMPT } from './inference.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const reject = (status,message) => { throw Object.assign(new Error(message),{status,code:'session_handoff'}); };
const TTL = 5 * 60 * 1000;
const keys = ['weights','tokenizer','runtime','template','context'];
const origins = {llamacpp:'llamaUrl',ollama:'ollamaUrl',millie:'millieUrl',llmasm:'llmAsmUrl'};

export function handoffProfiles(raw) {
  if (raw === undefined || raw === '') return {};
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw) > 16384) throw Error('Handoff profiles exceed 16 KiB.');
    try { raw=JSON.parse(raw); } catch { throw Error('Invalid JARVIS_HANDOFF_PROFILES JSON.'); }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length>8) throw Error('Expected up to eight handoff profiles.');
  for (const [id,value] of Object.entries(raw)) {
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(id) || !value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).length!==keys.length || keys.some(k=>typeof value[k]!=='string' || !/^[a-f0-9]{64}$/.test(value[k]))) {
      throw Error('Each handoff profile needs lowercase SHA-256 weights, tokenizer, runtime, template and context fingerprints.');
    }
  }
  return raw;
}

export const prefixHash = messages => hash([SYSTEM_PROMPT,...messages.map(({role,content})=>[role,content])]);

export class SessionHandoff {
  constructor(config,db) {
    this.db=db;
    this.config=config;
    this.routes = config.inferenceRoutes || [];
    // A fixed standalone llama.cpp endpoint can use the same exact model checks as a configured router target.
    if (config.provider==='llamacpp' && config.model && config.llamaUrl) {
      try {
        const {location,origin}=privateInferenceOrigin(config.llamaUrl);
        this.routes=[{id:'configured',model:config.model,provider:'llamacpp',location,tasks:['any'],maxInputBytes:1048576,maxOutputTokens:2048,
          config:{...config,llamaUrl:origin,routeInputBudget:1048576}}];
      } catch { /* Handoff offers only verified loopback and private-network origins. */ }
    }
    this.router=config.provider==='router'?config:{...config,provider:'router',inferenceRoutes:this.routes};
    db.exec(`CREATE TABLE IF NOT EXISTS session_handoff(uid TEXT, session TEXT, route TEXT, identity TEXT, ticket TEXT,
      PRIMARY KEY(uid,session), FOREIGN KEY(uid,session) REFERENCES hosted(uid,id) ON DELETE CASCADE)`);
  }
  describe(route) {
    const declared=this.config.handoffProfiles?.[route.id];
    const profile=declared?Object.fromEntries(keys.map(k=>[k,declared[k]])):null;
    return {id:route.id,provider:route.provider,model:route.model,location:route.location,profile,
      identity:hash([route.id,route.provider,route.model,route.config[origins[route.provider]],route.config.llmAsmMode||null,
        route.maxInputBytes,route.maxOutputTokens,route.tasks,profile])};
  }
  state(uid,session) {
    return this.db.prepare('SELECT route,identity,ticket FROM session_handoff WHERE uid=? AND session=?').get(uid,session) || {};
  }
  inspect(uid,session) {
    const state=this.state(uid,session);
    const ticket=state.ticket&&JSON.parse(state.ticket);
    return {targets:this.routes.map(r=>this.describe(r)),selected:state.route||null,
      pending:ticket&&ticket.expiresAt>Date.now()?ticket:null};
  }
  previous(uid,session) {
    const row=this.db.prepare("SELECT usage FROM host_turn WHERE uid=? AND session=? AND state='completed' ORDER BY seq DESC LIMIT 1").get(uid,session);
    return row?.usage ? JSON.parse(row.usage)?.handoff : null;
  }
  policy(source,target,messages,now) {
    const same = source?.routeVerified && source.identity===target.identity && source.expiresAt>now && target.profile &&
      source.completedPrefix===prefixHash(messages);
    return same && target.provider==='llamacpp' ? 'llama-prefix' : 'text-rebuild';
  }
  snapshot(uid,session,messages) {
    const revisions=this.db.prepare('SELECT seq,id,state FROM host_turn WHERE uid=? AND session=? ORDER BY seq').all(uid,session);
    return hash([session,prefixHash(messages),revisions,this.state(uid,session).identity||null]);
  }
  prepare(uid,session,body,messages) {
    const route=this.routes.find(r=>r.id===body.target);
    if (!route) reject(400,'Choose a configured handoff target.');
    if (body.allowLan!==undefined && typeof body.allowLan!=='boolean') reject(400,'Invalid LAN consent.');
    if (route.location==='lan' && body.allowLan!==true) reject(403,'Confirm sending this session history to the selected LAN endpoint.');
    const target=this.describe(route),source=this.previous(uid,session),now=Date.now();
    const ticket={id:randomUUID(),session,target:route.id,targetIdentity:target.identity,source:source?.route??null,
      sourceIdentity:source?.identity??null,historyHash:prefixHash(messages),revision:this.snapshot(uid,session,messages),
      expiresAt:now+TTL,policy:this.policy(source,target,messages,now),historyMessages:messages.length};
    this.db.prepare(`INSERT INTO session_handoff(uid,session,ticket) VALUES (?,?,?)
      ON CONFLICT(uid,session) DO UPDATE SET ticket=excluded.ticket`).run(uid,session,JSON.stringify(ticket));
    return ticket;
  }
  apply(uid,session,ticketId,messages) {
    const raw=this.state(uid,session).ticket,ticket=raw&&JSON.parse(raw);
    if (!ticket || ticket.id!==ticketId) reject(409,'This handoff ticket is no longer current.');
    if (ticket.expiresAt<=Date.now()) reject(410,'The handoff ticket expired. Review a new handoff.');
    const route=this.routes.find(r=>r.id===ticket.target);
    if (!route || this.describe(route).identity!==ticket.targetIdentity || this.snapshot(uid,session,messages)!==ticket.revision)
      reject(409,'The target or history changed. Review a new handoff.');
    this.db.prepare('UPDATE session_handoff SET route=?,identity=?,ticket=NULL WHERE uid=? AND session=?').run(ticket.target,ticket.targetIdentity,uid,session);
    return {selected:ticket.target};
  }
  generation(uid,session,messages) {
    const state=this.state(uid,session);
    if (!state.route) return {config:this.config};
    const route=this.routes.find(r=>r.id===state.route);
    if (!route || this.describe(route).identity!==state.identity) reject(409,'The selected model configuration changed. Review a new handoff.');
    const target=this.describe(route), policy=this.policy(this.previous(uid,session),target,messages,Date.now());
    return {config:this.router,target,policy,options:{sessionRoute:target.id,sessionCachePrompt:policy==='llama-prefix'}};
  }
  record(generation,usage,messages,prompt,reply) {
    const id=usage.route?.endpoint || (this.config.provider==='llamacpp'?'configured':null);
    const route=this.routes.find(r=>r.id===id);
    if (!route || usage.model!==route.model) return null;
    const target=this.describe(route);
    return {route:id,routeVerified:usage.route?.endpoint===id,identity:target.identity,model:target.model,profile:target.profile,mode:generation.policy||'provider-default',
      inputPrefix:prefixHash(messages),completedPrefix:prefixHash([...messages,{role:'user',content:prompt},{role:'assistant',content:reply.trim()}]),
      expiresAt:Date.now()+TTL};
  }
}
