import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import {DownloadError,fail,isPublicIPv4,validateURL} from './download-security.mjs';
export function abortError(){return new DownloadError('interrupted','Download interrupted.',409);}
export function throwAborted(signal){if(signal?.aborted)throw abortError();}
/** Resolve and validate before every request and redirect; pin that IP at connect time. */
export async function openDownload(value,{signal,headers={},localAddress=null,allowedOrigins=[],timeoutMs=15000}={}){
 let u=validateURL(value,allowedOrigins);
 for(let redirects=0;redirects<=5;redirects++){
  throwAborted(signal);
  const host=u.hostname,exempt=allowedOrigins.includes(u.origin);
  let addresses;
  try{addresses=net.isIP(host)===4?[{address:host,family:4}]:await dns.lookup(host,{all:true,family:4});}
  catch{fail('network_unavailable','The download host could not be resolved.',502);}
  if(!addresses.length||!exempt&&addresses.some(x=>!isPublicIPv4(x.address)))fail('url_blocked','The destination resolved to a private or unsupported address.');
  const ip=addresses[0].address;
  const response=await new Promise((resolve,reject)=>{
   const req=(u.protocol==='https:'?https:http).request(u,{
    method:'GET',agent:false,family:4,localAddress:localAddress||undefined,maxHeaderSize:16384,
    headers:{'User-Agent':'JARVIS-Downloads/30','Accept-Encoding':'identity',...headers},
    lookup:(_host,opts,cb)=>opts?.all?cb(null,[{address:ip,family:4}]):cb(null,ip,4)
   },resolve);
   const stop=()=>req.destroy(abortError());signal?.addEventListener('abort',stop,{once:true});
   req.setTimeout(timeoutMs,()=>req.destroy(new DownloadError('request_timeout','A network connection timed out.',504)));
   req.on('error',reject);req.on('close',()=>signal?.removeEventListener('abort',stop));
   if(signal?.aborted)stop();else req.end();
  });
  if([301,302,303,307,308].includes(response.statusCode)){
   const location=response.headers.location;response.destroy();
   if(!location||redirects===5)fail('redirect_limit','The source redirected too many times.');
   const target=validateURL(new URL(location,u).href,allowedOrigins);
   if(u.protocol==='https:'&&target.protocol!=='https:')fail('url_blocked','HTTPS downgrade blocked.');
   u=target;continue;
  }
  const enc=response.headers['content-encoding'];if(enc&&enc!=='identity'){response.destroy();fail('encoding_unsupported','The server returned compressed bytes; safe range assembly requires identity encoding.');}
  return {response,url:u};
 }
 fail('redirect_limit','Too many redirects.');
}
export async function boundedBody(response,limit,{signal,onData}={}){
 let size=0,parts=[];
 try{for await(const b of response){throwAborted(signal);size+=b.length;if(size>limit)fail('range_mismatch','The server sent more bytes than requested.');onData?.(b.length);parts.push(b);}return Buffer.concat(parts,size);}
 finally{if(!response.complete)response.destroy();}
}
export function contentRange(value){const m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(value||'');if(!m)return null;const [start,end,total]=m.slice(1).map(Number);return [start,end,total].every(Number.isSafeInteger)&&start<=end&&end<total?{start,end,total}:null;}
export function strongETag(value){return typeof value==='string'&&/^"[^\r\n]*"$/.test(value)?value:null;}
export async function probe(value,options){
 const {response:r,url}=await openDownload(value,{...options,headers:{Range:'bytes=0-0'}});
 try{
  if(r.statusCode===416&&r.headers['content-range']==='bytes */0')return{url:url.href,total:0,ranges:true,etag:strongETag(r.headers.etag)};
  if(r.statusCode===206){const cr=contentRange(r.headers['content-range']);if(!cr||cr.start!==0||cr.end!==0)fail('range_mismatch','The range probe returned an invalid Content-Range.');const b=await boundedBody(r,1,options);if(b.length!==1)fail('range_mismatch','The range probe was incomplete.');return{url:url.href,total:cr.total,ranges:true,etag:strongETag(r.headers.etag)};}
  if(r.statusCode===200){const h=r.headers['content-length'];const size=h!==undefined&&/^\d+$/.test(h)?Number(h):null;if(size!==null&&!Number.isSafeInteger(size))fail('size_limit','Source file is too large.');return{url:url.href,total:size,ranges:false,etag:strongETag(r.headers.etag)};}
  fail('source_http',`The source returned HTTP ${r.statusCode}.`,502);
 }finally{r.destroy();}
}
