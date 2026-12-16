import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createJarvisServer} from '../src/server.js';

test('English OCR reads a selected document frame through the authenticated JARVIS API',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'jarvis-frame-'));
 const token='perception-test-token',app=createJarvisServer({config:{dataDir:dir,authMode:'development',devToken:token}});
 await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(r=>app.close(r));await rm(dir,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+app.address().port+'/api/perception/';
 const auth={Authorization:'Bearer '+token};
 const headers={...auth,'Content-Type':'application/octet-stream','X-Frame-Width':'450','X-Frame-Height':'84','X-Frame-Revision':'23'};
 assert.equal((await fetch(origin+'status')).status,401);
 assert.equal((await fetch(origin+'read-text',{method:'POST',headers:{...headers,Authorization:''},body:'x'})).status,401);
 assert.equal((await fetch(origin+'read-text',{method:'POST',headers,body:'short'})).status,400);
 const pixels=gunzipSync(await readFile(new URL('./fixtures/ocr-ready.gray.gz',import.meta.url)));
 const status=await (await fetch(origin+'status',{headers:auth})).json();
 const response=await fetch(origin+'read-text',{method:'POST',headers,body:pixels});
 if(!status.available){assert.equal(response.status,503);t.diagnostic('This host lacks an English Tesseract installation.');return;}
 assert.equal(response.status,200);
 const data=await response.json();
 assert.equal(data.revision,'23');assert.match(data.text,/BUILD READY 47/);
});

test('a later observation or edited goal discards a pending OCR response',async()=>{
 const source=await readFile(new URL('../index.html',import.meta.url),'utf8');
 const chunk=source.slice(source.indexOf('function createFrameReview()'),source.indexOf('async function opsCaptureScreen()'));
 const events={};let release;
 const ctx=vm.createContext({Uint8Array,AbortController,document:{addEventListener(name,cb){events[name]=cb;},querySelector(){return null;}},
   state:{connected:true,token:'test',page:'other'},ops:{}, fetch:()=>new Promise(r=>release=r)});
 vm.runInContext(chunk,ctx);
 const setup="frameReview.frame={width:1,height:1,pixels:new Uint8Array([0]),source:'frame 1'};";
 for(const change of ['beginFrameSelection()', 'goal','clearFrameReview()']){
  vm.runInContext(setup+'frameReview.loading=false;',ctx);
  const rev=vm.runInContext('frameReview.revision',ctx);
  const pending=vm.runInContext('readCurrentFrame()',ctx);
  if(change==='goal')events.input({target:{id:'frameGoal',value:'A different goal'}});
  else vm.runInContext(change,ctx);
  release({ok:true,json:async()=>({revision:String(rev),text:'stale result'})});await pending;
  assert.equal(vm.runInContext('frameReview.readRevision',ctx),null);
  assert.equal(vm.runInContext('frameReview.text',ctx),'');
 }
});

test('file picker checks declared still-image dimensions before decoding',async()=>{
 const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
 const from=html.indexOf('function frameImageSize('),to=html.indexOf('async function openReviewImage',from);
 const read=vm.runInNewContext('('+html.slice(from,to).trim()+')');
 const png=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(13,8);png.write('IHDR',12);png.writeUInt32BE(256,16);png.writeUInt32BE(512,20);
 assert.deepEqual(Array.from(read(png,'image/png')),[256,512]);
 const jpeg=Buffer.from([255,216,255,224,0,4,0,0,255,192,0,8,8,2,0,1,0,1]);
 assert.deepEqual(Array.from(read(jpeg,'image/jpeg')),[256,512]);
 const webp=Buffer.alloc(30);webp.write('RIFF');webp.write('WEBPVP8X',8);webp[24]=255;webp[27]=255;webp[28]=1;
 assert.deepEqual(Array.from(read(webp,'image/webp')),[256,512]);
 webp[20]=2;assert.throws(()=>read(webp,'image/webp'));
 assert.throws(()=>read(jpeg.subarray(0,11),'image/jpeg'));
 assert.throws(()=>read(png,'image/jpeg'));
});
