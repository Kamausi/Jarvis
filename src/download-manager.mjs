/** Bounded, local-first download service inspired by Plexo's range/work-queue design.
 * No Electron dependency, no arbitrary code execution and no native egress claims.
 */
import fs from 'node:fs/promises';
import {createReadStream,constants as FS} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {DownloadError,fail,validateURL,guessName,safeName,integer} from './download-security.mjs';
import {openDownload,probe,boundedBody,contentRange,strongETag,throwAborted,abortError} from './download-http.mjs';
const ACTIVE=new Set(['probing','downloading','verifying']);
const MAX_CHUNK=8*1024*1024;
const sha=b=>createHash('sha256').update(b).digest('hex');
const sleep=(ms,signal)=>new Promise((resolve,reject)=>{let timer;const stop=()=>{clearTimeout(timer);reject(abortError());};signal?.addEventListener('abort',stop,{once:true});timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);if(signal?.aborted)stop();});
export function planChunks(size,chunkSize=MAX_CHUNK){integer(size,0,Number.MAX_SAFE_INTEGER);integer(chunkSize,1024,MAX_CHUNK);const r=[];for(let start=0;start<size;start+=chunkSize)r.push({start,end:Math.min(size-1,start+chunkSize-1),done:false,sha256:null});return r;}
async function privateDir(dir){await fs.mkdir(dir,{recursive:true,mode:0o700});const st=await fs.lstat(dir);if(st.isSymbolicLink()||!st.isDirectory())fail('unsafe_storage','Download storage must be a private real directory.');await fs.chmod(dir,0o700);}
async function atomic(file,data){const temp=file+'.'+randomUUID()+'.tmp';let h;try{h=await fs.open(temp,'wx',0o600);await h.writeFile(JSON.stringify(data,null,2)+'\n');await h.sync();await h.close();h=null;await fs.rename(temp,file);}finally{if(h)await h.close();await fs.rm(temp,{force:true});}}
export function hostNetworks(){const result=[{id:'default',name:'Current connection',address:null,metered:'unknown',binding:'system-route'}];let all;try{all=os.networkInterfaces();}catch{return result;}
 // Android/proot does not gain Android Network routing permissions from an IP address.
 const android=process.platform==='android'||!!process.env.ANDROID_ROOT||String(process.env.PREFIX||'').includes('com.termux');
 for(const[name,rows]of Object.entries(all)){for(const r of rows||[]){if(r.internal||r.family!=='IPv4')continue;result.push({id:sha(name+'|'+r.address).slice(0,16),name,address:r.address,metered:'unknown',binding:android?'unsupported-android':'source-address',selectable:!android});}}
 return result;
}
export class DownloadManager{
 constructor({root,allowedOrigins=[],maxFileBytes=16*1024**3,maxConcurrent=2,chunkSize=MAX_CHUNK,networks=hostNetworks,retryBaseMs=500}={}){
  if(!root)throw Error('Download root required');this.root=path.resolve(root);this.allowedOrigins=allowedOrigins;this.maxFileBytes=maxFileBytes;this.maxConcurrent=maxConcurrent;this.chunkSize=chunkSize;this.networksProvider=networks;this.retryBaseMs=retryBaseMs;
  this.jobs=new Map();this.active=new Map();this.actions=new Map();this.closed=false;this.ready=this.init();
 }
 async init(){await privateDir(this.root);const lock=path.join(this.root,'manager.lock');
  for(let attempt=0;attempt<2;attempt++){try{const h=await fs.open(lock,'wx',0o600);await h.writeFile(JSON.stringify({pid:process.pid}));await h.close();this.lock=lock;break;}catch(e){if(e.code!=='EEXIST')throw e;let old;try{old=JSON.parse(await fs.readFile(lock,'utf8'));}catch{fail('store_locked','Download lock is unreadable; inspect it before retrying.',409);}let alive=true;try{process.kill(old.pid,0);}catch(e2){if(e2.code==='ESRCH')alive=false;}if(alive)fail('store_locked','Another download manager is using this storage.',409);await fs.rm(lock);}}
  for(const dir of await fs.readdir(this.root,{withFileTypes:true})){if(!dir.isDirectory()||!/^u_[a-f0-9]{32}$/.test(dir.name))continue;
   const base=path.join(this.root,dir.name);await privateDir(base);await privateDir(path.join(base,'inbox'));
   for(const name of await fs.readdir(base)){if(!/^dl_[a-f0-9-]{36}\.json$/.test(name))continue;
    const file=path.join(base,name);try{const st=await fs.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.size>8*1024**2)continue;const j=JSON.parse(await fs.readFile(file,'utf8'));
     if(j.schema!==1||j.id+'.json'!==name||!Array.isArray(j.chunks)||j.chunks.length>100000||typeof j.uid!=='string'||this.userKey(j.uid)!==dir.name)continue;
     safeName(j.filename);validateURL(j.url,this.allowedOrigins);j._save=Promise.resolve();j._path=file;j._metrics={};j._sample={at:Date.now(),bytes:0,speed:0};j._sessionBytes=0;
     if(ACTIVE.has(j.status)||j.status==='queued'){j.status='paused';j.note='Recovered after restart. Resume to continue.';}
     this.jobs.set(j.id,j);await this.save(j);
    }catch{/* A malformed manifest never starts work or resolves arbitrary paths. */}}
  }
 }
 userKey(uid){return 'u_'+sha(uid).slice(0,32);}
 base(uid){return path.join(this.root,this.userKey(uid));}
 part(j){return path.join(this.base(j.uid),j.id+'.part');}
 networks(){return this.networksProvider();}
 async save(j){const data={};for(const[k,v]of Object.entries(j))if(!k.startsWith('_'))data[k]=v;const snapshot=structuredClone(data);j._save=(j._save||Promise.resolve()).catch(()=>{}).then(()=>atomic(j._path,snapshot));return j._save;}
 async exclusive(id,fn){const previous=this.actions.get(id)||Promise.resolve();const next=previous.catch(()=>{}).then(fn);this.actions.set(id,next);try{return await next;}finally{if(this.actions.get(id)===next)this.actions.delete(id);}}
 owned(uid,id){const j=this.jobs.get(id);if(!j||j.uid!==uid)fail('not_found','Download not found.',404);return j;}
 view(j){const now=Date.now(),sample=j._sample||{at:now,bytes:0,speed:0};if(now-sample.at>=300){sample.speed=(j._sessionBytes-sample.bytes)*1000/(now-sample.at);sample.at=now;sample.bytes=j._sessionBytes;j._sample=sample;}
  const live=this.active.has(j.id)&&j.status==='downloading',inflight=Object.values(j._metrics||{}).reduce((s,n)=>s+(n.inflight||0),0);const progress=live?j.completedBytes+inflight:j.completedBytes;
  const total=j.totalBytes,percent=total===null?null:total===0?(j.status==='completed'?100:0):Math.min(100,100*progress/total);
  return {id:j.id,filename:j.receipt?.filename||j.filename,sourceHost:new URL(j.url).hostname,status:j.status,mode:j.mode,resumable:j.resumable,note:j.note,error:j.error,
   totalBytes:total,completedBytes:j.completedBytes,receivedBytes:progress,percent,speedBytesPerSecond:live?Math.round(sample.speed):0,
   etaSeconds:live&&total!==null&&sample.speed>0?Math.ceil(Math.max(0,total-progress)/sample.speed):null,
   chunkDone:j.chunks.filter(c=>c.done).length,chunkCount:j.chunks.length,connections:j.connections,
   networks:j.networkIds.map(id=>({id,name:j.networkNames[id]||id,bytesReceived:j._metrics?.[id]?.bytes||0,binding:id==='default'?'system-route':'source-address'})),
   createdAt:j.createdAt,updatedAt:j.updatedAt,receipt:j.receipt||null};
 }
 async list(uid){await this.ready;return [...this.jobs.values()].filter(j=>j.uid===uid).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(j=>this.view(j));}
 async get(uid,id){await this.ready;return this.view(this.owned(uid,id));}
 async add(uid,body){await this.ready;return this.exclusive('add:'+uid,async()=>{
  if(this.closed)fail('unavailable','Download manager is closing.',503);
  if(body?.networkConsent!==true)fail('consent_required','Confirm data-use consent for the selected connections.',403);
  const url=validateURL(body.url,this.allowedOrigins),filename=body.filename?safeName(body.filename):guessName(url);
  const expected=body.expectedSha256?.toLowerCase()||null;if(expected&&!/^[0-9a-f]{64}$/.test(expected))fail('checksum_invalid','Expected SHA-256 must contain 64 hexadecimal characters.');
  const ids=body.networkIds??['default'];const inventory=this.networks();if(!Array.isArray(ids)||ids.length<1||ids.length>4||new Set(ids).size!==ids.length||ids.includes('default')&&ids.length>1)fail('network_invalid','Select current connection OR up to four explicit networks.');
  for(const id of ids){const n=inventory.find(n=>n.id===id);if(!n||n.selectable===false)fail('network_unavailable','A selected network is unavailable or unsupported.');}
  const connections=integer(body.connections,1,8,Math.min(4,Math.max(2,ids.length)));
  const key=body.idempotencyKey??randomUUID();if(typeof key!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(key))fail('invalid_request','Invalid request identifier.');
  const spec=sha(JSON.stringify({url:url.href,filename,ids,connections,expected}));
  const existing=[...this.jobs.values()].find(j=>j.uid===uid&&j.idempotencyKey===key);if(existing){if(existing.spec!==spec)fail('request_conflict','This request identifier was used for a different download.',409);return this.view(existing);}
  if([...this.jobs.values()].filter(j=>j.uid===uid).length>=250)fail('queue_full','Download history limit reached.',409);
  if([...this.jobs.values()].filter(j=>!['completed','cancelled'].includes(j.status)).length>=20)fail('queue_full','Finish or cancel an existing download before adding another.',409);
  await privateDir(this.base(uid));await privateDir(path.join(this.base(uid),'inbox'));
  const id='dl_'+randomUUID(),j={schema:1,id,uid,url:url.href,filename,expectedSha256:expected,idempotencyKey:key,spec,networkIds:ids,networkNames:Object.fromEntries(inventory.map(n=>[n.id,n.name])),connections,
   status:'queued',mode:null,resumable:false,totalBytes:null,completedBytes:0,chunks:[],etag:null,note:null,error:null,receipt:null,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),_path:path.join(this.base(uid),id+'.json'),_save:Promise.resolve(),_metrics:{},_sessionBytes:0,_sample:{at:Date.now(),bytes:0,speed:0}};
  this.jobs.set(id,j);await this.save(j);setImmediate(()=>this.pump());return this.view(j);
 });}
 pump(){if(this.closed)return;for(const j of this.jobs.values()){if(this.active.size>=this.maxConcurrent)break;if(j.status!=='queued'||this.active.has(j.id))continue;
  const control={controller:new AbortController(),wanted:null,promise:null};this.active.set(j.id,control);
  control.promise=this.execute(j,control).catch(()=>{}).finally(()=>{this.active.delete(j.id);if(!this.closed)this.pump();});
 }}
 options(j,control,network){return {signal:control.controller.signal,localAddress:network.address,allowedOrigins:this.allowedOrigins};}
 async execute(j,c){let handle;const signal=c.controller.signal;
  try{
   const inventory=this.networks(),networks=j.networkIds.map(id=>inventory.find(n=>n.id===id));if(networks.some(n=>!n||n.selectable===false))fail('network_unavailable','Selected network changed. Resume after restoring it.');
   j.status='probing';j.error=null;j.updatedAt=new Date().toISOString();j._metrics=Object.fromEntries(j.networkIds.map(id=>[id,{bytes:0,inflight:0}]));j._sessionBytes=0;j._sample={at:Date.now(),bytes:0,speed:0};await this.save(j);
   const meta=await probe(j.url,this.options(j,c,networks[0]));throwAborted(signal);
   if(meta.total!==null&&meta.total>this.maxFileBytes)fail('size_limit','This file exceeds the configured size limit.');
   const hadCompleted=j.completedBytes>0;
   if(hadCompleted&&j.resumable&&(meta.etag!==j.etag||meta.total!==j.totalBytes||!meta.ranges))fail('source_changed','The source changed. Existing chunks were kept; start a new download instead.');
   const segmented=meta.ranges&&!!meta.etag;
   if(!hadCompleted||!j.resumable){j.completedBytes=0;j.chunks=segmented?planChunks(meta.total,this.chunkSize):[];j.totalBytes=meta.total;j.etag=meta.etag;}
   j.mode=segmented?'segmented':'single';j.resumable=segmented;j.note=segmented?'Connections take new chunks as they finish.':meta.ranges?'Single stream: source has no strong version validator.':'Single stream: source does not provide safe byte ranges.';
   let free;try{const st=await fs.statfs(this.base(j.uid));free=st.bavail*st.bsize;}catch{free=null;}
   const remaining=(meta.total??this.maxFileBytes)-j.completedBytes;
   const reserved=[...this.jobs.values()].filter(x=>x.id!==j.id&&this.active.has(x.id)).reduce((sum,x)=>sum+Math.max(0,(x.totalBytes??this.maxFileBytes)-x.completedBytes),0);
   if(free!==null&&free<remaining+reserved+16*1024**2)fail('storage_full','Not enough free space for this download and the active queue.');
   try{const st=await fs.lstat(this.part(j));if(st.isSymbolicLink()||!st.isFile())fail('unsafe_storage','Invalid staging file.');handle=await fs.open(this.part(j),FS.O_RDWR|FS.O_NOFOLLOW);}
   catch(e){if(e.code==='ENOENT'){if(hadCompleted&&j.resumable)fail('staging_missing','Saved chunks are missing; start a new download.');handle=await fs.open(this.part(j),'wx+',0o600);}else throw e;}
   if(j.resumable&&hadCompleted){for(const chunk of j.chunks.filter(x=>x.done)){throwAborted(signal);const length=chunk.end-chunk.start+1,b=Buffer.alloc(length);const{bytesRead}=await handle.read(b,0,length,chunk.start);if(bytesRead!==length||sha(b)!==chunk.sha256)fail('staging_changed','A saved chunk failed verification. Start a new download.');}}
   else await handle.truncate(meta.total??0);
   j.status='downloading';await this.save(j);
   if(meta.total!==0){if(segmented)await this.segmented(j,c,handle,networks);else await this.single(j,c,handle,networks[0],meta);}
   throwAborted(signal);j.status='verifying';await handle.sync();await handle.close();handle=null;await this.save(j);
   const hash=createHash('sha256');for await(const b of createReadStream(this.part(j))){throwAborted(signal);hash.update(b);}const actual=hash.digest('hex');
   if(j.expectedSha256&&actual!==j.expectedSha256)fail('checksum_mismatch','SHA-256 does not match the expected file. The partial file was not published.');
   throwAborted(signal);
   const inbox=path.join(this.base(j.uid),'inbox');let finalName=j.filename;
   for(let n=0;n<10000;n++){finalName=n===0?j.filename:`${path.parse(j.filename).name.slice(0,110)} (${n})${path.extname(j.filename)}`;try{await fs.link(this.part(j),path.join(inbox,finalName));break;}catch(e){if(e.code==='EEXIST'&&n<9999)continue;throw e;}}
   await fs.unlink(this.part(j));j.status='completed';j.completedBytes=j.totalBytes??j.completedBytes;j.receipt={schema:'jarvis.download.receipt.v1',id:j.id,filename:finalName,bytes:j.completedBytes,sha256:actual,expectedChecksumMatched:j.expectedSha256?true:null,sourceHost:new URL(j.url).hostname,completedAt:new Date().toISOString(),mode:j.mode};j.error=null;
  }catch(e){
   c.controller.abort();
   if(c.wanted){j.status=c.wanted;j.error=null;}
   else{j.status=e instanceof DownloadError?'needs_attention':'failed';j.error={code:e instanceof DownloadError?e.code:'transfer_failed',message:e instanceof DownloadError?e.message:'Transfer failed. Check the connection and available storage, then retry.'};}
  }finally{if(handle)await handle.close().catch(()=>{});for(const n of Object.values(j._metrics))n.inflight=0;j.updatedAt=new Date().toISOString();await this.save(j);}
 }
 async segmented(j,c,handle,networks){
  const busy=new Set(),signal=c.controller.signal;let error=null;
  const worker=async network=>{
   while(!signal.aborted){const idx=j.chunks.findIndex((x,i)=>!x.done&&!busy.has(i));if(idx<0)return;busy.add(idx);const chunk=j.chunks[idx],length=chunk.end-chunk.start+1;let current=0;
    const met=j._metrics[network.id];
    try{
     let buffer;
     for(let attempt=0;attempt<3;attempt++){
      throwAborted(signal);current=0;
      try{const{response:r}=await openDownload(j.url,{...this.options(j,c,network),headers:{Range:`bytes=${chunk.start}-${chunk.end}`,'If-Range':j.etag}});
       if([429,500,502,503,504].includes(r.statusCode)){const retry=r.headers['retry-after'];r.destroy();const delay=/^\d+$/.test(retry||'')?Math.min(30000,+retry*1000):this.retryBaseMs*(2**attempt);if(attempt===2)fail('source_busy','The source is busy. Resume later.',503);await sleep(delay,signal);continue;}
       try{if(r.statusCode===200||strongETag(r.headers.etag)!==j.etag)fail('source_changed','The source version changed during download.');
        const cr=contentRange(r.headers['content-range']);if(r.statusCode!==206||!cr||cr.start!==chunk.start||cr.end!==chunk.end||cr.total!==j.totalBytes)fail('range_mismatch','A response did not match the requested byte range.');
        buffer=await boundedBody(r,length,{signal,onData:n=>{current+=n;met.bytes+=n;met.inflight+=n;j._sessionBytes+=n;}});if(buffer.length!==length)fail('incomplete_range','A range response ended early.',502);
       }finally{r.destroy();}
       break;
      }catch(e){met.inflight-=current;current=0;if(signal.aborted)throw abortError();if(e instanceof DownloadError&&!['request_timeout','incomplete_range'].includes(e.code)||attempt===2)throw e;await sleep(this.retryBaseMs*2**attempt,signal);}
     }
     if(!buffer)fail('transfer_failed','Chunk retries exhausted.');throwAborted(signal);
     let offset=0;while(offset<buffer.length){const{bytesWritten}=await handle.write(buffer,offset,buffer.length-offset,chunk.start+offset);if(!bytesWritten)throw Error('Zero-byte write');offset+=bytesWritten;}
     await handle.sync();chunk.sha256=sha(buffer);chunk.done=true;j.completedBytes+=buffer.length;met.inflight-=current;current=0;await this.save(j);
    }catch(e){met.inflight-=current;if(!error)error=e;c.controller.abort();return;}finally{busy.delete(idx);}
   }
  };
  await Promise.all(Array.from({length:Math.min(j.connections,Math.max(1,j.chunks.length))},(_,i)=>worker(networks[i%networks.length])));
  if(error)throw error;throwAborted(signal);
 }
 async single(j,c,handle,network,meta){const signal=c.controller.signal;await handle.truncate(0);j.completedBytes=0;const{response:r}=await openDownload(j.url,this.options(j,c,network));let total=0;const met=j._metrics[network.id];
  try{if(r.statusCode!==200)fail('source_http',`The single-stream source returned HTTP ${r.statusCode}.`,502);if(meta.etag&&strongETag(r.headers.etag)!==meta.etag)fail('source_changed','Source changed between inspection and transfer.');
   for await(const b of r){throwAborted(signal);if(total+b.length>this.maxFileBytes||meta.total!==null&&total+b.length>meta.total)fail('size_limit','The source exceeded its expected or configured size.');let off=0;while(off<b.length){const{bytesWritten}=await handle.write(b,off,b.length-off,total+off);if(!bytesWritten)throw Error('Zero write');off+=bytesWritten;}total+=b.length;met.bytes+=b.length;j._sessionBytes+=b.length;j.completedBytes=total;}
   if(meta.total!==null&&total!==meta.total)fail('incomplete_range','The source ended before the expected size.',502);j.totalBytes=total;
  }finally{r.destroy();}
 }
 async pause(uid,id){await this.ready;return this.exclusive(id,async()=>{const j=this.owned(uid,id);if(j.status==='completed'||j.status==='cancelled')fail('invalid_state','This download is already finished.',409);const c=this.active.get(id);if(c){c.wanted='paused';c.controller.abort();await c.promise;}else{j.status='paused';await this.save(j);}return this.view(j);});}
 async resume(uid,id){await this.ready;return this.exclusive(id,async()=>{if(this.closed)fail('unavailable','Download manager is closing.',503);const j=this.owned(uid,id);if(!['paused','failed','needs_attention'].includes(j.status))fail('invalid_state','Only paused or failed downloads can resume.',409);if(this.active.has(id))fail('invalid_state','Wait for the download to stop.',409);j.status='queued';j.error=null;await this.save(j);setImmediate(()=>this.pump());return this.view(j);});}
 async cancel(uid,id){await this.ready;return this.exclusive(id,async()=>{const j=this.owned(uid,id);if(j.status==='completed')fail('invalid_state','Completed files are not deleted by this control.',409);const c=this.active.get(id);if(c){c.wanted='cancelled';c.controller.abort();await c.promise;}j.status='cancelled';await fs.rm(this.part(j),{force:true});await this.save(j);return this.view(j);});}
 async filePath(uid,id){await this.ready;const j=this.owned(uid,id);if(j.status!=='completed'||!j.receipt)fail('not_ready','A verified completed file is not available.',409);safeName(j.receipt.filename);const file=path.join(this.base(uid),'inbox',j.receipt.filename);const st=await fs.lstat(file);if(st.isSymbolicLink()||!st.isFile()||st.size!==j.receipt.bytes)fail('file_changed','The completed file was changed or removed.',409);return file;}
 async close(){await this.ready;this.closed=true;await Promise.all([...this.active].map(([id,c])=>{c.wanted='paused';c.controller.abort();return c.promise;}));await Promise.all([...this.jobs.values()].map(j=>j._save));if(this.lock){await fs.rm(this.lock,{force:true});this.lock=null;}}
}
