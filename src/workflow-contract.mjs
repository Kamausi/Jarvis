import { createHash } from 'node:crypto';
import { policyForTool } from '../extensions/pass38/gateway-core.mjs';

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
export const digest = value => createHash('sha256').update(canonical(value)).digest('hex');

export function contractFingerprint(connection, tool) {
  return digest({serverId:connection.id,origin:connection.url,credentialSource:connection.tokenEnv??null,tool:tool.name,policy:policyForTool(tool,connection.allowReadOnlyTools),inputSchema:tool.inputSchema||{},outputSchema:tool.outputSchema||{}});
}

