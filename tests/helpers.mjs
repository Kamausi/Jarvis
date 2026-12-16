import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
export async function temp(){return fs.mkdtemp(path.join(os.tmpdir(),'j-dl-'));}
export async function fixture(){
 const data=Buffer.alloc(512*1024); for(let i=0;i<data.length;i++)data[i]=i%251;
 const ctl={data,etag:'"v1"',mode:'range',delay:0,requests:[],failures:0,redirect:null};
 const server=http.createServer(async(req,res)=>{
  ctl.requests.push({range:req.headers.range,local:req.socket.remoteAddress,url:req.url});
  if(ctl.redirect){res.writeHead(302,{Location:ctl.redirect});res.end();return;}
  if(ctl.failures>0&&req.headers.range!=='bytes=0-0'){ctl.failures--;res.writeHead(503,{'Retry-After':'0'});res.end();return;}
  const delay=ctl.delays?.[req.socket.remoteAddress]??ctl.delay;if(delay)await new Promise(r=>setTimeout(r,delay));
  if(res.destroyed)return;
  const b=ctl.data,etag=ctl.etag?{ETag:ctl.etag}:{};
  if(ctl.mode==='single'||!req.headers.range){res.writeHead(200,{...etag,'Content-Length':b.length});res.end(b);return;}
  if(ctl.mode==='unknown'){res.writeHead(200,etag);res.write(b.subarray(0,100));res.end(b.subarray(100));return;}
  let m=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range);if(!m){res.writeHead(400);res.end();return;}
  let s=+m[1],e=Math.min(+m[2],b.length-1);
  if(b.length===0){res.writeHead(416,{'Content-Range':'bytes */0',...etag});res.end();return;}
  if(ctl.mode==='bad'&&s!==0){res.writeHead(206,{'Content-Range':`bytes ${s+1}-${e}/${b.length}`,...etag});res.end(b.subarray(s,e+1));return;}
  if(ctl.mode==='changed'&&req.headers.range!=='bytes=0-0')etag.ETag='"v2"';
  res.writeHead(206,{...etag,'Content-Range':`bytes ${s}-${e}/${b.length}`,'Content-Length':e-s+1});res.end(b.subarray(s,e+1));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const url=`http://127.0.0.1:${server.address().port}/asset.bin`;
 return {ctl,server,url,origin:new URL(url).origin,close:async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));}};
}
export async function waitFor(fn, predicate, ms=7000){let end=Date.now()+ms;while(Date.now()<end){const s=await fn();if(predicate(s))return s;await new Promise(r=>setTimeout(r,15));}throw Error('Timed out waiting for state');}
