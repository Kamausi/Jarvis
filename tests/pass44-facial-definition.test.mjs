import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
const cloud=()=>read('public/neural-bust-points.json').then(JSON.parse);
test('face particles retain normals sampled from the original triangles, not radial estimates',async()=>{
 const c=await cloud();assert.equal(typeof c.surfaceNormals,'string','original sculpt normals are missing');
 const normals=Buffer.from(c.surfaceNormals,'base64');assert.equal(normals.length,c.count*3);
 assert.equal(c.sampling?.normalSource,'original-triangle-vertex-normals');
 assert.equal(c.sampling?.referenceArtworkUsed,false);
});
test('face budget is spent on the visible face, not occluded skull layers',async()=>{
 const c=await cloud(),s=Buffer.from(c.surfaceShading,'base64');let visible=0;
 for(let i=0;i<c.count;i++)if(s[i*2+1])visible++;
 assert.ok(visible>=c.count*.95,`Only ${visible}/${c.count} face points reach the viewer`);
});
test('facial recesses and lit surfaces have sufficient contrast to reveal features',async()=>{
 const c=await cloud(),s=Buffer.from(c.surfaceShading,'base64'),lit=[];
 for(let i=0;i<c.count;i++)if(s[i*2+1])lit.push(s[i*2]);lit.sort((a,b)=>a-b);
 const shadow=lit[Math.floor(lit.length*.10)],highlight=lit[Math.floor(lit.length*.90)];
 assert.ok(shadow<45,`shadow floor ${shadow}/255 flattens the eye sockets and mouth`);
 assert.ok(highlight>170,`lit facial surfaces too dim: ${highlight}/255`);
});
test('projection preserves lower facial proportions under the fixed, rigid forward pose',async()=>{
 const code=await read('public/neural-bust-core.js'),n=39000,packed=Buffer.alloc(n*6);
 const lo=[0,.55,1.20],hi=[.5,1.05,1.20];
 for(let i=0;i<n;i++){packed.writeUInt16LE(i%3===1?65535:0,i*6);packed.writeUInt16LE(i%3===2?65535:0,i*6+2);}
 const c={profile:'face-only',count:n,bounds:{min:lo,max:hi},base64:packed.toString('base64')};
 const traces=[],ctx={clearRect(){traces.length=0;},fillRect(x,y,w,h){traces.push([x+w/2,y+h/2]);}};
 const canvas={width:360,height:420,dataset:{},parentElement:null,getContext:k=>k==='2d'?ctx:null,getBoundingClientRect:()=>({width:360,height:420})};
 const sandbox={console,devicePixelRatio:1,atob:s=>Buffer.from(s,'base64').toString('binary'),document:{getElementById:()=>({textContent:JSON.stringify(c)})}};sandbox.window=sandbox;
 vm.runInNewContext(code,sandbox);const renderer=sandbox.createJarvisBustRenderer(canvas,()=>({wave:0}));renderer.render(0);
 const [o,r,u]=traces,dx=r[0]-o[0],dy=o[1]-u[1];
 const cp=Math.cos(-.060),sp=Math.sin(-.060),project=y=>{const Y=1.115+(y-1.115)*cp,Z=1.20+(y-1.115)*sp;return {Y:(Y-.98)*6.5/(6.5-Z),f:6.5/(6.5-Z)};};
 const A=project(.55),B=project(1.05),expected=.5*A.f/(B.Y-A.Y);
 assert.ok(Math.abs(dx/dy-expected)<.005,`face proportions differ from rigid-pose projection: ${dx/dy} vs ${expected}`);renderer.dispose();
});
test('GPU canvas declares premultiplied output consistently with its particle shader',async()=>{
 const code=await read('public/neural-bust-core.js'),raw=await read('public/neural-bust-points.json');let webglOptions;
 const ctx={clearRect(){},fillRect(){}};
 const canvas={width:360,height:420,dataset:{},parentElement:null,getBoundingClientRect:()=>({width:360,height:420}),getContext(k,opts){if(k==='webgl2'){webglOptions=opts;return null;}return ctx;}};
 const sandbox={console,devicePixelRatio:1,atob:s=>Buffer.from(s,'base64').toString('binary'),document:{getElementById:()=>({textContent:raw})}};sandbox.window=sandbox;
 vm.runInNewContext(code,sandbox);const r=sandbox.createJarvisBustRenderer(canvas,()=>({wave:0}));
 assert.equal(webglOptions.premultipliedAlpha,true,'GPU compositing must not multiply emitted colors by alpha a second time');
 assert.match(code,/blendFuncSeparate\(gl\.ONE,gl\.ONE,gl\.ONE,gl\.ONE_MINUS_SRC_ALPHA\)/);
 assert.match(code,/fragColor=vec4\(vColor\*a,a\)/);r.dispose();
});
