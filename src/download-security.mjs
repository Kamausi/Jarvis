/** JARVIS-owned download policy. No credentials, private destinations or shell commands. */
import net from 'node:net';
import path from 'node:path';
export class DownloadError extends Error {
  constructor(code,message,status=400){super(message);this.code=code;this.status=status;}
}
export const fail=(code,message,status=400)=>{throw new DownloadError(code,message,status);};
export function isPublicIPv4(address){
  if(net.isIP(address)!==4)return false;
  const [a,b,c]=address.split('.').map(Number);
  return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&(b===168||b===0||b===2)||a===100&&b>=64&&b<=127||a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113);
}
export function validateURL(value,allowedOrigins=[]){
  if(typeof value!=='string'||value.length>4096)fail('url_blocked','Enter a valid HTTPS download URL.');
  let u;try{u=new URL(value);}catch{fail('url_blocked','Enter a valid HTTPS download URL.');}
  const fixture=allowedOrigins.includes(u.origin); // Constructor-only test/embedding policy; never accepted from the browser.
  if(u.username||u.password||!(u.protocol==='https:'||(fixture&&u.protocol==='http:')))fail('url_blocked','HTTPS is required and URL credentials are not allowed.');
  const host=u.hostname.replace(/^\[|\]$/g,'');
  if(!fixture&&(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||net.isIP(host)&&!isPublicIPv4(host)))fail('url_blocked','Private, local and unsupported address destinations are blocked.');
  if(!u.hostname||u.port&&(+u.port<1||+u.port>65535))fail('url_blocked','Invalid destination.');
  u.hash='';return u;
}
export function safeName(value){
  if(typeof value!=='string'||!value.trim()||value.length>150||path.basename(value)!==value||/[\\/\x00-\x1f\x7f<>:"|?*]/.test(value)||/[ .]$/.test(value)||value.startsWith('.')||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value))fail('filename_invalid','Choose a plain filename without paths or reserved characters.');
  return value;
}
export function guessName(u){let s;try{s=decodeURIComponent(u.pathname.split('/').at(-1));return safeName(s);}catch{return 'download.bin';}}
export function integer(value,min,max,fallback){if(value===undefined)return fallback;if(!Number.isSafeInteger(value)||value<min||value>max)fail('invalid_request',`Value must be an integer between ${min} and ${max}.`);return value;}
export function isLoopback(remote){return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(remote);}
export function assertOwnerRequest(req,user,mutating=false){
  if(user?.mode!=='development'||user?.uid!=='local-dev'||!isLoopback(req.socket?.remoteAddress))fail('owner_required','Downloads are available only to the authenticated local owner.',403);
  if(req.headers['sec-fetch-site']==='cross-site')fail('origin_blocked','Cross-site download requests are blocked.',403);
  const origin=req.headers.origin;
  if(origin){let o;try{o=new URL(origin);}catch{fail('origin_blocked','Untrusted request origin.',403);}
    const h=String(req.headers.host||'');
    if(o.host!==h||!['http:','https:'].includes(o.protocol)||!['127.0.0.1','localhost','[::1]'].includes(o.hostname))fail('origin_blocked','Use the same-origin local JARVIS interface.',403);
  }
  if(mutating&&!String(req.headers['content-type']||'').startsWith('application/json'))fail('invalid_content_type','JSON is required.',415);
}
