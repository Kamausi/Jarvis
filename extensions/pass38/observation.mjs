/**
 * A postcondition checks one scalar in structuredContent from a separately
 * authorized read. An MCP success flag alone does not establish that state.
 */
const blockedNames = new Set(['__proto__', 'constructor', 'prototype']);
function segments(pointer) {
  if (typeof pointer !== 'string' || !pointer.startsWith('/') || pointer.length > 256 || /~(?![01])/.test(pointer)) {
    throw new Error('Verification requires a bounded JSON Pointer starting with /.');
  }
  const parts = pointer.slice(1).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (parts.length > 12 || parts.some(part => blockedNames.has(part))) throw new Error('Invalid verification pointer.');
  return parts;
}
export function normalizeObservation(raw) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== 2 ||
      !Object.hasOwn(raw, 'pointer') || !Object.hasOwn(raw, 'equals')) {
    throw new Error('Verification requires exactly pointer and equals.');
  }
  segments(raw.pointer);
  const value = raw.equals;
  const scalar = value === null || typeof value === 'boolean' || Number.isFinite(value) ||
    (typeof value === 'string' && value.length <= 512);
  if (!scalar) throw new Error('Verification expects a finite JSON scalar.');
  return Object.freeze({ pointer: raw.pointer, equals: value });
}
export function verifyObservation(predicate, rawMcpResult, policy) {
  if (!predicate) return null;
  if (policy !== 'read') throw new Error('A verification step requires an authorized read-only tool.');
  const check = normalizeObservation(predicate);
  let current = rawMcpResult?.structuredContent;
  let found = rawMcpResult?.isError !== true;
  for (const key of segments(check.pointer)) {
    if (!found || current === null || typeof current !== 'object' || !Object.hasOwn(current, key) ||
        (Array.isArray(current) && !/^(0|[1-9]\d*)$/.test(key))) {
      found = false;
      break;
    }
    current = current[key];
  }
  return { matched: found && current === check.equals, pointer: check.pointer };
}
