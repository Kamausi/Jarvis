import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const base=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const load=p=>readFile(path.join(base,p),'utf8');
const sha=s=>createHash('sha256').update(s).digest('hex');
const SOURCE_SHA='c3bcf6f0042dac24fd2f632bccc50d0e33ea96c2b39cda81f6d76da300629008';

test('Pass 33 reference remains recoverable and unmodified',async()=>{
 assert.equal(sha(await load('docs/pass33-original-index.html')),SOURCE_SHA);
});

test('approved bust replaces the dashboard neural renderer, without replacing dashboard layout',async()=>{
 const html=await load('index.html');
 const original=await load('docs/pass33-original-index.html');
 assert.match(html,/window\.createJarvisBustRenderer\(canvas/);
 assert.match(html,/id="jarvisBustPointData"/);
 assert.match(html,/id="jarvisBustRenderer"/);
 const fragment=s=>s.slice(s.indexOf('function dashboardPage()'),s.indexOf('// The core uses raw WebGL'));
 assert.equal(fragment(html),fragment(original),'The complete original dashboard markup must remain exactly intact');
 for(const str of ['id="jarvisCoreCanvas"','id="jarvisMatrixCanvas"','id="hudInference"','id="hudApi"','id="hudTasks"','data-action="dash-mic"','data-action="dash-voice"','data-go="trust"'])assert.ok(html.includes(str),str);
});

test('bust model has 39K approved earless/lip-mapped points',async()=>{
 const html=await load('index.html');
 const data=JSON.parse(html.match(/<script id="jarvisBustPointData" type="application\/json">([^<]+)<\/script>/)?.[1]??'null');
 const approved=JSON.parse(await load('public/neural-bust-points.json'));
 assert.deepEqual(data,approved);
 assert.equal(data.count,39000);
 assert.equal(Buffer.from(data.base64,'base64').length,data.count*6);
 const js=await load('public/neural-bust-core.js');
 assert.match(js,/lip\[i\]=Math\.exp\(-\(x\*x\+\(y-\.50\)\*\*2\+\(z-1\.02\)\*\*2\)\/\.09\)/);
 assert.match(js,/attribute\('aLip',data\.lip,1\)/);
 assert.match(js,/getContext\('webgl2'/);
 assert.match(js,/getContext\('2d'/);
});
