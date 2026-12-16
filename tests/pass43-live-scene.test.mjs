import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
function context(){const trace=[];const gradient={addColorStop(){}};return new Proxy({trace,clearRect(){trace.length=0;},fillRect(...a){trace.push(a)},createRadialGradient(){return gradient},createLinearGradient(){return gradient},measureText(){return {width:20}}},{get(t,k){return k in t?t[k]:(()=>{})}});}
async function setup(){
 const code=await read('public/neural-bust-core.js'),cloud=await read('public/neural-bust-points.json');
 const elements=new Map();
 function makeCanvas(){const ctx=context();return {width:360,height:420,style:{},dataset:{},ctx,parentElement:null,setAttribute(){},addEventListener(){},remove(){this.removed=true},getBoundingClientRect(){return {width:360,height:420,left:0,top:0}},getContext(k){return k==='2d'?ctx:null}};}
 const host={children:[],querySelector(){return null},insertBefore(c){this.children.push(c);c.parentElement=this;if(c.id)elements.set(c.id,c)},appendChild(c){this.insertBefore(c)}};
 const canvas=makeCanvas();canvas.parentElement=host;
 const sandbox={console,atob:s=>Buffer.from(s,'base64').toString('binary'),devicePixelRatio:1,performance:{now:()=>0},matchMedia:()=>({matches:false}),document:{getElementById:id=>id==='jarvisBustPointData'?{textContent:cloud}:elements.get(id),createElement:tag=>makeCanvas()}};
 sandbox.window=sandbox;
 vm.runInNewContext(code,sandbox);
 // A small genuine 3D orb fixture; this must feed the composited scene.
 const geometry={points:new Float32Array([1,0,0,2,1,.8,0,1,0,2,2,.7,-1,0,0,2,3,.5,0,-1,0,2,4,.7,0,0,1,2,5,.8]),lines:new Float32Array([1,0,0,1,0,.3,0,1,0,1,0,.3])};
 let signals={mind:0,language:0,body:0,wave:0};
 const renderer=sandbox.createJarvisBustRenderer(canvas,()=>signals,geometry);
 return {renderer,canvas,host,setSignals:s=>signals=s};
}
test('live core exposes versioned geometry diagnostics rather than only SVG markup',async()=>{
 const {renderer,canvas,host}=await setup();
 assert.equal(canvas.dataset.coreVersion,'51');
 assert.equal(typeof renderer.getDebugState,'function');
 assert.equal(host.children.filter(x=>x.getContext).length,2,'orb rear and front must both be live canvases');
 renderer.dispose();
});
test('orb particle and ring positions change at idle, not just opacity',async()=>{
 const {renderer}=await setup();assert.equal(typeof renderer.getDebugState,'function');
 renderer.render(0,.2,0);const a=renderer.getDebugState();
 renderer.render(1.5,.2,0);const b=renderer.getDebugState();
 assert.notEqual(digest(a.orbProbe),digest(b.orbProbe));
 assert.notEqual(digest(a.ringProbe),digest(b.ringProbe));
 assert.equal(b.source,'pass33-orb');assert.ok(b.frame>a.frame);
 renderer.dispose();
});
test('face is forward-facing under pointer rotation, while shimmer evolves with time',async()=>{
 const {renderer}=await setup();assert.equal(typeof renderer.getDebugState,'function');
 renderer.render(1,0,0);const a=renderer.getDebugState();
 renderer.render(1,2.3,-4.5);const b=renderer.getDebugState();
 assert.equal(digest(a.faceProbe),digest(b.faceProbe));assert.deepEqual(Array.from(b.faceRotation),[0,0]);
 renderer.render(2,0,0);const c=renderer.getDebugState();
 assert.notEqual(a.shimmerProbe,c.shimmerProbe);
 renderer.dispose();
});
test('signals visibly modulate the core without stopping decorative idle animation',async()=>{
 const {renderer,setSignals}=await setup();assert.equal(typeof renderer.getDebugState,'function');
 renderer.render(1,0,0);const a=renderer.getDebugState();
 setSignals({mind:4,language:4,body:2,wave:1});renderer.render(1,0,0);const b=renderer.getDebugState();
 assert.ok(b.energy>a.energy);renderer.dispose();
});
test('original face-only positions remain intact and background artwork is absent',async()=>{
 const html=await read('index.html'),js=await read('public/neural-bust-core.js');
 const data=JSON.parse(await read('public/neural-bust-points.json'));
 assert.equal(data.profile,'face-only');assert.equal(data.count,39000);
 assert.doesNotMatch(html,/data:image\//);assert.doesNotMatch(js,/new Image\(|<img\b|\.png|\.jpg|<svg/);
 assert.ok(html.includes('<script id="jarvisBustRenderer">\n'+js+'\n</script>'));
 const original=await read('docs/pass33-original-index.html');
 const frag=s=>s.slice(s.indexOf('function dashboardPage()'),s.indexOf('// The core uses raw WebGL'));
 assert.equal(frag(html),frag(original));
});
