/** Additive Pass 38 bridge. Intentionally never parses or rewrites Pass 33 index.html. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';

const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};
function reply(res,status,body,extra={}){
 const bytes=Buffer.isBuffer(body)?body:Buffer.from(body);
 res.writeHead(status,{...headers,...extra,'Content-Length':bytes.length});
 res.end(bytes);
}
function forbidden(res,msg='Forbidden'){
 reply(res,403,JSON.stringify({error:msg}),{'Content-Type':'application/json'});
}
function isLocalHost(value){
 return /^(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/.test(value||'');
}
function safeOrigin(req){
 const origin=req.headers.origin;
 if(!origin)return true;
 return origin===`http://${req.headers.host}` || origin===`https://${req.headers.host}`;
}

export async function handlePass38Bridge(req,res,url,config){
 const {pathname}=url;
 const workbench=['/workbench','/workbench/','/workbench/index.html'].includes(pathname);
 const bust=['/neural-bust','/neural-bust/','/neural-bust/index.html'].includes(pathname);
 const api=pathname.startsWith('/agent-api/');
 if(!workbench&&!bust&&!api)return false;
 if(!isLocalHost(req.headers.host)||!safeOrigin(req)){
  forbidden(res,'Local-only integration: loopback host and same-origin browser required');return true;
 }
 if(workbench||bust){
  if(!['GET','HEAD'].includes(req.method||'GET')){reply(res,405,'Method not allowed');return true;}
  const file=path.join(config.rootDir,'public',workbench?'workbench.html':'neural-bust.html');
  const bytes=await readFile(file);
  const extra={'Content-Type':'text/html; charset=utf-8','X-Frame-Options':workbench?'DENY':'SAMEORIGIN'};
  if(workbench)extra['Content-Security-Policy']="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-src 'self'; object-src 'none'; base-uri 'none'";
  reply(res,200,req.method==='HEAD'?Buffer.alloc(0):bytes,extra);
  return true;
 }
 // Do not allow URL-encoded paths or traversal to redirect the loopback proxy
 // outside of the MCP gateway's fixed /api/ namespace.
 if(/%2f|%5c|\\|\.\./i.test(pathname)||!/^\/agent-api\/[a-z0-9/_-]+$/i.test(pathname)){
  forbidden(res,'Invalid gateway endpoint');return true;
 }
 if(!['GET','POST'].includes(req.method||'')){
  reply(res,405,'Method not allowed');return true;
 }
 const port=config.mcpPort;
 if(!Number.isSafeInteger(port)||port<1||port>65535){reply(res,503,'MCP gateway port is not configured');return true;}
 const target=`http://127.0.0.1:${port}/api/${pathname.slice('/agent-api/'.length)}${url.search}`;
 try{
  let body;
  if(req.method==='POST'){
   const chunks=[];let size=0;
   for await(const chunk of req){size+=chunk.length;if(size>16000){reply(res,413,'Request too large');return true;}chunks.push(chunk);}
   body=Buffer.concat(chunks);
  }
  const outgoing={};
  for(const k of ['authorization','content-type','accept','x-jarvis-approval']){
   if(typeof req.headers[k]==='string')outgoing[k]=req.headers[k];
  }
  const response=await fetch(target,{method:req.method,headers:outgoing,body,redirect:'manual',signal:AbortSignal.timeout(pathname==='/agent-api/workflow-proposal'?75000:15000),cache:'no-store'});
  if(Number(response.headers.get('content-length'))>4*1024*1024){reply(res,502,'Gateway response too large');return true;}
  const responseBytes=Buffer.from(await response.arrayBuffer());
  if(responseBytes.length>4*1024*1024){reply(res,502,'Gateway response too large');return true;}
  const type=response.headers.get('content-type')||'application/json';
  reply(res,response.status,responseBytes,{'Content-Type':type});
 }catch(e){
  reply(res,503,JSON.stringify({error:'Local MCP gateway unavailable',detail:'Start the JARVIS integrated launcher'}),{'Content-Type':'application/json'});
 }
 return true;
}
