// OAuth grants are ephemeral, per API instance, user and operation. No refresh tokens.
import {createHash,randomBytes} from 'node:crypto';

const providers=new WeakMap(),sessions=new WeakMap();
const callback='/api/chat/google/callback';
const scopes={calendar:'https://www.googleapis.com/auth/calendar.events.readonly',
  mail:'https://www.googleapis.com/auth/gmail.metadata'};
const label=kind=>kind==='calendar'?'Google Calendar':'Gmail';
const rand=()=>randomBytes(32).toString('base64url');
const checksum=value=>createHash('sha256').update(value).digest('base64url');
const key=(uid,kind)=>JSON.stringify([uid,kind]);
const valid=(uid,kind)=>typeof uid==='string'&&uid.length>0&&uid.length<=256&&Object.hasOwn(scopes,kind);
const lifetime=300_000,limit=256;

export function googleConfig(env=process.env,{fetch=globalThis.fetch,now=Date.now}={}) {
  const clientId=env.JARVIS_GOOGLE_CLIENT_ID,secret=env.JARVIS_GOOGLE_CLIENT_SECRET;
  const address=env.JARVIS_GOOGLE_REDIRECT_URI,zone=env.JARVIS_GOOGLE_TIME_ZONE||'America/Toronto';
  const disabled=Object.freeze({enabled:false});
  if(![clientId,secret,address].every(v=>typeof v==='string'&&v.length>0&&v.length<=2048&&!/\s/.test(v)))return disabled;
  let redirect,local;
  try{
    redirect=new URL(address);
    const loopback=['localhost','127.0.0.1','[::1]'].includes(redirect.hostname);
    if((redirect.protocol!=='https:'&&!(loopback&&redirect.protocol==='http:'))||
      address!==redirect.origin+callback)return disabled;
    local=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
  }catch{return disabled;}
  const publicPart=Object.freeze({enabled:true,timeZone:zone});
  providers.set(publicPart,{clientId,secret,redirect,zone,local,fetch,now});
  return publicPart;
}

function forget(entries,id){
  clearTimeout(entries.get(id)?.timer);
  entries.delete(id);
}
function vault(config,p){
  if(!sessions.has(config))sessions.set(config,new Map());
  const entries=sessions.get(config);
  for(const [k,v] of entries)if(v.until<=p.now())forget(entries,k);
  return entries;
}
function keep(entries,id,item,p,ms){
  forget(entries,id);
  item.until=p.now()+ms;
  entries.set(id,item);
  item.timer=setTimeout(()=>{if(entries.get(id)===item)entries.delete(id);},ms);
  item.timer.unref();
  return item;
}
function offer(entries,id,p,kind){
  if(!entries.has(id)&&entries.size>=limit)return {text:'The connection limit has been reached. Try again later.'};
  const nonce=rand(),verifier=rand();
  keep(entries,id,{stage:'pending',kind,nonce,verifier},p,lifetime);
  const params=new URLSearchParams({client_id:p.clientId,redirect_uri:p.redirect.href,response_type:'code',
    scope:scopes[kind],access_type:'online',prompt:'select_account',state:nonce,
    code_challenge:checksum(verifier),code_challenge_method:'S256'});
  return {auth:{kind,url:'https://accounts.google.com/o/oauth2/v2/auth?'+params}};
}
async function exchange(p,url,opts,signal){
  const timeout=AbortSignal.timeout(10_000);
  const response=await p.fetch(url,{...opts,redirect:'error',credentials:'omit',cache:'no-store',
    signal:signal?AbortSignal.any([signal,timeout]):timeout});
  if(!response.ok){await response.body?.cancel();return {status:response.status};}
  const reader=response.body.getReader(),parts=[];let n=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done)break;
      n+=value.length;
      if(n>65536)throw Error('Response too large');
      parts.push(Buffer.from(value));
    }
    return {status:response.status,data:JSON.parse(Buffer.concat(parts).toString('utf8'))};
  }finally{await reader.cancel().catch(()=>{});}
}
async function revoke(p,token){
  try{
    const r=await p.fetch('https://oauth2.googleapis.com/revoke',{method:'POST',
      body:new URLSearchParams({token}),redirect:'error',credentials:'omit',signal:AbortSignal.timeout(6000)});
    await r.body?.cancel();return r.status===200;
  }catch{return false;}
}

// Resolve each local midnight separately. A civil day may have 23 or 25 hours.
function dayNumber(p,ms){
  const date=Object.fromEntries(p.local.formatToParts(ms).map(v=>[v.type,Number(v.value)]));
  return Date.UTC(date.year,date.month-1,date.day);
}
function midnight(p,day){
  let lo=day-86400000,hi=day+86400000;
  while(hi-lo>1000){
    const t=Math.floor((lo+hi)/2000)*1000;
    if(dayNumber(p,t)<day)lo=t;else hi=t;
  }
  return new Date(hi).toISOString();
}
function calendarText(p,data,day,target){
  if(!Array.isArray(data?.items))throw Error('Unknown calendar response');
  const date=new Date(target).toISOString().slice(0,10);
  const when=day+' ('+date+', '+p.zone+')';
  if(!data.items.length&&!data.nextPageToken)return 'No events on your primary calendar for '+when+'.';
  const clock=new Intl.DateTimeFormat('en-CA',{timeZone:p.zone,hour:'numeric',minute:'2-digit'});
  const lines=data.items.slice(0,10).map(event=>{
    const start=event?.start;
    let time='All day';
    if(start?.dateTime){
      const t=Date.parse(start.dateTime);
      if(!Number.isFinite(t))throw Error('Invalid start');
      time=dayNumber(p,t)<target?'Continues from an earlier day':clock.format(t);
    }else if(typeof start?.date!=='string')throw Error('Missing start');
    // Event names are untrusted display text. Discard markup delimiters and control codes.
    const title=String(event.summary??'').replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069<>]/gu,' ')
      .replace(/\s+/gu,' ').trim().slice(0,100)||'Untitled event';
    return '• '+time+' — “'+title+'”';
  });
  if(data.nextPageToken||data.items.length>10)lines.push('More events are available in Google Calendar.');
  return 'Your primary calendar for '+when+'\n'+lines.join('\n');
}

export async function readGoogle({config,uid,kind,day='today',signal}){
  if(!valid(uid,kind))return {text:'This Google request is unavailable.'};
  if(kind==='calendar'&&!['today','tomorrow'].includes(day))return {text:'I can check your calendar for today or tomorrow.'};
  signal?.throwIfAborted();
  const p=providers.get(config?.google);
  if(!p)return {text:label(kind)+' is unavailable. Google sign-in has not been configured on this JARVIS host.'};
  const entries=vault(config,p),id=key(uid,kind),current=entries.get(id);
  if(current?.stage!=='ready')return offer(entries,id,p,kind);
  const failure={text:'I could not check '+label(kind)+'. Please try again later.'};
  try{
    let endpoint='https://gmail.googleapis.com/gmail/v1/users/me/labels/INBOX?fields=messagesUnread',target;
    if(kind==='calendar'){
      target=dayNumber(p,p.now())+(day==='tomorrow'?86400000:0);
      endpoint='https://www.googleapis.com/calendar/v3/calendars/primary/events?'+new URLSearchParams({
        timeMin:midnight(p,target),timeMax:midnight(p,target+86400000),timeZone:p.zone,
        fields:'nextPageToken,items(start(date,dateTime),summary)',maxResults:'10',singleEvents:'true',orderBy:'startTime'});
    }
    const {status,data}=await exchange(p,endpoint,{headers:{Authorization:'Bearer '+current.token}},signal);
    signal?.throwIfAborted();
    if(entries.get(id)!==current||current.until<=p.now())return failure;
    if(status===401)return offer(entries,id,p,kind);
    if(status!==200)return failure;
    if(kind==='calendar')return {text:calendarText(p,data,day,target)};
    const n=data?.messagesUnread;
    if(!Number.isSafeInteger(n)||n<0)return failure;
    return {text:'Your Gmail inbox has '+n+' unread '+(n===1?'message.':'messages.')};
  }catch{signal?.throwIfAborted();return failure;}
}

function cookieName(p,kind){return (p.redirect.protocol==='https:'?'__Host-':'')+'jarvis-google-'+kind;}
function setBinding(res,p,kind,value){
  res.setHeader('Set-Cookie',cookieName(p,kind)+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+
    (value?'300':'0')+(p.redirect.protocol==='https:'?'; Secure':''));
}
function bound(req,p,entry){
  const prefix=cookieName(p,entry.kind)+'=';
  const pairs=(req.headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(prefix));
  return pairs.length===1&&entry.binding===checksum(pairs[0].slice(prefix.length));
}
function finish(res,ok){
  res.writeHead(ok?200:400,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY',
    'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});
  res.end(ok?'Google connected. Return to JARVIS to see your answer.':'Google sign-in did not finish. Return to JARVIS and try again.');
}
async function complete(req,res,p,entries,params){
  const nonce=params.get('state');
  if(!nonce||params.getAll('state').length!==1)return finish(res,false);
  const pair=[...entries].find(([,v])=>v.stage==='pending'&&nonce===v.nonce);
  if(!pair||!bound(req,p,pair[1]))return finish(res,false);
  const [id,entry]=pair;
  entry.stage='exchanging';
  setBinding(res,p,entry.kind,'');
  const code=params.get('code');
  try{
    if(params.has('error')||params.getAll('code').length!==1||!code||code.length>4096||
       (params.has('iss')&&params.get('iss')!=='https://accounts.google.com'))throw Error();
    const {data}=await exchange(p,'https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({
      client_id:p.clientId,client_secret:p.secret,grant_type:'authorization_code',redirect_uri:p.redirect.href,
      code,code_verifier:entry.verifier})});
    if(typeof data?.access_token!=='string'||!/^[\x21-\x7e]{1,4096}$/.test(data.access_token)||
      !/^bearer$/i.test(data.token_type)||data.scope!==scopes[entry.kind]||
      !Number.isSafeInteger(data.expires_in)||data.expires_in<30)throw Error();
    if(entries.get(id)!==entry||entry.until<=p.now()){
      await revoke(p,data.access_token);
      return finish(res,false);
    }
    keep(entries,id,{stage:'ready',token:data.access_token},p,1000*(Math.min(data.expires_in,3600)-15));
    return finish(res,true);
  }catch{
    if(entries.get(id)===entry)keep(entries,id,{stage:'denied'},p,60000);
    return finish(res,false);
  }
}

export async function googleRoute(req,res,url,config,uid,sendJson){
  const p=providers.get(config?.google),params=url.searchParams;
  const sameHost=p&&req.headers.host?.toLowerCase()===p.redirect.host;
  if(url.pathname===callback){
    if(req.method!=='GET'||!sameHost)return finish(res,false);
    return complete(req,res,p,vault(config,p),params);
  }
  const error=(status,message)=>sendJson(res,status,{message});
  if(!uid)return error(401,'Sign in to JARVIS first.');
  const kind=params.get('kind');
  if(!valid(uid,kind)||params.size!==1)return error(400,'Choose calendar or mail.');
  if(!sameHost)return error(409,'Use the JARVIS host configured for Google sign-in.');
  if(req.headers.origin&&req.headers.origin!==p.redirect.origin)return error(403,'Use the same JARVIS origin.');
  const entries=vault(config,p),id=key(uid,kind),item=entries.get(id);
  if(url.pathname==='/api/chat/google/status'&&req.method==='GET'){
    const nonce=req.headers['x-jarvis-oauth-state'];
    if(nonce!==undefined&&item?.stage!=='ready'){
      if(!nonce||item?.stage!=='pending'||item.nonce!==nonce)return error(409,'Ask again to get a new sign-in link.');
      if(item.binding&&!bound(req,p,item))return error(409,'Sign-in belongs to a different browser.');
      if(!item.binding){
        const secret=rand();
        item.binding=checksum(secret);
        setBinding(res,p,kind,secret);
      }
    }
    return sendJson(res,200,{connected:item?.stage==='ready',pending:['pending','exchanging'].includes(item?.stage),
      denied:item?.stage==='denied',bound:!!item?.binding});
  }
  if(url.pathname==='/api/chat/google'&&req.method==='DELETE'){
    forget(entries,id);
    setBinding(res,p,kind,'');
    const revoked=item?.token?await revoke(p,item.token):null;
    return sendJson(res,200,{connected:false,revoked});
  }
  return error(405,'Unsupported Google operation.');
}
