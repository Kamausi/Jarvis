import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {googleConfig,googleRoute,readGoogle} from '../src/chat-google.mjs';

const callback='/api/chat/google/callback';
const sample={JARVIS_GOOGLE_CLIENT_ID:'client-id',JARVIS_GOOGLE_CLIENT_SECRET:'private-client-secret'};
const scope=kind=>'https://www.googleapis.com/auth/'+(kind==='mail'?'gmail.metadata':'calendar.events.readonly');
const hidden=/private-client-secret|fake-google-token|invalid-private-response|code_verifier|message-body/;
const empty=Response.json.bind(Response);

async function fixture(t){
  const s={kind:'calendar',now:Date.parse('2026-03-07T19:15:00Z'),calls:[],code:'auth-code',events:[
    {start:{date:'2026-03-08'},summary:'Family day'},
    {start:{dateTime:'2026-03-08T17:15:00Z'},summary:'Review\n<agenda>',description:'message-body'}]};
  const fetchProvider=async(url,opts)=>{
    s.calls.push({url:new URL(url),opts});
    if(url.endsWith('/token')){
      if(s.pause)await s.pause();
      return empty({access_token:'fake-google-token',token_type:'Bearer',expires_in:3600,
        scope:s.overrideScope||scope(s.kind)});
    }
    if(url.endsWith('/revoke'))return new Response('{}',{status:s.revocationError?400:200});
    if(s.providerError)return new Response('invalid-private-response',{status:s.providerError});
    if(s.badBody)return new Response('x'.repeat(65537));
    return url.includes('labels/INBOX')?empty({messagesUnread:3,content:'message-body'}):empty({items:s.events});
  };
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,s.origin);
    const uid=req.headers.authorization?.slice(7);
    await googleRoute(req,res,url,s.config,uid,(res,status,obj)=>{
      res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(obj));
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  s.origin='http://127.0.0.1:'+server.address().port;
  s.config={google:googleConfig({...sample,JARVIS_GOOGLE_REDIRECT_URI:s.origin+callback},{fetch:fetchProvider,now:()=>s.now})};
  s.read=(kind=s.kind,uid='alice',day='tomorrow',signal)=>readGoogle({config:s.config,kind,uid,day,signal});
  s.offer=async(kind=s.kind,uid='alice')=>{
    const {auth}=await s.read(kind,uid);
    assert.equal(auth.kind,kind);
    assert.doesNotMatch(JSON.stringify(auth),hidden);
    const u=new URL(auth.url);
    assert.equal(u.origin+u.pathname,'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(u.searchParams.get('redirect_uri'),s.origin+callback);
    assert.equal(u.searchParams.get('scope'),scope(kind));
    assert.equal(u.searchParams.get('code_challenge_method'),'S256');
    assert.equal(u.searchParams.get('access_type'),'online');
    return {state:u.searchParams.get('state'),challenge:u.searchParams.get('code_challenge')};
  };
  s.status=async({kind=s.kind,uid='alice',state,cookie,method='GET',origin}={})=>{
    const res=await fetch(s.origin+'/api/chat/google'+(method==='GET'?'/status':'')+'?kind='+kind,{method,headers:{
      ...(uid?{Authorization:'Bearer '+uid}:{}),...(state?{'X-Jarvis-OAuth-State':state}:{}),
      ...(cookie?{Cookie:cookie}:{}),...(origin?{Origin:origin}:{})}});
    const data=await res.json();
    assert.doesNotMatch(JSON.stringify(data),hidden);
    const raw=res.headers.get('Set-Cookie')||'';
    return {...data,code:res.status,cookie:raw.split(';')[0],raw};
  };
  s.bind=async()=>{
    const {state,challenge}=await s.offer();
    const {bound,cookie,raw}=await s.status({state});
    assert.equal(bound,true);
    assert.match(raw,/HttpOnly; SameSite=Lax; Max-Age=300/);
    return {state,challenge,cookie};
  };
  s.finish=async({state,cookie},suffix='&code='+s.code)=>{
    const r=await fetch(s.origin+callback+'?state='+state+suffix,{headers:cookie?{Cookie:cookie}:{}});
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.doesNotMatch(await r.text(),hidden);
    return r.status;
  };
  s.connect=async()=>{
    const binding=await s.bind();
    assert.equal(await s.finish(binding),200);
    assert.equal((await s.status()).connected,true);
    return binding;
  };
  return s;
}

test('Google sign-in is optional, credentials remain server-side and redirect has a fixed callback',async()=>{
  const uri='https://jarvis.example'+callback;
  for(const address of [undefined,'http://app.invalid'+callback,uri+'?x=1',uri+'#x',uri+'/',uri+'-other','https://x:y@app.test'+callback]){
    const config={google:googleConfig({...sample,JARVIS_GOOGLE_REDIRECT_URI:address})};
    assert.equal(config.google.enabled,false);
    const result=await readGoogle({config,kind:'mail',uid:'alice'});
    assert.equal(result.auth,undefined);assert.match(result.text,/unavailable/);
  }
  const enabled=googleConfig({...sample,JARVIS_GOOGLE_REDIRECT_URI:uri});
  assert.equal(enabled.enabled,true);
  assert.doesNotMatch(JSON.stringify(enabled),hidden);
});
test('the pending nonce, initiating uid and browser cookie are all necessary and single-use',async t=>{
  const s=await fixture(t);
  const {state}=await s.offer();
  assert.equal((await s.status({state,uid:'bob'})).code,409);
  assert.equal((await s.status({state,uid:''})).code,401);
  assert.equal((await s.status({state,kind:'mail'})).code,409);
  assert.equal((await s.status({state,origin:'https://not-jarvis.invalid'})).code,403);
  assert.equal(await s.finish({state}),400);
  const {cookie}=await s.status({state});
  assert.equal((await s.status({state})).code,409);
  assert.equal((await s.status({state,cookie})).code,200);
  assert.equal(await s.finish({state,cookie:'jarvis-google-calendar=other'}),400);
  assert.equal(await s.finish({state,cookie},'&state='+state+'&code=a'),400);
  assert.equal(s.calls.length,0);
  assert.equal(await s.finish({state,cookie}),200);
  assert.equal(await s.finish({state,cookie}),400);
  assert.equal((await s.status({uid:'bob'})).connected,false);
  assert.equal((await s.status({kind:'mail'})).connected,false);
  assert.equal(s.calls.length,1);
});
test('PKCE exchange, calendar day boundaries across DST and read-only fields',async t=>{
  const s=await fixture(t);
  const link=await s.connect();
  const {url,opts}=s.calls[0];
  assert.equal(url.href,'https://oauth2.googleapis.com/token');
  assert.equal(opts.body.get('client_secret'),sample.JARVIS_GOOGLE_CLIENT_SECRET);
  assert.equal(opts.body.get('code'),s.code);
  assert.equal(createHash('sha256').update(opts.body.get('code_verifier')).digest('base64url'),link.challenge);
  const {text}=await s.read();
  assert.match(text,/tomorrow \(2026-03-08, America\/Toronto\)/);
  assert.match(text,/All day.*Family day/);
  assert.match(text,/1:15.*Review agenda/);
  assert.doesNotMatch(text,hidden);
  const events=s.calls[1];
  assert.equal(events.url.pathname,'/calendar/v3/calendars/primary/events');
  assert.equal(events.url.searchParams.get('timeMin'),'2026-03-08T05:00:00.000Z');
  assert.equal(events.url.searchParams.get('timeMax'),'2026-03-09T04:00:00.000Z');
  assert.doesNotMatch(events.url.searchParams.get('fields'),/description|attendees/);
  assert.equal(events.opts.headers.Authorization,'Bearer fake-google-token');
  assert.ok(s.calls.every(c=>c.opts.redirect==='error'));
  s.events=[];assert.match((await s.read()).text,/No events/);
  s.now+=3600000;
  assert.equal((await s.status()).connected,false);
  assert.ok((await s.read()).auth);
});
test('Gmail reads only unread inbox count and forgets access even if remote revocation fails',async t=>{
  const s=await fixture(t);s.kind='mail';await s.connect();
  assert.deepEqual(await s.read(),{text:'Your Gmail inbox has 3 unread messages.'});
  assert.equal(s.calls[1].url.href,'https://gmail.googleapis.com/gmail/v1/users/me/labels/INBOX?fields=messagesUnread');
  s.revocationError=true;
  const result=await s.status({method:'DELETE'});
  assert.equal(result.revoked,false);
  assert.equal(s.calls.at(-1).url.href,'https://oauth2.googleapis.com/revoke');
  assert.equal(s.calls.at(-1).opts.body.get('token'),'fake-google-token');
  assert.equal((await s.status()).connected,false);
  assert.ok((await s.read()).auth);
});
test('denied consent, scope mismatch, and expired authorizations never connect',async t=>{
  const s=await fixture(t);
  assert.equal(await s.finish(await s.bind(),'&error=access_denied'),400);
  assert.equal((await s.status()).denied,true);assert.equal(s.calls.length,0);
  s.overrideScope=scope('mail');
  assert.equal(await s.finish(await s.bind()),400);
  const link=await s.bind();
  s.now+=300001;
  assert.equal(await s.finish(link),400);
  assert.equal((await s.status()).connected,false);
});
test('provider errors do not leak details and token refusal restarts sign-in',async t=>{
  const s=await fixture(t);await s.connect();
  const signal=AbortSignal.abort();
  await assert.rejects(s.read('calendar','alice','today',signal),{name:'AbortError'});
  s.badBody=true;
  assert.match((await s.read()).text,/could not check/);
  s.badBody=false;s.providerError=503;
  assert.doesNotMatch((await s.read()).text,hidden);
  s.providerError=401;assert.ok((await s.read()).auth);
  assert.equal((await s.status()).connected,false);
});
test('disconnect during exchange cannot resurrect a grant',async t=>{
  const s=await fixture(t);
  let resolve,started;
  const processing=new Promise(fn=>{started=fn;});
  s.pause=()=>new Promise(fn=>{resolve=fn;started();});
  const answering=s.finish(await s.bind());
  await processing;
  await s.status({method:'DELETE'});resolve();
  assert.equal(await answering,400);
  assert.equal((await s.status()).connected,false);
  assert.equal(s.calls.at(-1).url.href,'https://oauth2.googleapis.com/revoke');
});

test('JARVIS assistant emits only a consent frame, then answers the same prompt after callback',async t=>{
  const {createJarvisServer}=await import('../src/server.js');
  const {request}=await import('node:http');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dataDir=await mkdtemp(join(tmpdir(),'jarvis-chat-oauth-'));
  const google=googleConfig({...sample,JARVIS_GOOGLE_REDIRECT_URI:'https://jarvis.example'+callback},{
    fetch:async url=>url.endsWith('/token')?
      Response.json({access_token:'fake-google-token',token_type:'Bearer',scope:scope('mail'),expires_in:3600}):
      Response.json({messagesUnread:7})});
  const server=createJarvisServer({env:{},config:{dataDir,google,devToken:'test-token'}});
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    await rm(dataDir,{recursive:true,force:true});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const call=(path,{body,headers={},auth=true}={})=>new Promise((resolve,reject)=>{
    const r=request({host:'127.0.0.1',port:server.address().port,path,method:body?'POST':'GET',
      headers:{Host:'jarvis.example','Content-Type':'application/json',...(auth?{Authorization:'Bearer test-token'}:{}),...headers}},
    response=>{
      const parts=[];
      response.on('data',v=>parts.push(v));
      response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,
        text:Buffer.concat(parts).toString('utf8')}));
    });
    r.on('error',reject);r.end(body&&JSON.stringify(body));
  });
  const body={message:'How many unread emails are in my inbox?',generate:false};
  const one=await call('/api/assistant/stream',{body});
  assert.equal(one.status,200);assert.doesNotMatch(one.text,hidden);
  const frame=one.text.split('\n\n').find(x=>x.startsWith('event: auth'));
  assert.ok(frame,one.text);
  assert.doesNotMatch(one.text.replace(frame,''),/accounts\.google\.com/);
  const {url}=JSON.parse(frame.split('data: ')[1]);
  const state=new URL(url).searchParams.get('state');
  const status='/api/chat/google/status?kind=mail';
  assert.equal((await call(status,{auth:false})).status,401);
  const bound=await call(status,{headers:{'X-Jarvis-OAuth-State':state}});
  assert.equal(bound.status,200);
  const cookie=bound.headers['set-cookie'][0];assert.match(cookie,/^__Host-.*; Secure/);
  const done=await call(callback+'?state='+state+'&code=trial',{auth:false,headers:{cookie:cookie.split(';')[0]}});
  assert.equal(done.status,200);
  assert.equal(JSON.parse((await call(status)).text).connected,true);
  const two=await call('/api/assistant',{body});
  assert.equal(two.status,200);assert.doesNotMatch(two.text,hidden);
  const answer=JSON.parse(two.text);
  assert.match(answer.reply,/7 unread messages/);assert.equal(answer.auth,undefined);
});
