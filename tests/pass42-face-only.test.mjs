import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const read=f=>readFile(path.join(root,f),'utf8');
function decode(data){
 const packed=Buffer.from(data.base64,'base64');
 const min=data.bounds.min,max=data.bounds.max;
 const points=[];
 for(let i=0;i<data.count;i++){
  points.push([0,1,2].map(k=>min[k]+packed.readUInt16LE(i*6+k*2)/65535*(max[k]-min[k])));
 }
 return points;
}
test('Neural core asset is a true face-only 39k cloud without neck or shoulders',async()=>{
 const html=await read('index.html'),raw=await read('public/neural-bust-points.json');
 const embedded=JSON.parse(html.match(/<script id="jarvisBustPointData" type="application\/json">([^<]+)<\/script>/)[1]);
 const asset=JSON.parse(raw);
 assert.deepEqual(embedded,asset);
 assert.equal(asset.count,39000);
 assert.equal(asset.profile,'face-only');
 const points=decode(asset);
 for(const [x,y,z] of points){
  const jawLine=.12+.56*Math.pow(Math.min(Math.abs(x)/.78,1),1.7);
  assert.ok(y>=jawLine-0.004,`shoulder/neck point survived at ${x.toFixed(2)},${y.toFixed(2)}`);
  assert.ok(z>-.52,`back/torso point survived at ${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`);
 }
 assert.ok(points.some(([x,y,z])=>Math.abs(x)<.2&&y<.4&&z>.5),'chin and mouth should remain');
 assert.ok(points.some(([,y])=>y>1.85),'forehead must remain');
});
test('tool telemetry activates face/orb, not a deleted shoulder',async()=>{
 const js=await read('public/neural-bust-core.js');
 assert.doesNotMatch(js, /vec3\(-1\.02,-1\.24,\.03\)/);
 assert.doesNotMatch(js, /\[-1\.02,-1\.24,\.03\]/);
 assert.match(js,/jarvisOrbBack/);
 assert.match(js,/canvas\.dataset\.bustLocked='true'/);
 const html=await read('index.html');
 assert.doesNotMatch(html,/jarvis-reference-layer|neural-reference\.png/);
});
