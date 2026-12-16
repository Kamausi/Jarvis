// An optional live target check for manually composed mutating jobs on the same configured server.
import {normalizeObservation,verifyObservation} from '../extensions/pass38/observation.mjs';
import {policyForTool} from '../extensions/pass38/gateway-core.mjs';
import {contractFingerprint,digest} from './workflow-contract.mjs';

const key = value => typeof value==='string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) &&
  !['constructor','prototype','__proto__'].includes(value);
export function normalizeIntent(input,args) {
  if(input===undefined) return null;
  if(!input || typeof input!=='object'||Array.isArray(input)||
      Object.keys(input).some(k=>!['lookup','lookupArgument','targetArgument','targetPointer','revisionArgument','revisionPointer'].includes(k)) ||
      typeof input.lookup!=='string' || !/^[A-Za-z][A-Za-z0-9_.:/-]{0,119}$/.test(input.lookup) ||
      !key(input.lookupArgument)||!key(input.targetArgument)||!Object.hasOwn(args,input.targetArgument)) throw Error('Invalid target intent.');
  function observed(pointer,value) {
    if(!(typeof value==='string'&&value.trim())&&!Number.isSafeInteger(value))throw Error('Pin a literal target or revision in the action arguments.');
    return normalizeObservation({pointer,equals:value});
  }
  const target=observed(input.targetPointer,args[input.targetArgument]);
  let revision=null;
  if(Object.hasOwn(input,'revisionArgument')||Object.hasOwn(input,'revisionPointer')){
    if(!key(input.revisionArgument)||!Object.hasOwn(args,input.revisionArgument))throw Error('Pin a revision argument for this action.');
    revision=observed(input.revisionPointer,args[input.revisionArgument]);
  }
  return {lookup:input.lookup,lookupArgument:input.lookupArgument,targetArgument:input.targetArgument,
    targetPointer:target.pointer,...(revision?{revisionArgument:input.revisionArgument,revisionPointer:revision.pointer}:{})};
}

export async function checkIntent(step,connection,tools,adapter) {
  const intent=step.intent,reader=tools.find(x=>x.name===intent.lookup);
  if(!reader||policyForTool(reader,connection.allowReadOnlyTools)!=='read')throw Error('Target lookup requires a currently allowlisted read.');
  const contract=contractFingerprint(connection,reader);
  if(step.intentReceipt && step.intentReceipt.contract!==contract)throw Error('Target lookup contract changed. Review a new workflow.');
  const target=step.args[intent.targetArgument];
  const observation=await adapter.execute(connection.id,reader.name,{[intent.lookupArgument]:target});
  const tests=[{pointer:intent.targetPointer,equals:target}];
  if(intent.revisionArgument)tests.push({pointer:intent.revisionPointer,equals:step.args[intent.revisionArgument]});
  if(tests.some(p=>!verifyObservation(p,observation,'read').matched))throw Error('Target identity or revision differs from the approved intent.');
  return {lookup:reader.name,contract,checkHash:digest(tests),at:new Date().toISOString()};
}
