import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>readFile(path.join(root,p),'utf8');
test('JARVIS and NEURAL DATA CORE title sits above the stationary bust, not over its mouth',async()=>{
 const html=await read('index.html');
 const bustCSS=html.match(/<style id="jarvis-pass39-bust-only">([\s\S]*?)<\/style>/)?.[1];
 assert.ok(bustCSS, 'original Pass 39 visual-only styles must exist');
 assert.match(bustCSS, /\.hud-core-center\{top:8%;/);
 assert.doesNotMatch(bustCSS, /\.hud-core-center\{top:74%;/);
 assert.match(html, /<div class="hud-core-center"><b>J A R V I S<\/b><small>NEURAL DATA CORE<\/small><\/div>/);
});
test('face and orb share one fitted frame, while CPU and GPU keep the same face projection',async()=>{
 const js=await read('public/neural-bust-core.js'), html=await read('index.html');
 assert.match(js,/function frameLayout\(canvas\)/);
 assert.match(js,/function projectFace/);
 // Both paths consume the same preposed positions and interpolate the SAME constants.
 assert.match(js,/scale=L.radius\*FACE_SCALE\*CAMERA\/\(CAMERA-z\)/);
 assert.ok(js.includes('float scale=uRadius*${FACE_SCALE}*${CAMERA.toFixed(1)}/(${CAMERA.toFixed(1)}-p.z);'));
 assert.match(js,/attribute\('aPosition',data\.p,3\)/);
 assert.match(js,/projectPrepared\(x,y,z,t,s\.wave,L\)/);
 assert.match(js,/face\.render\(t,0,0,s,L\);orb\.render\(t,s,L\)/);
 assert.match(js,/faceRotation:\[0,0\]/);
 assert.ok(html.includes('<script id="jarvisBustRenderer">\n'+js+'\n</script>'));
});
