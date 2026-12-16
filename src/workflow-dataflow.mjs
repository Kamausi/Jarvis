/** Jobs may pass bounded scalar fields between two authorized reads on the same connection. */
const fieldName = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const safeField = key => fieldName.test(key) && !['constructor','prototype','__proto__'].includes(key);
const scalarTypes = new Set(['string','number','integer','boolean','null']);
const scalarKeywords = new Set(['type','description','title','default','enum','const','minimum','maximum','minLength','maxLength']);
const scalar = value => value === null || typeof value === 'boolean' || Number.isFinite(value) ||
  (typeof value === 'string' && Array.from(value).length <= 512);
const typeOK = (type,value) => type === 'null' ? value === null : type === 'integer' ? Number.isSafeInteger(value) :
  type === 'number' ? Number.isFinite(value) : typeof value === type;

export function scalarFields(schema) {
  if (!schema || schema.type !== 'object' || Object.keys(schema).some(key => !['type','title','description','properties','required','additionalProperties'].includes(key)) ||
      (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean')) throw Error('Tool has an unsupported object contract.');
  const fields = schema.properties ?? {};
  if (!fields || Array.isArray(fields) || typeof fields !== 'object' || Object.keys(fields).length > 24) throw Error('Invalid tool fields.');
  const required = schema.required ?? [];
  if (!Array.isArray(required) || new Set(required).size !== required.length || required.some(key => !Object.hasOwn(fields,key))) throw Error('Invalid required tool fields.');
  for (const [name,property] of Object.entries(fields)) {
    if (!safeField(name) || !property || !scalarTypes.has(property.type) || Object.keys(property).some(key => !scalarKeywords.has(key))) throw Error('Tool requires an unsupported field type or constraint.');
    if (property.enum !== undefined && (!Array.isArray(property.enum) || !property.enum.length || property.enum.length > 32 || property.enum.some(value => !scalar(value) || !typeOK(property.type,value)))) throw Error('Invalid tool field choices.');
    if (Object.hasOwn(property,'const') && (!scalar(property.const) || !typeOK(property.type,property.const))) throw Error('Invalid field constant.');
    for (const key of ['minimum','maximum']) if (Object.hasOwn(property,key) && (!['integer','number'].includes(property.type) || !Number.isFinite(property[key]))) throw Error('Invalid numeric constraint.');
    for (const key of ['minLength','maxLength']) if (Object.hasOwn(property,key) && (property.type !== 'string' || !Number.isSafeInteger(property[key]) || property[key] < 0)) throw Error('Invalid text constraint.');
  }
  return fields;
}

function validateValue(value,property) {
  if (!scalar(value) || !typeOK(property.type,value) ||
      (property.enum && !property.enum.includes(value)) || (Object.hasOwn(property,'const') && property.const !== value) ||
      (property.minimum !== undefined && value < property.minimum) || (property.maximum !== undefined && value > property.maximum) ||
      (property.minLength !== undefined && Array.from(value).length < property.minLength) ||
      (property.maxLength !== undefined && Array.from(value).length > property.maxLength)) throw Error('Workflow value violates the advertised field contract.');
}

export function binding(value) {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value,'$result')) return null;
  const ref = value.$result;
  if (Object.keys(value).length !== 1 || !ref || typeof ref !== 'object' || Array.isArray(ref) ||
      Object.keys(ref).length !== 2 || !Object.hasOwn(ref,'step') || !Object.hasOwn(ref,'pointer') ||
      typeof ref.step !== 'string' || !/^[A-Za-z][\w-]{0,55}$/.test(ref.step) ||
      typeof ref.pointer !== 'string' || ref.pointer[0] !== '/' || !safeField(ref.pointer.slice(1))) throw Error('Invalid workflow result reference.');
  return {step:ref.step,field:ref.pointer.slice(1)};
}
export function checkArguments(args,schema,resolveType=null) {
  const fields = scalarFields(schema);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Workflow arguments must be an object.');
  for (const key of schema.required ?? []) if (!Object.hasOwn(args,key)) throw Error('Workflow is missing a required tool argument.');
  for (const [key,value] of Object.entries(args)) {
    if (!Object.hasOwn(fields,key)) throw Error('Workflow contains an unadvertised tool argument.');
    const ref = resolveType && binding(value);
    if (ref) {
      const sourceType = resolveType(ref);
      if (sourceType !== fields[key].type && !(sourceType === 'integer' && fields[key].type === 'number')) throw Error('Incompatible workflow result and argument types.');
    } else validateValue(value,fields[key]);
  }
}

export function orderSteps(steps) {
  const byId = new Map(steps.map(step => [step.id,step]));
  for (const step of steps) {
    const deps = step.depends_on ?? [];
    if (!Array.isArray(deps) || deps.length > 12 || new Set(deps).size !== deps.length || deps.some(id => !byId.has(id))) throw Error('Unknown or repeated workflow dependency.');
    for (const value of Object.values(step.args)) {
      const ref = binding(value);
      if (ref && (!deps.includes(ref.step) || byId.get(ref.step).serverId !== step.serverId)) throw Error('Result bindings need a direct dependency on the same server.');
    }
  }
  const pending = [...steps], done = new Set(), ordered = [];
  while (pending.length) {
    const i = pending.findIndex(step => (step.depends_on ?? []).every(id => done.has(id)));
    if (i < 0) throw Error('Workflow dependency cycle.');
    const [step] = pending.splice(i,1);
    done.add(step.id); ordered.push(step);
  }
  return ordered;
}

export function referencedFields(steps,producerId) {
  const fields = new Set();
  for (const step of steps) for (const value of Object.values(step.args)) {
    const ref = binding(value);
    if (ref?.step === producerId) fields.add(ref.field);
  }
  return fields;
}

export function extractFields(names,tool,result) {
  const schema = scalarFields(tool.outputSchema);
  const content = result?.structuredContent;
  return Object.fromEntries([...names].map(key => {
    if (!Object.hasOwn(schema,key) || !content || typeof content !== 'object' || !Object.hasOwn(content,key)) throw Error('Required structured result field is missing.');
    validateValue(content[key],schema[key]);
    return [key,content[key]];
  }));
}

export function resolveArgs(step,steps) {
  return Object.fromEntries(Object.entries(step.args).map(([key,value]) => {
    const ref = binding(value);
    if (!ref) return [key,value];
    const source = steps.find(s => s.id === ref.step);
    if (source?.serverId !== step.serverId || source?.status !== 'completed' || source.policy !== 'read' || !source.boundFields ||
        !Object.hasOwn(source.boundFields,ref.field) || (source.verify && source.observation?.matched !== true)) throw Error('Verified result field unavailable.');
    return [key,source.boundFields[ref.field]];
  }));
}
