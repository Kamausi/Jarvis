import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
const root=new URL('../',import.meta.url);
function helpers(){
 const code=readFileSync(new URL('public/neural-bust-core.js',root),'utf8')
  .replace('})(window);',`root.__material={energyCluster:typeof energyCluster==='function'?energyCluster:null,filamentStyle:typeof filamentStyle==='function'?filamentStyle:null,surfaceAccent:typeof surfaceAccent==='function'?surfaceAccent:null,eyeProfile:typeof eyeProfile==='function'?eyeProfile:null};})(window);`);
 const box={console};box.window=box;vm.runInNewContext(code,box);return box.__material;
}
test('sphere energy is localized, not a uniformly glowing wire cage',()=>{
 const {energyCluster}=helpers();assert.equal(typeof energyCluster,'function');
 const sample=Array.from({length:128},(_,i)=>energyCluster([Math.cos(i/128*6.283),Math.sin(i/128*6.283),0],2.75));
 assert.ok(sample.every(n=>Number.isFinite(n)&&n>=0&&n<=1));
 assert.ok(Math.max(...sample)-Math.min(...sample)>.7);
 assert.ok(sample.filter(n=>n>.7).length<45,'Hotspots must not cover most of the shell');
});
test('hero connections are brighter than background lattice without dropping connectivity',()=>{
 const {filamentStyle}=helpers();assert.equal(typeof filamentStyle,'function');
 const quiet=filamentStyle(.3,0,0),hero=filamentStyle(.3,1,0),back=filamentStyle(-.3,0,0);
 assert.ok(hero>quiet*1.9);assert.ok(quiet>back&&back>.01);assert.ok(hero<=1);
 assert.ok(filamentStyle(.3,1,.9)>hero,'Measured activity still modulates materials');
});
test('eye lights use short luminous almond apertures instead of slit-like bars',()=>{
 const {eyeProfile}=helpers();assert.equal(typeof eyeProfile,'function');
 const {width,height}=eyeProfile(100);
 // Pass 50 reduces the face and eye apertures uniformly to 85% of the prior scale.
 assert.ok(width>=18*.85&&width<=23*.85);assert.ok(height>=3.1*.85&&height<=5.5*.85);
 assert.ok(height/width>=.15,'The reference aperture has visible height');
});
test('facial particle accents are bounded and static in model space',()=>{
 const {surfaceAccent}=helpers();assert.equal(typeof surfaceAccent,'function');
 const samples=[];for(let y=.2;y<2;y+=.07)for(let x=-.6;x<.6;x+=.05){
  const a=surfaceAccent(x,y,1.15,.45),b=surfaceAccent(x,y,1.15,.45);
  assert.equal(a,b);assert.ok(a>.35&&a<1.35);samples.push(a);
 }
 assert.ok(Math.max(...samples)-Math.min(...samples)>.28);
});
test('all source face coordinates, normals and surface samples stay identical to Pass 46',()=>{
 const current=readFileSync(new URL('public/neural-bust-points.json',root));
 assert.equal(createHash('sha256').update(current).digest('hex'),'7d5060f920100eacfda0e989b2d2e7b1799c665db0a6a6a0826fec6ef918e378');
});
