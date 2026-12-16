import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {countImprovements} from '../src/regression-counts.mjs';
import '../public/registry-core.js';
globalThis.jarvisRegressionCounts=countImprovements;
const core=globalThis.JarvisRegistry;
const read=name=>readFileSync(name,'utf8');
const examples=JSON.parse(read('runtime/theta/registry-cases.json'));
const [early,late,decoded,refined,first,final]=examples.records;
const model=r=>({...r,origin:'Sample',reports:[],minimumMiB:null});
const file=r=>({format:'jarvis.registry.report.v1',checkpointId:r.id,report:r.report});
test('frozen comparisons expose hidden losses and block score swaps',()=>{
  for(const [a,b,gains,losses] of [[early,late,70,[154]],[late,decoded,2,9],[late,refined,3,7],[decoded,refined,4,[34]],[first,final,65,[37,113]]]){
    const c=core.compare(a.report,b.report);
    assert.equal(c.improved,false);
    assert.equal(c.gains,gains);
    if(Array.isArray(losses))assert.deepEqual(c.losses,losses);
    else assert.equal(c.regressions,losses);
  }
  const simple=passed=>({...early.report,passed});
  assert.equal(core.compare(simple('10'),simple('01')).improved,false);
  assert.equal(core.compare(simple('10'),simple('10')).improved,false);
  assert.equal(core.compare(simple('10'),simple('11')).improved,true);
  assert.throws(()=>core.compare(early.report,final.report));
  for(const s of ['1x','100',''])assert.throws(()=>core.compare(simple('10'),simple(s)));
});
test('device metadata rejects missing ancestors, cycles, extra data and report identity conflicts',()=>{
  const a=model(early),b=model(late);
  assert.throws(()=>core.normalize([b]));
  assert.throws(()=>core.normalize([a,a]));
  assert.throws(()=>core.normalize([{...a,parentId:b.id},b]));
  const clean=core.normalize([{...a,vector:[1],key:'ignored'},b]);
  assert.equal('key' in clean[0]||'vector' in clean[0],false);
  const first=core.attach(clean,a.id,file(early));
  assert.throws(()=>core.attach(first,a.id,file(early)));
  assert.throws(()=>core.attach(first,b.id,file(early)));
  for(const invalid of [{at:'2026-02-30T10:00:00Z'},{suiteHash:'x'},{passed:'10'},{passed:'1'.repeat(8200)},{peakMiB:Infinity},{p95Ms:-1}]){
    assert.throws(()=>core.attach(first,b.id,{...file(late),report:{...late.report,...invalid}}));
  }
  const second=core.attach(first,a.id,{...file(early),report:{...early.report,at:'2024-01-01T00:00:00Z'}});
  assert.deepEqual(second[0].reports.map(m=>m.at),['2024-01-01T00:00:00.000Z',early.report.at]);
});
test('unreadable storage, competing tabs and quota errors cannot silently overwrite records',()=>{
  let data='{}';
  const dev={getItem:()=>data,setItem:(_,v)=>{data=v;}};
  const s=core.storage(()=>dev);
  assert.throws(()=>s.read());
  assert.throws(()=>s.write([]));
  data=null;s.read();s.write([model(early)]);
  const other=core.storage(()=>dev);
  assert.equal(other.read()[0].id,early.id);
  s.write([]);
  assert.throws(()=>other.write([model(first)]),/changed/);
  dev.setItem=()=>{throw Error('quota');};
  assert.throws(()=>s.write([model(first)]),/unavailable/);
  assert.deepEqual(s.read(),[]);
});
function browser({api,denied=false}={}){
  const handlers={},nodes={modelRegistry:{},mrStatus:{},mrAdvice:{}};
  const storage=new Map();
  const ctx=vm.createContext({
    document:{getElementById:id=>nodes[id],addEventListener:(k,f)=>{handlers[k]=f;}},
    get localStorage(){if(denied)throw Error('Denied');return {getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};},
    confirm:()=>true
  });
  const h=read('index.html');
  const source=h.split('<script id="jarvisThetaClient">')[1].split('</script>')[0];
  vm.runInContext(source,ctx);
  const state={page:'training',connected:!!api,token:api?'token':''};
  const widget=ctx.createModelRegistry({state,api,examples,html:s=>String(s).replaceAll('<','&lt;')});
  const click=key=>handlers.click({target:{closest:()=>({dataset:{mr:key}})}});
  return {widget,click,storage,nodes,state};
}
test('all portable builds contain the same registry, held-out data and shared evaluator',()=>{
  const html=read('index.html');
  for(const f of ['dist/index.html','JARVIS_iPhone_Startup_Fix.html'])assert.ok(read(f)===html);
  for(const f of ['registry-core.js','model-registry.js','theta-lab.js','model-registry.css'])assert.ok(html.includes(read('public/'+f)));
  assert.ok(html.includes(countImprovements.toString()));
  assert.deepEqual(JSON.parse(html.split('<script id="jarvisRegistryExamples" type="application/json">')[1].split('</script>')[0]),examples);
});
test('offline example is usable with blocked storage and no network',()=>{
  const {widget,click}=browser({denied:true});
  assert.match(widget.render(),/70 gained/);
  assert.match(widget.render(),/lost #154/);
  click('saved');assert.match(widget.render(),/storage is unavailable/);
  click('host');assert.doesNotMatch(widget.render(),/data-mr="evaluate"/);
});
test('an explicit save persists only metadata and escapes names',()=>{
  const {widget,nodes,storage,click}=browser();
  widget.offer({checkpointId:early.id,name:'<test>',vector:[1,2]},'Import');
  assert.equal(storage.size,0);
  assert.match(widget.render(),/&lt;test>/);
  for(const [k,value] of Object.entries({Name:'<test>',Family:'MLP',Role:'Classifier',Parent:'',RAM:'4096'}))nodes['mr'+k]={value};
  click('save');assert.equal(storage.size,1);
  const [r]=JSON.parse([...storage.values()][0]);
  assert.equal(r.minimumMiB,4096);assert.equal(r.name,'<test>');assert.ok(!('vector' in r));
  click('remove');assert.equal([...storage.values()][0],'[]');
});
const settle=()=>new Promise(resolve=>setImmediate(resolve));
test('host actions bind revision, support a recommendation read, and isolate sessions',async()=>{
  let release;const calls=[];
  const answer={records:[{...model(early),name:'test-host',route:'trial',reports:[early.report]}],history:[],revision:6,selectedId:null,canRollback:false};
  const api=async(path,method,body)=>{
    calls.push({path,method,body});
    if(path.endsWith('/recommendation'))return {selectedId:early.id,name:'test-host',route:'trial',...early.report};
    if(method==='POST')return new Promise(resolve=>{release=resolve;});
    return answer;
  };
  const {widget,click,nodes,state}=browser({api});
  click('host');assert.equal(calls.length,0);
  click('refresh');await settle();assert.match(widget.render(),/test-host/);
  click('advice');await settle();assert.match(nodes.mrAdvice.textContent,/71 \/ 160/);
  click('select');await settle();
  assert.deepEqual({...calls.at(-1).body},{revision:6,confirmed:true,id:early.id});
  widget.offer({checkpointId:early.id,name:'draft'},'Import');
  assert.match(widget.render(),/host review is in progress/);
  assert.doesNotMatch(widget.render(),/Save on device/);
  state.token='next';widget.reset();release({...answer,message:'OLD SESSION'});await settle();
  click('host');assert.doesNotMatch(widget.render(),/OLD SESSION|test-host/);
  assert.equal(nodes.mrAdvice.textContent,'');
});
