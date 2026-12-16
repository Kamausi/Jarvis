import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
const root=new URL('../',import.meta.url);
function helpers(){
 const source=readFileSync(new URL('public/neural-bust-core.js',root),'utf8');
 const code=source.replace('})(window);',`root.__tests={glow,drawBoundaryClusters:typeof drawBoundaryClusters==='function'?drawBoundaryClusters:null,energyCluster,ringPoint,sculptFace,makeBoundaryClusters:typeof makeBoundaryClusters==='function'?makeBoundaryClusters:null,clusterPoint:typeof clusterPoint==='function'?clusterPoint:null,clusterVeilWeight:typeof clusterVeilWeight==='function'?clusterVeilWeight:null};})(window);`);
 const s={console};s.window=s;vm.runInNewContext(code,s);return s.__tests;
}
const L={cx:300,cy:400,radius:200,dpr:1,w:600,h:800};
const sphere=(x,y)=>[x,y,Math.sqrt(Math.max(0,1-x*x-y*y))];
test('hotspots land on the visible spherical surface beside the face, not deep inside it',()=>{
 const {energyCluster}=helpers();
 for(const v of [sphere(-.62,.45),sphere(.62,.45),sphere(-.64,-.30),sphere(.64,-.30)]){
  assert.ok(energyCluster(v,2.75)>.62,`A face-adjacent patch is still unlit at ${v}`);
 }
 assert.ok(energyCluster([0,0,1],2.75)<.30,'Keep the center of the face readable');
});
test('boundary wisps add a bounded deterministic 3D density layer',()=>{
 const {makeBoundaryClusters}=helpers();assert.equal(typeof makeBoundaryClusters,'function');
 const a=makeBoundaryClusters(),b=makeBoundaryClusters();
 // Pass 50 approved volume: 2,304 unequal, seeded grains; still bounded.
 assert.ok(a.count>=2000&&a.count<=2400);assert.equal(a.points.length,a.count*6);
 assert.equal(a.points.toString(),b.points.toString(),'No random repopulation or pop-in on remount');
 let left=0,right=0;
 for(let i=0;i<a.points.length;i+=6){
  const [x,y,z,size,phase,weight]=a.points.slice(i,i+6);const r=Math.hypot(x,y,z);
  assert.ok([x,y,z,size,phase,weight].every(Number.isFinite));
  assert.ok(r>.65&&r<1.005,`Point outside the veil radius: ${r}`);
  assert.ok(size>.2&&size<=1.8);assert.ok(weight>=0&&weight<=1);
  x<0?left++:right++;
 }
 assert.ok(left>a.count*.3&&right>a.count*.3);
 assert.ok(a.edges.length>100&&a.edges.length<a.count*3);
 for(const [i,j] of a.edges){assert.ok(i>=0&&j>=0&&i<a.count&&j<a.count&&i!==j);
  const A=a.points.slice(i*6,i*6+3),B=a.points.slice(j*6,j*6+3);
  assert.ok(Math.hypot(...A.map((v,k)=>v-B[k]))<.12,'No long lines across eyes/nose');
 }
});
test('veil preserves eyes and central features, and emphasizes the face boundary',()=>{
 const {clusterVeilWeight}=helpers();assert.equal(typeof clusterVeilWeight,'function');
 const center=clusterVeilWeight([L.cx,L.cy,1],L),side=clusterVeilWeight([L.cx+L.radius*.64,L.cy-L.radius*.15,1],L);
 // Feature masks permit more light than the former blanket mask.
 assert.ok(center<=.20&&side>.55);assert.ok(side<=1);
});
test('wisps drift continuously at idle but do not move the facial geometry',()=>{
 const {makeBoundaryClusters,clusterPoint,sculptFace}=helpers();assert.equal(typeof clusterPoint,'function');
 const data=makeBoundaryClusters().points;
 const p=Array.from(data.slice(0,6)),a=clusterPoint(p,1,L),b=clusterPoint(p,1.5,L);
 assert.ok(a.every(Number.isFinite)&&b.every(Number.isFinite));
 const delta=Math.hypot(a[0]-b[0],a[1]-b[1]);assert.ok(delta>.01&&delta<L.radius*.05);
 assert.equal(clusterPoint(p,1,L).toString(),a.toString());
 const face=sculptFace(.335,1.115,1.20);assert.deepEqual(Array.from(sculptFace(.335,1.115,1.20)),Array.from(face));
});
test('equator is still concentric at every ring phase and display size',()=>{
 const {ringPoint}=helpers();
 for(const radius of [95,200,440])for(const time of [0,2.75,30,240])for(const band of [0,1,2]){
  const layout={...L,radius};
  for(const phase of [0,.78,1.57,2.4]){
   const a=ringPoint(phase,time,layout,band),b=ringPoint(phase+Math.PI,time,layout,band);
   assert.ok(Math.abs((a[0]+b[0])/2-L.cx)<1e-6);
   assert.ok(Math.abs((a[1]+b[1])/2-(L.cy+radius*.003))<1e-6);
  }
 }
});
test('source face geometry and normals remain unchanged through the refinement',()=>{
 const source=readFileSync(new URL('public/neural-bust-points.json',root));
 assert.equal(createHash('sha256').update(source).digest('hex'),'7d5060f920100eacfda0e989b2d2e7b1799c665db0a6a6a0826fec6ef918e378');
});

test('small node bloom can render without adding a star cross to every point',()=>{
 const {glow}=helpers();let strokes=0,fills=0;
 const ctx={createRadialGradient:()=>({addColorStop(){}}),fillRect(){fills++},beginPath(){},moveTo(){},lineTo(){},stroke(){strokes++}};
 glow(ctx,20,30,1,.5,L,false);assert.equal(fills,1);assert.equal(strokes,0);
 glow(ctx,20,30,1,.5,L);assert.equal(strokes,1,'Hero flares keep their cross');
});
test('boundary veil does not change the following eye-light composite or opacity',()=>{
 const {drawBoundaryClusters,makeBoundaryClusters}=helpers();
 const ctx=new Proxy({globalCompositeOperation:'lighter',globalAlpha:.82,createRadialGradient:()=>({addColorStop(){}})}, {get(t,k){return k in t?t[k]:(()=>{})}});
 drawBoundaryClusters(ctx,makeBoundaryClusters(),2.75,{mind:.25,language:.25,body:.25,wave:.35},L);
 assert.equal(ctx.globalCompositeOperation,'lighter');assert.equal(ctx.globalAlpha,.82);
});
