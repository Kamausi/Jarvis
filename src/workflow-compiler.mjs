import { binding } from './workflow-dataflow.mjs';
import { canonical } from './workflow-contract.mjs';
import { validatePlan } from '../extensions/pass38/orchestrator.mjs';

const identifier = /^[a-zA-Z][\w-]{0,55}$/;
const unsafe = new Set(['__proto__', 'constructor', 'prototype']);
const scalar = value => value === null || ['string','boolean'].includes(typeof value) || Number.isFinite(value);
export function fault(message, status = 400) { return Object.assign(new Error(message), {status}); }

export function checkInput(input = {}) {
  if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).length > 16 || Buffer.byteLength(JSON.stringify(input)) > 4096) throw fault('Use an input object of up to 16 scalar parameters and 4 KiB.');
  for (const [key,value] of Object.entries(input)) {
    if (!identifier.test(key) || unsafe.has(key) || !scalar(value)) throw fault('Invalid input parameter name or value.');
  }
  return input;
}
function bind(value, inputs, depth = 0) {
  if (depth > 12) throw fault('Procedure arguments are too deeply nested.');
  if (scalar(value)) return value;
  if (Array.isArray(value)) return value.map(entry => bind(entry, inputs, depth + 1));
  if (!value || typeof value !== 'object') throw fault('Procedure arguments must be JSON values.');
  if (Object.hasOwn(value, '$input')) {
    if (Object.keys(value).length !== 1 || typeof value.$input !== 'string' || !Object.hasOwn(inputs, value.$input)) throw fault('Missing or ambiguous procedure input binding.');
    return inputs[value.$input];
  }
  const pairs = Object.entries(value).map(([key, entry]) => {
    if (unsafe.has(key)) throw fault('Unsafe procedure argument key.');
    return [key,bind(entry,inputs,depth+1)];
  });
  return Object.fromEntries(pairs);
}

// Only an explicit, typed procedure input can select a branch. Tool output never chooses its own next action.
function selectBranch(decision, inputs, graph) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision) ||
      Object.keys(decision).some(k => !['input','branches'].includes(k)) ||
      typeof decision.input !== 'string' || !Object.hasOwn(inputs,decision.input) ||
      !Array.isArray(decision.branches) || decision.branches.length<2 || decision.branches.length>6)
    throw fault('A decision requires a supplied scalar input and two to six explicit branches.');
  const seen=new Set(),covered=new Set();
  let selected;
  for (const [index,entry] of decision.branches.entries()) {
    if (!entry || Object.keys(entry).some(k=>!['equals','steps'].includes(k)) ||
        !scalar(entry.equals) || seen.has(entry.equals) || !Array.isArray(entry.steps) ||
        !entry.steps.length || entry.steps.length>12 || new Set(entry.steps).size!==entry.steps.length)
      throw fault('Use distinct scalar branch values and a nonempty list of unique step IDs.');
    seen.add(entry.equals);
    for (const id of entry.steps) {
      if (!graph.has(id) || graph.get(id).deps.some(dep=>!entry.steps.includes(dep)))
        throw fault('Each decision branch must include all dependencies of its selected steps.');
      covered.add(id);
    }
    if (entry.equals===inputs[decision.input]) selected={index,ids:new Set(entry.steps)};
  }
  if (covered.size!==graph.size) throw fault('Unreachable steps in decision graph.');
  if (!selected) throw fault('No reviewed branch matches this input.',409);
  return selected;
}

export function compileWorkflow(spec, inputs, connections) {
  checkInput(inputs);
  if (!spec || !Array.isArray(spec.steps) || spec.steps.length < 1 || spec.steps.length > 12) throw fault('A procedure needs between 1 and 12 steps.');
  if (Object.keys(spec).some(key => !['title','steps','decision','budget'].includes(key))) throw fault('Unsupported procedure option.');
  const remaining = new Map();
  for (const step of spec.steps) {
    if (!step || !identifier.test(step.id || '') || remaining.has(step.id)) throw fault('Repeated or invalid step identifier.');
    if (Object.keys(step).some(key => !['id','serverId','toolName','args','depends_on','verify','readContract'].includes(key))) throw fault('Unsupported step field.');
    const deps = step.depends_on ?? [];
    if (!Array.isArray(deps) || deps.length > 12 || deps.some(id => typeof id !== 'string') || new Set(deps).size !== deps.length) throw fault('Invalid dependency list.');
    remaining.set(step.id,{step,deps});
  }
  for (const {deps} of remaining.values()) if (deps.some(id => !remaining.has(id))) throw fault('A step depends on an unknown step.');
  const branch=Object.hasOwn(spec,'decision')?selectBranch(spec.decision,inputs,remaining):null;
  if(branch)for(const id of remaining.keys())if(!branch.ids.has(id))remaining.delete(id);
  const ordered = [];
  while (remaining.size) {
    const next = [...remaining.values()].find(({deps}) => deps.every(id => !remaining.has(id)));
    if (!next) throw fault('The procedure contains a dependency cycle.');
    remaining.delete(next.step.id);
    ordered.push({...next.step,args:bind(next.step.args ?? {},inputs)});
  }
  const plan=validatePlan({title:spec.title,steps:ordered,budget:spec.budget},connections);
  if(branch)plan.branch=branch.index;
  return plan;
}

export function callRecord(step) {
  return { id:step.id, serverId:step.serverId, toolName:step.toolName, args:step.args, ...(Object.values(step.args).some(value=>binding(value))?{depends_on:step.depends_on}:{}), ...(step.verify ? {verify:step.verify} : {}) };
}
// Infer only correlations that every frozen observation supports. Ambiguity requires editing the candidate.
function inferValue(values, inputs) {
  const first = values[0];
  const allSame = values.every(value => canonical(value) === canonical(first));
  const matches = Object.keys(inputs[0]).filter(key => inputs.every((input,i) => Object.hasOwn(input,key) && canonical(input[key]) === canonical(values[i])));
  if (matches.length === 1 && scalar(first)) return {$input:matches[0]};
  if (allSame && scalar(first)) return first;
  if (Array.isArray(first) && values.every(value => Array.isArray(value) && value.length === first.length)) return first.map((unused,i) => inferValue(values.map(value => value[i]),inputs));
  if (first && !Array.isArray(first) && typeof first === 'object' && values.every(value => value && !Array.isArray(value) && typeof value === 'object' && canonical(Object.keys(value).sort()) === canonical(Object.keys(first).sort()))) {
    return Object.fromEntries(Object.keys(first).map(key => [key,inferValue(values.map(value => value[key]),inputs)]));
  }
  throw fault('The traces do not identify a unique input binding. Edit the procedure specification.',409);
}
export function hasBindings(spec) {
  const contains=value=>value!==null && typeof value==='object' && (Object.hasOwn(value,'$input') || Object.values(value).some(contains));
  return Boolean(spec.decision)||spec.steps.some(step=>contains(step.args));
}
export function inferProcedure(title,cases) {
  const first = cases[0].calls;
  if (!cases.every(c => c.calls.length === first.length)) throw fault('Reference traces use different step counts. Edit the procedure specification.',409);
  const steps = first.map((step,index) => {
    const observations = cases.map(c => c.calls[index]);
    if (!observations.every(s => s.id===step.id && s.serverId===step.serverId && s.toolName===step.toolName && canonical(s.verify??null)===canonical(step.verify??null))) throw fault('Reference traces use different actions or assertions. Edit the procedure specification.',409);
    return {...step,args:inferValue(observations.map(s=>s.args),cases.map(c=>c.input)),depends_on:step.depends_on ?? (index ? [first[index-1].id] : [])};
  });
  return {title,steps};
}
export function replay(spec, cases, connections) {
  const results = cases.map(item => {
    try {
      const plan = compileWorkflow(spec,item.input,connections);
      const calls = plan.steps.map(callRecord);
      const pass = canonical(calls) === canonical(item.calls);
      return {jobId:item.jobId,pass,...(plan.branch!==undefined?{branch:plan.branch}:{}),...(!pass ? {reason:'The compiled call sequence, arguments or verification predicates differ from the reference.'} : {})};
    } catch(error) { return {jobId:item.jobId,pass:false,reason:error.message}; }
  });
  return {passed:results.filter(r=>r.pass).length,total:results.length,results};
}
