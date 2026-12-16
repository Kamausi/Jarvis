import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>readFile(path.join(root,p),'utf8');
const hash=s=>createHash('sha256').update(s).digest('hex');

test('renderer does not paste a reference image or embed an image data URI',async()=>{
 const html=await read('index.html'); const js=await read('public/neural-bust-core.js');
 assert.doesNotMatch(html,/jarvis-reference-layer|REFERENCE_IMAGE|neural-reference\.png|data:image\//);
 assert.doesNotMatch(js,/jarvis-reference-layer|REFERENCE_IMAGE|neural-reference\.png|data:image\//);
 assert.match(js,/function makeOrb/);assert.doesNotMatch(js,/<svg/);
});
test('live orb has dense luminous atmosphere and two independently drawn orbital layers',async()=>{
 const js=await read('public/neural-bust-core.js');
 assert.match(js,/jarvisOrbBack/);assert.match(js,/jarvisOrbFront/);
 assert.match(js,/function shellPoint/);
 assert.match(js,/nodes=geom.points,filaments=geom.lines/);
 assert.match(js,/orbLayers\.push\(back,front\)/);
});
test('original dashboard and agreed static 39k bust remain intact',async()=>{
 const html=await read('index.html'), original=await read('docs/pass33-original-index.html');
 const start='function dashboardPage()',end='// The core uses raw WebGL';
 const fragment=s=>s.slice(s.indexOf(start),s.indexOf(end));
 assert.equal(hash(fragment(html)),hash(fragment(original)));
 const js=await read('public/neural-bust-core.js');
 assert.match(js,/canvas\.dataset\.bustLocked='true'/);
 assert.match(js,/faceRotation:\[0,0\]/);
 const data=JSON.parse(html.match(/<script id="jarvisBustPointData" type="application\/json">([^<]+)<\/script>/)[1]);
 assert.equal(data.count,39000);
 assert.ok(html.includes('<script id="jarvisBustRenderer">\n'+js+'\n</script>'));
});
test('no overlay disables the heading and signal updates still connect',async()=>{
 const html=await read('index.html');
 assert.doesNotMatch(html,/#hudCore:has\(\.jarvis-reference-layer\).*?opacity:0/);
 assert.match(html,/#hudCore \.hud-core-center\{top:8%;/);
 assert.match(html,/function hudSignalUpdate\(\)/);
});
