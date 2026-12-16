import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import vm from 'node:vm';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {createJarvisServer} from '../src/server.js';
import {captureNote,openMemory} from '../src/memory-recall.mjs';
import {retrieveEpisode} from '../src/memory-episodes.mjs';

async function setup(t){
  const dataDir=await mkdtemp(path.join(tmpdir(),'jarvis-episodes-')),token='episode-tests';
  const config={rootDir:path.resolve(import.meta.dirname,'..'),dataDir,authMode:'development',devToken:token};
  const app=createJarvisServer({config});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{app.closeAllConnections();await new Promise(r=>app.close(r));await rm(dataDir,{recursive:true,force:true});});
  const prefix='http://127.0.0.1:'+app.address().port+'/api/memory/';
  async function api(route,body,auth=true){
    const res=await fetch(prefix+route,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
    return {status:res.status,value:await res.json()};
  }
  async function capture(text,project='Lab',supersedes){
    const res=await api('capture',{project,text,...(supersedes?{supersedes}:{})});assert.equal(res.status,201);return res.value.node_id;
  }
  async function annotate(id,entities,occurredAt,project='Lab',expectedRevision=0){
    return api('episodes/annotate',{project,sourceId:id,entities,occurredAt,expectedRevision});
  }
  async function remove(route){
    const res=await fetch(prefix+route,{method:'DELETE',headers:{Authorization:'Bearer '+token}});
    return res.status;
  }
  return {api,capture,annotate,config,remove};
}

test('query-time reconstruction orders originals by event time, can link different queries by entity, and limits context bytes',async t=>{
  const {api,capture,annotate,config}=await setup(t);
  const anchor=await capture('The launch anomaly appeared during the validation phase.'),
    before=await capture('冷却💡 was recorded at 17°C.'),after=await capture('The fan was replaced after inspection.'),
    distant=await capture('A previous engineer built the bench.'),alien=await capture('Secret recipe for the receiver.','Private');
  const time=d=>'2025-03-'+d+'T12:00:00.000Z';
  for(const [id,d] of [[anchor,'03'],[before,'02'],[after,'04'],[distant,'15']]){
    assert.equal((await annotate(id,id===anchor?['Receiver','bench launch']:['Receiver'],time(d))).status,200);
  }
  assert.equal((await annotate(alien,['receiver'],time('03'),'Private')).status,200);
  assert.equal((await annotate(anchor,['conflicting stale tab'],time('03'))).status,409);
  const request={project:'Lab',query:'launch anomaly',windowHours:48},result=await api('episodes/retrieve',request);
  const flat=await api('recall',{project:'Lab',query:'launch anomaly'});
  assert.deepEqual(flat.value.memories.map(n=>n.node_id),[anchor]);
  assert.equal(result.status,200);const value=result.value;
  assert.deepEqual(value.items.map(i=>i.sourceId),[before,anchor,after]);assert.equal(value.episodeId,anchor);
  assert.deepEqual(value.anchor.entities,['bench launch','receiver']);
  const byLabel=await api('episodes/retrieve',{project:'Lab',query:'bench launch'});
  assert.equal(byLabel.value.episodeId,anchor);
  assert.equal(value.items[0].text,'冷却💡 was recorded at 17°C.');
  assert.deepEqual(value.items[0].links,['shared entity']);
  assert.equal(value.items[0].occurredAt,time('02'));assert.ok(value.items[0].recordedAt>time('04'));
  assert.ok(value.items[0].ageSeconds>0);assert.ok(Number.isFinite(Date.parse(value.checkedAt)));
  assert.equal(Buffer.byteLength(JSON.stringify(value.items)),value.usedBytes);assert.equal(value.verified,true);
  const direct=retrieveEpisode(config,'local-dev',{project:'Lab',episodeId:anchor,windowHours:48,maxItems:1});
  assert.deepEqual(direct.items.map(i=>i.sourceId),[anchor]);assert.equal(direct.omitted,2);
  const one=await api('episodes/retrieve',{...request,maxBytes:direct.usedBytes});
  assert.equal(one.value.items.length,1);assert.ok(one.value.usedBytes<=direct.usedBytes);
  const tiny=await api('episodes/retrieve',{...request,maxBytes:2});
  assert.equal(tiny.value.verified,false);assert.equal(tiny.value.usedBytes,2);assert.equal(tiny.value.omitted,3);
  assert.equal((await api('episodes/retrieve',{project:'Lab',episodeId:anchor,maxBytes:1})).status,400);
  assert.equal((await api('episodes/retrieve',{project:'Lab',query:'no-such-lexeme'})).value.verified,false);
});

test('only live sources in the current owner and project can appear or be edited; revisions, revocation and redactions update future retrieval',async t=>{
  const {api,capture,config,annotate}=await setup(t);
  const anchor=await capture('Checkpoint at alpha.'),old=await capture('Use the old antenna for alpha.');
  const query=()=>api('episodes/retrieve',{project:'Lab',episodeId:anchor});
  assert.ok((await query()).value.items.some(i=>i.sourceId===old));
  const newId=await capture('Use the new antenna for alpha.','Lab',old);
  assert.ok(!(await query()).value.items.some(i=>i.sourceId===old));
  assert.equal((await api('episodes/retrieve',{project:'Lab',episodeId:old})).status,404);
  assert.ok((await query()).value.items.some(i=>i.sourceId===newId));
  assert.equal((await api('episodes/retrieve',{project:'Other',episodeId:anchor})).status,404);
  assert.equal((await api('episodes/annotate',{project:'Other',sourceId:anchor,expectedRevision:0,entities:[]})).status,404);
  assert.equal((await api('episodes/revoke',{project:'Other',sourceId:anchor})).status,404);
  assert.throws(()=>retrieveEpisode(config,'owner-2',{project:'Lab',episodeId:anchor}),e=>e.status===404);
  const peer=openMemory(config.dataDir,'owner-2');let privateId;
  try{privateId=captureNote(peer,{project:'Lab',text:'Private second account checkpoint.'}).node_id;}finally{peer.close();}
  assert.equal((await api('episodes/retrieve',{project:'Lab',episodeId:privateId})).status,404);
  assert.equal((await api('episodes/retrieve',{project:'Lab',episodeId:anchor},false)).status,401);
  assert.equal((await api('episodes/retrieve',{project:'Lab',episodeId:anchor,uid:'owner-2'})).status,400);
  assert.equal((await annotate(newId,['restricted'],'2025-12-02T08:00:00.000Z')).status,200);
  assert.equal((await api('episodes/revoke',{project:'Lab',sourceId:newId})).status,200);
  assert.equal((await api('episodes/revoke',{project:'Lab',sourceId:newId})).status,200);
  assert.equal((await api('episodes/retrieve',{project:'Lab',episodeId:newId})).status,404);
  assert.ok(!(await query()).value.items.some(i=>i.sourceId===newId));
  assert.equal((await annotate(newId,[],null)).status,404);
  assert.ok((await api('recall',{project:'Lab',query:'antenna'})).value.memories.some(i=>i.node_id===newId));
  assert.equal((await api('redact',{project:'Lab',source:anchor})).status,200);assert.equal((await query()).status,404);
});

test('withdrawing the approved original removes derived quotes and links from the timeline',async t=>{
  const {api,capture,config,remove}=await setup(t),anchor=await capture('Worklog opened.');
  const proposed=await api('proposals',{project_scope:'Lab',operation:'write',topic:'inspection source',statement:'Inspected the lens.',source_type:'external_report',source_id:'visit/123',external_evidence:'Inspected the lens.'});
  assert.equal(proposed.status,201);
  const accepted=await api('proposals/'+proposed.value.id,{project_scope:'Lab',decision:'confirm',confirmation:'Inspected the lens.'});
  assert.equal(accepted.status,200);const sourceId=accepted.value.node_id;
  const get=()=>retrieveEpisode(config,'local-dev',{project:'Lab',episodeId:anchor});
  assert.ok(get().items.some(x=>x.sourceId===sourceId&&x.originId==='visit/123'));
  assert.equal(await remove('proposals/'+proposed.value.id+'?project=Lab'),200);
  assert.ok(!get().items.some(x=>x.sourceId===sourceId));
  assert.throws(()=>retrieveEpisode(config,'local-dev',{project:'Lab',episodeId:sourceId}),e=>e.status===404);
});

test('the Memory page handlers reconstruct against the host, escape quotes, update labels, revoke, and drop stale sessions',async t=>{
  const {api,capture}=await setup(t),raw='<review> snow & water';
  await capture(raw);
  const page=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const source=page.slice(page.indexOf('function renderEpisode(){'),page.indexOf('function renderMemoryResults(){'));
  const ui={},events={},fields={recallForm:{reportValidity:()=>true},recallProject:{value:'Lab'},
    recallQuery:{value:'snow'},episodeEntities:{value:'Station, Weather'},episodeTime:{value:''},episodeOutput:{scrollIntoView(){}}};
  const ctx=vm.createContext({ui,state:{page:'memory',connected:true},memoryEpoch:1,memoryEpisode:null,episodeRequest:0,
    window:{confirm:()=>true},document:{addEventListener:(key,handler)=>{events[key]=handler;}},
    $:id=>fields[id],render:()=>{ui.html=vm.runInContext('renderEpisode()',ctx);},tell:message=>{ui.message=message;},
    api:async(route,method,body)=>{assert.equal(method,'POST');const res=await api(route.slice('/api/memory/'.length),body);
      if(res.status!==200)throw Error(res.value.message);return res.value;}});
  vm.runInContext(page.split('\n').find(line=>line.startsWith('const html=x=>')),ctx);
  vm.runInContext(source,ctx);
  const button=kind=>({target:{closest:()=>({hasAttribute:k=>k===kind,dataset:{}})}});
  await events.click(button('data-episode-search'));
  assert.match(ui.html,/&lt;review&gt; snow &amp; water/);assert.doesNotMatch(ui.html,/<review>/);
  await events.submit({target:{id:'episodeLabelsForm'},preventDefault(){}});
  assert.match(ui.html,/station, weather/);
  await events.click(button('data-episode-revoke'));assert.equal(ctx.memoryEpisode,null);
  await events.click(button('data-episode-search'));assert.match(ui.html,/No current evidence/);
  let release;ctx.api=()=>new Promise(resolve=>{release=resolve;});
  const late=events.click(button('data-episode-search'));ctx.memoryEpoch++;
  release({episodeId:'stale-owner',items:[]});await late;assert.equal(ctx.memoryEpisode,null);
});

test('excluding a full page of ordinary search hits still finds the next live source',async t=>{
  const {api,capture}=await setup(t),keep=await capture('Coldstore yeast census.');
  for(let i=0;i<10;i++){
    const excluded=await capture('Coldstore yeast census.');
    await api('episodes/revoke',{project:'Lab',sourceId:excluded});
  }
  const found=await api('episodes/retrieve',{project:'Lab',query:'coldstore yeast'});
  assert.equal(found.status,200);assert.equal(found.value.episodeId,keep);
  assert.deepEqual(found.value.items.map(e=>e.sourceId),[keep]);
});
