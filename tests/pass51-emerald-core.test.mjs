import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
const root=new URL('../',import.meta.url);
const code=()=>fs.readFileSync(new URL('public/neural-bust-core.js',root),'utf8');
function helpers(){
 const s={console,devicePixelRatio:1};s.window=s;
 vm.runInNewContext(code().replace('})(window);',`root.__t={frameLayout,sculptFace,ringPoint,eyeProfile,titleLayout,makeMicroField:typeof makeMicroField==='function'?makeMicroField:null,microPoint:typeof microPoint==='function'?microPoint:null,faceTone:typeof faceTone==='function'?faceTone:null,eyeFlareProfile:typeof eyeFlareProfile==='function'?eyeFlareProfile:null};})(window);`),s);return s.__t;
}
const L={w:360,h:420,dpr:1,cx:180,cy:206.5,radius:166.32};
test('sphere fills at least 90 percent of the available dimension and is vertically centered',()=>{
 const h=helpers();
 for(const [w,height] of [[360,420],[366,465],[600,460],[280,330]]){
  const l=h.frameLayout({getBoundingClientRect:()=>({width:w,height}),width:0,height:0});
  assert.ok(l.radius*2/Math.min(w,height-60)>.90,JSON.stringify(l));
  assert.ok(Math.abs(l.cy-height*.5)<8,'No lower-biased framing');
  assert.ok(l.cy-l.radius>=20&&l.cy+l.radius<height-26,'HUD labels and microphone keep clearance');
 }
});
test('fuller sphere retains centered orbital planes and safe horizontal endpoints',()=>{
 const h=helpers();
 for(const time of [0,2.75,17])for(const band of [0,1,2]){
  for(let angle=0;angle<Math.PI*2;angle+=.23){
   const p=h.ringPoint(angle,time,L,band),q=h.ringPoint(angle+Math.PI,time,L,band);
   assert.ok(p[0]>=L.w*.012&&p[0]<=L.w*.988,'Ring does not clip');
   assert.ok(Math.abs((p[0]+q[0])/2-L.cx)<1e-7);
   assert.ok(Math.abs((p[1]+q[1])/2-L.cy-L.radius*.003)<1e-7);
  }
 }
});
test('micro-field contains thousands of deterministic, surface-anchored and spherical points',()=>{
 const h=helpers();assert.equal(typeof h.makeMicroField,'function');
 const p=new Float32Array([-.2,.5,1.1,.25,1.2,1.05,0,1.7,1.07,0,.28,1.11]);
 const data={p,visible:[0,1,2,3],shade:new Uint8Array([160,255,240,255,195,160,210,255]),count:4};
 const a=h.makeMicroField(data),b=h.makeMicroField(data);
 assert.equal(a.count,10000);assert.equal(a.faceCount,6000);assert.equal(a.shellCount,4000);
 assert.deepEqual(a.points,b.points);assert.ok(a.points.every(Number.isFinite));
 const stride=8;
 for(let i=0;i<a.faceCount;i++){
  const n=a.sourceIndices[i];assert.ok(n>=0&&n<4);
  const d=Math.hypot(...Array.from(a.points.slice(i*stride,i*stride+3),(v,k)=>v-p[n*3+k]));
  assert.ok(d<.007,'Micro-specks follow the existing face, not a new volume');
 }
 for(let i=a.faceCount;i<a.count;i++){
  const r=Math.hypot(...a.points.slice(i*stride,i*stride+3));assert.ok(r>.93&&r<=1.01);
 }
 assert.deepEqual(p,new Float32Array([-.2,.5,1.1,.25,1.2,1.05,0,1.7,1.07,0,.28,1.11]));
});
test('micro-field evolves without rotating the facial pose',()=>{
 const h=helpers();assert.equal(typeof h.microPoint,'function');
 const s=[.4,.45,.79,.4,.6,.6,0,.8],a=h.microPoint(s,1,L),b=h.microPoint(s,2,L);
 assert.ok(a.every(Number.isFinite));assert.notDeepEqual(a,b);
 const f=[.2,.5,1.1,.4,.6,.8,1,.8];
 assert.deepEqual(h.microPoint(f,1,L),h.microPoint(f,1,L));
});
test('face emission separates high-lit planes from recesses without flattening the entire face',()=>{
 const h=helpers();assert.equal(typeof h.faceTone,'function');
 const low=h.faceTone(.05,.65,.05,.5),high=h.faceTone(.85,.65,.2,.5);
 assert.ok(high[0]>low[0]*9);assert.ok(high[0]>.62,'Highlights increase significantly');
 for(let l=0;l<=1;l+=.1){const t=h.faceTone(l,.7,.4,.8);assert.ok(t.every(Number.isFinite));assert.ok(t[0]>=0&&t[0]<=1&&t[1]>=0&&t[1]<=1);}
});
test('eye flare is horizontal and substantially wider than the preserved aperture',()=>{
 const h=helpers();assert.equal(typeof h.eyeFlareProfile,'function');
 const f=h.eyeFlareProfile(L),e=h.eyeProfile(L.radius);
 assert.ok(f.length>e.width*3.4&&f.length<L.radius*.9);
 assert.ok(f.coreHeight<=1.2*L.dpr&&f.bloomHeight>f.coreHeight*3);
});
test('emerald palette is scoped to the neural panel, not the entire application',()=>{
 const html=fs.readFileSync(new URL('index.html',root),'utf8');
 const css=html.match(/<style id="jarvis-pass51-emerald">([\s\S]*?)<\/style>/)?.[1];assert.ok(css);
 assert.match(css,/#hudCore\s*\{/);assert.match(css,/#000/);assert.match(css,/#50ffd8/);
 assert.doesNotMatch(css,/:root|\.app\s*\{|\.screen\s*\{/);
 assert.doesNotMatch(html,/data:image\//);
});
test('surface coordinates and sample normals remain byte-for-byte unchanged',()=>{
 const blob=fs.readFileSync(new URL('public/neural-bust-points.json',root));
 assert.equal(createHash('sha256').update(blob).digest('hex'),'7d5060f920100eacfda0e989b2d2e7b1799c665db0a6a6a0826fec6ef918e378');
});
