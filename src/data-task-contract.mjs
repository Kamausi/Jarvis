import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual} from 'node:util';

export function taskError(status, code, message) {
  return Object.assign(new Error(message), {status, code});
}
const invalid = message => { throw taskError(400, 'invalid_data_task', message); };
const record = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const fieldName = k => typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,47}$/.test(k) && !['__proto__','prototype','constructor'].includes(k);
const scalar = v => v === null || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 256) || (Number.isSafeInteger(v) && Math.abs(v) <= 1_000_000_000);
export const validTaskId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id);

export function normalizeDataTask(request) {
  if (!record(request)) invalid('Provide a data task object.');
  const {operation, rows, field} = request;
  if (!['sum','filter','sort','group-count'].includes(operation)) invalid('Choose sum, filter, sort or group-count.');
  const allowed = ['id','operation','rows','field', ...(operation === 'filter' ? ['value'] : []), ...(operation === 'sort' ? ['direction'] : [])];
  if (Object.keys(request).some(k => !allowed.includes(k))) invalid('Unexpected task parameter.');
  if (Object.hasOwn(request,'id') && !validTaskId(request.id)) invalid('Invalid task ID.');
  if (!fieldName(field)) invalid('Provide a valid column name.');
  if (!Array.isArray(rows) || rows.length > 256) invalid('Supply an array of up to 256 rows.');
  for (const row of rows) {
    if (!record(row) || !Object.hasOwn(row,field) || Object.keys(row).length > 16) invalid('Each row requires the selected field and at most 16 columns.');
    if (Object.entries(row).some(([key,val]) => !fieldName(key) || !scalar(val))) invalid('Use named columns containing bounded strings, integers, booleans or null.');
    if (['sum','sort'].includes(operation) && !Number.isSafeInteger(row[field])) invalid('Sum and sort require integer field values.');
  }
  const data = {operation, field, rows: rows.map(row=>Object.fromEntries(Object.entries(row).sort(([a],[b])=>a < b ? -1 : a > b ? 1 : 0)))};
  if (operation === 'filter') {
    if (!Object.hasOwn(request,'value') || !scalar(request.value)) invalid('Supply a scalar filter value.');
    data.value = request.value;
  }
  if (operation === 'sort') {
    if (Object.hasOwn(request,'direction') && !['asc','desc'].includes(request.direction)) invalid('Sort direction must be asc or desc.');
    data.direction = request.direction ?? 'asc';
  }
  if (Buffer.byteLength(JSON.stringify(data)) > 65536) invalid('Task data exceeds 64 KiB.');
  return data;
}

// Prepare the expected result independently in SQLite. JSON-encoded keys retain
// scalar types, including the distinction between null, false, 0 and "0".
export function verifyDataTask(data, result) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE cells (i INTEGER PRIMARY KEY, token TEXT, n INTEGER)');
    const put = db.prepare('INSERT INTO cells VALUES(?,?,?)');
    data.rows.forEach((row,index)=>{ const cell=row[data.field]; put.run(index,JSON.stringify(cell),Number.isSafeInteger(cell)?cell:null); });
    let expected;
    switch (data.operation) {
      case 'sum': expected = {value:db.prepare('SELECT coalesce(sum(n),0) AS v FROM cells').get().v}; break;
      case 'group-count': expected={groups:db.prepare('SELECT token, count(*) AS count FROM cells GROUP BY token ORDER BY min(i)').all().map(x=>({key:JSON.parse(x.token), count:x.count}))}; break;
      case 'filter': expected={indices:db.prepare('SELECT i FROM cells WHERE token=? ORDER BY i').all(JSON.stringify(data.value)).map(x=>x.i)}; break;
      case 'sort': expected={indices:db.prepare(data.direction==='desc'?'SELECT i FROM cells ORDER BY n DESC,i':'SELECT i FROM cells ORDER BY n,i').all().map(x=>x.i)}; break;
      default: return false;
    }
    return isDeepStrictEqual(expected, result);
  } finally { db.close(); }
}
