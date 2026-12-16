import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const base=new URL('../',import.meta.url);
function geometry(){
 const source=readFileSync(new URL('public/neural-bust-core.js',base),'utf8');
 const code=source.replace('})(window);',`root.__test={sculptFace:typeof sculptFace==='function'?sculptFace:null,grid:typeof makeSphericalGrid==='function'?makeSphericalGrid:null};})(window);`);
 const sandbox={console,devicePixelRatio:1,atob:s=>Buffer.from(s,'base64').toString('binary')};sandbox.window=sandbox;
 vm.runInNewContext(code,sandbox);return sandbox.__test;
}
const distance=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
test('face transform is continuous: no gap across the old forehead split',()=>{
 const {sculptFace}=geometry();assert.ok(sculptFace);
 const z=1.15,threshold=(1.42+z*Math.sin(-.18))/Math.cos(-.18);
 const a=sculptFace(0,threshold-1e-5,z),b=sculptFace(0,threshold+1e-5,z);
 assert.ok(distance(a,b)<1e-4,`Forehead split jumps ${distance(a,b)} world units`);
});
test('eye to mouth proportions are preserved: lower face is a rigid pose, not a squash',()=>{
 const {sculptFace}=geometry();
 const marks=[[0,.50,1.02],[.335,1.115,1.20],[-.335,1.115,1.20],[0,.78,1.41],[0,.24,1.15]];
 for(let a=0;a<marks.length;a++)for(let b=a+1;b<marks.length;b++){
  const ratio=distance(sculptFace(...marks[a]),sculptFace(...marks[b]))/distance(marks[a],marks[b]);
  assert.ok(Math.abs(ratio-1)<.005,`Landmarks ${a}/${b}: non-rigid ratio ${ratio}`);
 }
});
test('crown adjustment is bounded and has no abrupt cut in the surface slope',()=>{
 const {sculptFace}=geometry();
 for(let y=1.20;y<2.24;y+=.01){
  const a=sculptFace(.1,y,1),b=sculptFace(.1,y+.0001,1);
  const derivative=(b[1]-a[1])/.0001;
  assert.ok(derivative>.58&&derivative<1.08,`Crown slope ${derivative} at y=${y}`);
 }
});
test('sphere grid edges connect actual shared 3D vertices, with both hemispheres',()=>{
 const g=geometry().grid;assert.equal(typeof g,'function','No structured 3D lattice generator');
 const {vertices,edges}=g();assert.ok(vertices.length>300);assert.ok(edges.length>900);
 const used=new Uint16Array(vertices.length);
 for(const [a,b] of edges){assert.ok(a>=0&&b>=0&&a<vertices.length&&b<vertices.length&&a!==b);used[a]++;used[b]++;assert.ok(distance(vertices[a],vertices[b])<.3,'Long crossing line, not an adjacent grid edge');}
 for(let i=0;i<vertices.length;i++){assert.ok(Math.abs(Math.hypot(...vertices[i])-1)<1e-5);assert.ok(used[i]>=4,'Disconnected lattice node');}
 assert.ok(vertices.some(v=>v[2]<-.9)&&vertices.some(v=>v[2]>.9));
});
