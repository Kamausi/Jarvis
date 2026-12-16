import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function fakeRenderer() {
  const code = await readFile(path.join(root, 'public/neural-bust-core.js'), 'utf8');
  const cloud = await readFile(path.join(root, 'public/neural-bust-points.json'), 'utf8');
  const traces = [];
  const ctx = {clearRect(){}, fillRect(x,y,w,h){traces.push([x,y,w,h]);}};
  const canvas = {
    width:0,height:0,dataset:{},parentElement:null,
    getBoundingClientRect(){return {width:360,height:420}},
    getContext(kind){return kind === '2d' ? ctx : null}
  };
  const sandbox = {
    atob(s) { return Buffer.from(s,'base64').toString('binary'); },
    window:null,devicePixelRatio:1,
    document:{getElementById(id){return id==='jarvisBustPointData'?{textContent:cloud}:null}},
    console,
  };
  sandbox.window = sandbox;
  vm.runInNewContext(code, vm.createContext(sandbox), {filename:'neural-bust-core.js'});
  const renderer = sandbox.createJarvisBustRenderer(canvas, () => ({mind:1,language:2,body:1,wave:.5}));
  return {renderer,traces,canvas};
}

test('dashboard neural bust ignores changing spin and drag angles', async() => {
  const {renderer,traces,canvas} = await fakeRenderer();
  assert.equal(canvas.dataset.bustMode, 'bust-canvas2d');
  renderer.render(0,.2,0);
  const first=traces.map(v=>[...v]);
  assert.ok(first.length>500,'expected point-cloud pixels');
  traces.length=0;
  renderer.render(0,2.3,2.7);
  const hash=arr=>createHash('sha256').update(JSON.stringify(arr)).digest('hex');
  assert.equal(hash(traces),hash(first),'orientation must remain fixed despite changing input angles');
  renderer.dispose();
});

test('GPU ripple animation remains active while bust orientation is locked', async() => {
  const {renderer,traces} = await fakeRenderer();
  renderer.render(0,0,0);
  const first=traces.map(v=>[...v]);
  traces.length=0;
  renderer.render(1.3,0,0);
  assert.ok(traces.some((point,i)=>point[0]!==first[i]?.[0]||point[1]!==first[i]?.[1]),'ripples should remain animated');
});

test('only approved renderer script is touched (original dashboard markup stays locked)', async() => {
  const html=await readFile(path.join(root,'index.html'),'utf8');
  const script=await readFile(path.join(root,'public/neural-bust-core.js'),'utf8');
  assert.ok(html.includes('<script id="jarvisBustRenderer">\n'+script+'\n</script>'));
  assert.match(html, /id="hudCore"/);
  assert.match(html, /id="jarvisMatrixCanvas"/);
});
