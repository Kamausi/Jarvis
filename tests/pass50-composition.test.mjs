import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
const root=new URL('../',import.meta.url);
const src=()=>fs.readFileSync(new URL('public/neural-bust-core.js',root),'utf8');
function helpers(){
 const source=src().replace('})(window);',`root.__tests={projectFace,projectPrepared,sculptFace,eyeProfile,ringPoint,makeBoundaryClusters,clusterPoint,clusterVeilWeight,filamentStyle,FACE_SCALE,FACE_CENTER,CAMERA,particleMaterial:typeof particleMaterial==='function'?particleMaterial:null,featureVisibility:typeof featureVisibility==='function'?featureVisibility:null,titleLayout:typeof titleLayout==='function'?titleLayout:null};})(window);`);
 const s={console};s.window=s;vm.runInNewContext(source,s);return s.__tests;
}
const L={cx:300,cy:350,radius:200,dpr:1,w:600,h:650};
test('eye spacing matches the sphere-relative target without reshaping the source face',()=>{
 const h=helpers(),a=h.projectFace(-.335,1.115,1.20,2.75,0,L),b=h.projectFace(.335,1.115,1.20,2.75,0,L);
 const ratio=(b[0]-a[0])/(2*L.radius);
 assert.ok(ratio>.235&&ratio<.252,`Eye separation / diameter = ${ratio}; target 0.24–0.25`);
 assert.ok(h.FACE_SCALE/.69>.84&&h.FACE_SCALE/.69<.88);
 const landmarks=[[0,.50,1.02],[.335,1.115,1.20],[0,.78,1.41],[0,.24,1.15]];
 for(let i=1;i<landmarks.length;i++){
  const a=h.sculptFace(...landmarks[0]),b=h.sculptFace(...landmarks[i]);
  const before=Math.hypot(...landmarks[0].map((v,j)=>v-landmarks[i][j]));
  assert.ok(Math.abs(Math.hypot(...a.map((v,j)=>v-b[j]))/before-1)<1e-6,'No changed landmark proportions');
 }
});
test('emission, coverage and fleck size vary spatially, deterministically, without repositioning particles',()=>{
 const h=helpers();assert.equal(typeof h.particleMaterial,'function');
 const samples=[];
 for(let y=.25;y<1.9;y+=.06)for(let x=-.65;x<.65;x+=.06){
  const a=h.particleMaterial(x,y,1.05,.72,.55),b=h.particleMaterial(x,y,1.05,.72,.55);
  assert.deepEqual(a,b);assert.equal(a.length,3);assert.ok(a.every(Number.isFinite));
  assert.ok(a[0]>.05&&a[0]<=1);assert.ok(a[1]>=0&&a[1]<=2);assert.ok(a[2]>.25&&a[2]<2);samples.push(a);
 }
 assert.ok(Math.max(...samples.map(a=>a[0]))-Math.min(...samples.map(a=>a[0]))>.50,'Broad transparency breaks need a real dynamic range');
 assert.ok(Math.max(...samples.map(a=>a[1]))-Math.min(...samples.map(a=>a[1]))>.65,'Localized emission, not uniform brightening');
 const source=src();assert.match(source,/attribute\('aMaterial',data\.material,3\)/);assert.match(source,/data\.material|material\[i\*3/);
});
test('local masks protect eyes and lips but admit clusters through brow and cheek boundaries',()=>{
 const h=helpers();assert.equal(typeof h.featureVisibility,'function');
 const eye=h.projectFace(.335,1.115,1.20,0,0,L),lip=h.projectFace(0,.50,1.02,0,0,L);
 const brow=[L.cx,L.cy-.48*L.radius,1],cheek=[L.cx+.46*L.radius,L.cy+.17*L.radius,1];
 assert.ok(h.featureVisibility(eye,L)<.20);assert.ok(h.featureVisibility(lip,L)<.20);
 assert.ok(h.featureVisibility(brow,L)>.45);assert.ok(h.featureVisibility(cheek,L)>.48);
});
test('boundary clouds have uneven populations and real depth spread instead of eight identical shell blobs',()=>{
 const h=helpers(),c=h.makeBoundaryClusters();
 assert.equal(c.count,2304,'Two density tiers per measured cluster region');assert.ok(Array.isArray(c.clusterCounts));assert.ok(new Set(c.clusterCounts).size>=5);
 assert.equal(c.clusterCounts.reduce((a,b)=>a+b,0),c.count);
 const radii=[];for(let i=0;i<c.points.length;i+=6)radii.push(Math.hypot(...c.points.slice(i,i+3)));
 assert.ok(Math.max(...radii)-Math.min(...radii)>.23,'Clouds must occupy depth, not a thin surface');
});
test('title is registered to the upper sphere cap and remains above the face',()=>{
 const h=helpers();assert.equal(typeof h.titleLayout,'function');
 for(const radius of [95,200,300]){
  const l={...L,radius},t=h.titleLayout(l);
  assert.ok((l.cy-t.y)/radius>.73&&(l.cy-t.y)/radius<.90);
  assert.ok(t.mainSize/radius>=.11&&t.mainSize/radius<=.14);
  assert.ok(t.subtitleSize<t.mainSize*.6);
 }
});
test('wider orbital planes retain the centered equator at opposite phase angles',()=>{
 const h=helpers();
 for(const band of [0,1,2])for(const time of [0,2.75,90])for(const a of [0,.6,1.8]){
  const p=h.ringPoint(a,time,L,band),q=h.ringPoint(a+Math.PI,time,L,band);
  assert.ok(Math.abs((p[0]+q[0])/2-L.cx)<1e-6);assert.ok(Math.abs((p[1]+q[1])/2-(L.cy+.003*L.radius))<1e-6);
 }
 const x=h.ringPoint(0,0,L,0)[0];assert.ok((x-L.cx)/L.radius>=1.14);
});
test('retains the exact face sample bytes and the original dashboard page markup',()=>{
 const blob=fs.readFileSync(new URL('public/neural-bust-points.json',root));
 assert.equal(createHash('sha256').update(blob).digest('hex'),'7d5060f920100eacfda0e989b2d2e7b1799c665db0a6a6a0826fec6ef918e378');
 const html=fs.readFileSync(new URL('index.html',root),'utf8'),original=fs.readFileSync(new URL('docs/pass33-original-index.html',root),'utf8');
 const frag=s=>s.slice(s.indexOf('function dashboardPage()'),s.indexOf('// The core uses raw WebGL'));
 assert.equal(frag(html),frag(original));assert.doesNotMatch(html,/data:image\//);assert.ok(html.includes('<script id="jarvisBustRenderer">\n'+src()+'\n</script>'));
});
