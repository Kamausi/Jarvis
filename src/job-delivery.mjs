// The journal shares the job's atomic snapshot. Reading or acknowledging a delivery never invokes a tool.
import { digest } from './workflow-contract.mjs';

const RETAIN = 1024;
const MAX_CLIENTS = 32;
const bad = message => Object.assign(new Error(message), {status:400});
const conflict = message => Object.assign(new Error(message), {status:409});

export function migrateJournal(job) {
  if (job.delivery) return;
  const events = [...(job.events ?? [])].reverse().map((item, index) => ({
    seq:index + 1, at:item.at, type:item.type, stepId:item.stepId ?? null
  }));
  job.delivery = {seq:events.length, origin:events.length ? 'retained-legacy-events' : 'creation', events, clients:{}};
}

export function recordEvent(job, item) {
  const track = job.delivery;
  const step = item.stepId && job.steps.find(step => step.id === item.stepId);
  const row = {seq:++track.seq,...item,state:job.status};
  if (step) {
    Object.assign(row, {server:step.serverId, tool:step.toolName, stepState:step.status, argsHash:digest(step.resolvedArgs??step.args)});
    if (step.policy) row.policy = step.policy;
    if (step.contract) row.contract = step.contract;
    if (item.type==='target_verified') row.targetCheckHash = step.intentReceipt?.checkHash;
    if (step.result) row.resultHash = digest(step.result);
    if (step.observation) row.verified = step.observation.matched === true;
  }
  track.events.push(row);
  if (track.events.length > RETAIN) track.events.shift();
}

function clientState(track, client) {
  if (typeof client !== 'string' || !/^[a-z0-9][a-z0-9-]{7,63}$/i.test(client) || Object.hasOwn(Object.prototype,client))
    throw bad('Use a client identifier of 8 to 64 letters, numbers or hyphens.');
  if (!Object.hasOwn(track.clients, client)) {
    if (Object.keys(track.clients).length >= MAX_CLIENTS) throw conflict('Client limit reached for this job.');
    track.clients[client] = {offered:0, acknowledged:0};
  }
  return track.clients[client];
}

export function readDelivery(job, client, after, limit) {
  const track = job.delivery;
  if (after !== null && (!Number.isSafeInteger(after) || after < 0 || after > track.seq)) throw bad('Invalid event cursor.');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw bad('Invalid replay page size.');
  const state = clientState(track, client);
  const from = after ?? state.acknowledged;
  if (from > state.offered) throw conflict('Read earlier events before advancing the cursor.');
  const first = track.events[0]?.seq ?? 1;
  const reconcile = from + 1 < first;
  const events = track.events.filter(row => row.seq > from).slice(0, limit);
  const next = events.at(-1)?.seq ?? from;
  state.offered = Math.max(state.offered, next);
  return {jobId:job.id,execution:job.status,origin:track.origin,latest:track.seq,next,acknowledged:state.acknowledged,
    hasMore:next < track.seq,events:structuredClone(events),reconcile,
    ...(reconcile ? {snapshot:{cursor:job.cursor,steps:job.steps.map(s=>({id:s.id,status:s.status}))}} : {})};
}

export function acknowledgeDelivery(job, client, through) {
  if (!Number.isSafeInteger(through) || through < 0) throw bad('Invalid acknowledgment cursor.');
  const state = clientState(job.delivery, client);
  if (through > state.offered) throw conflict('Only events offered to this client can be acknowledged.');
  state.acknowledged = Math.max(state.acknowledged, through);
  return {jobId:job.id, acknowledged:state.acknowledged, latest:job.delivery.seq, execution:job.status};
}

export function publicJob(job) {
  const {delivery, submissionKey, submissionDigest, ...publicFields} = job;
  return structuredClone(publicFields);
}

export function submission(input, plan) {
  if (!Object.hasOwn(input, 'requestId')) return null;
  if (typeof input.requestId !== 'string' || !/^[a-zA-Z0-9_-]{12,96}$/.test(input.requestId)) throw bad('Invalid request ID.');
  return {submissionKey:input.requestId, submissionDigest:digest(plan)};
}
