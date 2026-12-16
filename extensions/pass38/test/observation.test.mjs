import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeObservation, verifyObservation} from '../observation.mjs';
test('read-back verifies the exact typed value, including escaped keys and false', () => {
  const raw = {structuredContent: {'a/b': [{ 'active~now': false }]}};
  const pointer = '/a~1b/0/active~0now';
  assert.deepEqual(verifyObservation({pointer,equals:false}, raw, 'read'), {matched:true,pointer});
  assert.equal(verifyObservation({pointer,equals:'false'}, raw, 'read').matched, false);
  assert.equal(verifyObservation({pointer:'/a~1b/2',equals:null}, raw, 'read').matched, false);
  assert.equal(verifyObservation({pointer,equals:false},{...raw,isError:true}, 'read').matched, false);
});
test('verification requires a read and rejects ambiguous paths, executable expressions and inherited values', () => {
  assert.throws(() => verifyObservation({pointer:'/ok',equals:true},{},'approval'));
  for (const raw of [{pointer:'/__proto__/ok',equals:1},{pointer:'/a~2',equals:'a'},{pointer:'/ok',equals:{}},{pointer:'/ok',equals:true,script:'run'}]) {
    assert.throws(() => normalizeObservation(raw));
  }
  assert.equal(verifyObservation({pointer:'/ok',equals:true},{structuredContent:Object.create({ok:true})},'read').matched,false);
  assert.equal(verifyObservation(null, {}, 'approval'), null);
});
