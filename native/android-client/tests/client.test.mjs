import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {runInNewContext} from 'node:vm';
import {compose} from '../scripts/build.mjs';
const root=path.resolve(import.meta.dirname,'..'),dist=path.resolve(root,'../../dist');
const source=await readFile(path.join(root,'web/native-entry.js'),'utf8');

test('composition contains the current distribution with only packaged CSP and bootstrap additions',async t=>{
  const to=await mkdtemp(path.join(tmpdir(),'jarvis-native-test-'));
  t.after(()=>rm(to,{recursive:true,force:true})); await compose(dist,to,source);
  for(const n of ['index.html','browser-lab.html']){
    const original=await readFile(path.join(dist,n),'utf8'),packaged=await readFile(path.join(to,n),'utf8');
    assert.equal(packaged.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,'').replace('<script defer src="./jarvis-native-entry.js"></script>',''),original);
    assert.match(packaged,/frame-src 'none'/);assert.match(packaged,/connect-src 'self'/);
  }
  const paths=JSON.parse(await readFile(path.join(to,'jarvis-paths.json')));
  for(const required of ['/index.html','/browser-lab.html','/browser-lab.mjs','/jarvis-native-entry.js']) assert.ok(paths.includes(required));
  assert.deepEqual(await readFile(path.join(dist,'browser-lab.mjs')),await readFile(path.join(to,'browser-lab.mjs')));
});

test('only the top-level packaged Android dashboard gets the bounded bridge facade',async()=>{
  function evaluate(origin,pathname,platform,parent){
    const calls=[],win={dispatchEvent(){}};win.top=parent??win;
    win.Capacitor={getPlatform:()=>platform,Plugins:{JarvisDevice:new Proxy({},{get:(_,method)=>async arg=>{calls.push([method,arg]);}})}};
    runInNewContext(source,{window:win,location:{origin,pathname},CustomEvent:class{}});
    return {win,calls};
  }
  for(const args of [['https://example.test','/','android'],['https://localhost','/browser-lab.html','android'],
      ['https://localhost','/','web'],['https://localhost','/','android',{}],['https://localhost:3000','/','android']]){
    assert.equal(evaluate(...args).win.JARVISNative,undefined);
  }
  const good=evaluate('https://localhost','/index.html','android');
  assert.ok(Object.isFrozen(good.win.JARVISNative));
  assert.equal(good.win.JARVISNative.request,undefined);assert.equal(good.win.JARVISNative.exec,undefined);
  await good.win.JARVISNative.launchApp({packageName:'dev.example.player'});
  assert.equal(good.calls[0][1].packageName,'dev.example.player');
});

test('all device plugin entry points require the packaged dashboard and sensitive approvals re-check capability',async()=>{
  const kotlin=await readFile(path.join(root,'native/android/JarvisDevicePlugin.kt'),'utf8');
  const methods=[...kotlin.matchAll(/@PluginMethod\s+fun (\w+)\(call: PluginCall\)\s*\{([^\n]*\n[^\n]*)/g)];
  assert.ok(methods.length>=17);
  for(const [,method,body] of methods) assert.match(body,/fromDashboard\(call\)/,method);
  for(const label of ['item.name','item.uri','selected.second','selected.sorted()','allow.sorted()']) assert.ok(kotlin.includes(label),label);
  assert.match(kotlin,/fromDashboard\(call\) \|\| !requireCapability\(call, capability\)/);
  const activity=await readFile(path.join(root,'native/android/MainActivity.kt'),'utf8');
  for(const guard of ['uri.host == "localhost"','uri.port == -1','uri.encodedPath in paths','req.isForMainFrame','removeJavascriptInterface("androidBridge")','allowFileAccess = false','allowContentAccess = false','DisabledHttp::class.java','FixedAssetRoot::class.java']) assert.ok(activity.includes(guard),guard);
});
