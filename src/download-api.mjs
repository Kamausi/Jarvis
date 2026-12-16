import path from 'node:path';
import fs from 'node:fs/promises';
import {constants as FS} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import {DownloadManager} from './download-manager.mjs';
import {assertOwnerRequest,DownloadError,fail} from './download-security.mjs';
const stores=new Map();
export async function shutdownDownloads(root=null){for(const[k,m]of stores){if(root===null||k===root){await m.close();stores.delete(k);}}}
function manager(config){const root=path.join(config.dataDir,'downloads');if(!stores.has(root)){const m=new DownloadManager({root});m.ready.catch(()=>{});stores.set(root,m);}return stores.get(root);}
function json(res,status,data){const body=JSON.stringify(data)+'\n';res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Length':Buffer.byteLength(body)});res.end(body);}
async function readBody(req){let size=0,parts=[];for await(const chunk of req){size+=chunk.length;if(size>16384)fail('request_too_large','Download requests are limited to 16 KiB.',413);parts.push(chunk);}let data;try{data=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{fail('invalid_json','Invalid download request JSON.');}if(!data||typeof data!=='object'||Array.isArray(data))fail('invalid_request','Expected a JSON object.');return data;}
/** Called by server AFTER its existing authenticate(req, config). */
export async function handleDownloads(req,res,url,user,config,providedManager=null){
 if(url.pathname!=='/api/downloads'&&!url.pathname.startsWith('/api/downloads/'))return false;
 try{
  assertOwnerRequest(req,user,req.method!=='GET');const m=providedManager||manager(config);await m.ready;
  if(req.method==='GET'&&url.pathname==='/api/downloads'){json(res,200,{schema:'jarvis.downloads.v1',jobs:await m.list(user.uid),capabilities:{maxChunkBytes:8*1024*1024,maxConnections:8,maxConcurrent:m.maxConcurrent,maxFileBytes:m.maxFileBytes,sourceAddressBinding:true,interfacePinning:false,androidDualNetwork:false,transport:'node-ipv4',torrent:false},storage:{location:path.join(m.base(user.uid),'inbox'),localOnly:true},host:{platform:process.platform},networkNote:'Source-address binding is not proof of independent internet paths. Android Wi-Fi + cellular aggregation is not enabled.'});return true;}
  if(req.method==='GET'&&url.pathname==='/api/downloads/networks'){json(res,200,{networks:m.networks(),meteredDetection:'unavailable',note:'Only adapters visible to the API host are listed. Source binding does not override the OS route.'});return true;}
  if(req.method==='POST'&&url.pathname==='/api/downloads'){const b=await readBody(req);json(res,202,{job:await m.add(user.uid,b)});return true;}
  const match=/^\/api\/downloads\/(dl_[0-9a-f-]{36})(?:\/(pause|resume|cancel|receipt|file))?$/.exec(url.pathname);
  if(!match)fail('not_found','Download route not found.',404);const[,id,action]=match;
  if(req.method==='GET'&&!action){json(res,200,{job:await m.get(user.uid,id)});return true;}
  if(req.method==='GET'&&action==='receipt'){const job=await m.get(user.uid,id);if(!job.receipt)fail('not_ready','This file has no completion receipt yet.',409);json(res,200,job.receipt);return true;}
  if(req.method==='GET'&&action==='file'){
   const file=await m.filePath(user.uid,id),job=await m.get(user.uid,id),h=await fs.open(file,FS.O_RDONLY|FS.O_NOFOLLOW);
   const st=await h.stat();if(!st.isFile()||st.size!==job.receipt.bytes){await h.close();fail('file_changed','The completed file changed.',409);}
   res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(job.receipt.filename)}`,'Content-Length':st.size,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   await pipeline(h.createReadStream(),res);return true;
  }
  if(req.method==='POST'&&['pause','resume','cancel'].includes(action)){const b=await readBody(req);if(action==='cancel'&&b.confirm!==true)fail('consent_required','Confirm cancellation before deleting the unfinished staging file.',403);json(res,200,{job:await m[action](user.uid,id)});return true;}
  fail('method_not_allowed','Download method not allowed.',405);
 }catch(e){if(res.headersSent){res.destroy();return true;}const known=e instanceof DownloadError;json(res,known?e.status:500,{error:known?e.code:'download_error',message:known?e.message:'Download service could not complete the request.'});return true;}
}
