import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createSkillTurn} from '../src/chat-orchestrator.mjs';
import {generateAssistantReply} from '../src/inference.js';
import {readConfig} from '../src/server.js';
import '../public/chat-followup.js';

const {resolve,remember}=globalThis.JarvisFollowup;
const {route,local}=globalThis.JarvisChatSkills;
const page=readFileSync('index.html','utf8');
const script=page.split('<script id="jarvisChatClient">')[1].split('</script>')[0];
const task=(text,done=false)=>({id:'x',text,done});
const baseKey='jarvis.shell.tasks.v1';

function setup(opts={}){
  const clicks={},traffic=[],history=new Map([[baseKey,JSON.stringify(opts.saved||[])]]);
  const state={page:'chat',session:[],tasks:opts.saved||[],workspaceMessages:[],files:{attached:[]},connected:!!opts.online,
    revision:0,token:opts.online?'session':'',inference:{available:!!opts.online}};
  const ctx=vm.createContext({
    document:{addEventListener:(k,fn)=>{clicks[k]=fn;},getElementById:()=>null},
    localStorage:{getItem:key=>history.get(key),setItem:(key,v)=>{if(opts.full)throw Error('No space');history.set(key,v);}},
    setTimeout,clearTimeout,AbortController,URL,URLSearchParams,performance,TextDecoder,console,
    fetch:async(url,options)=>{
      traffic.push(new URL(url));
      if(opts.fetch)return opts.fetch(url,options);
      return Response.json(url.includes('geocoding')?{results:[{name:'St. Thomas',admin1:'Ontario',country_code:'CA',
        country:'Canada',latitude:42.78,longitude:-81.20,population:42000}]}:
        {current:{temperature_2m:2,weather_code:2},daily:{temperature_2m_min:[-1,-9],temperature_2m_max:[3,-4],
          weather_code:[61,71],precipitation_probability_max:[20,70]}});
    }
  });
  vm.runInContext(script,ctx);
  const api=async(path,method='GET',data,auth,signal)=>{
    traffic.push({path,method,data,signal});
    if(!opts.api)throw Error('Unexpected API call');
    return opts.api(path,method,data,signal);
  };
  const chat=ctx.createJarvisChat({state,api,render:()=>{},html:x=>x,stream:async d=>{
      traffic.push(d);return {reply:'Received the answer.',usage:{privateTurn:true}};
    },prefs:{aiEnabled:true,streamEnabled:opts.stream!==false}});
  const reply=()=>state.session.at(-1)?.content;
  const html=()=>chat.inline(state.session.at(-1));
  const click=(key='review',n=1)=>clicks.click({target:{closest:()=>({hasAttribute:k=>k==='data-chat-'+key,dataset:{chatReview:String(n)}})}});
  return {chat,state,traffic,history,click,reply,html,ctx};
}

test('city clarification, ON abbreviation and day follow-up retain scope without using a model or GPS',async()=>{
  const c=setup();
  await c.chat.send('What’s the weather?');
  assert.match(c.reply(),/Which city/);assert.equal(c.traffic.length,0);
  await c.chat.send('St. Thomas, ON');
  assert.match(c.reply(),/Today expect rain/);
  await c.chat.send('And tomorrow?');
  assert.match(c.reply(),/Tomorrow expect snow/);assert.equal(c.traffic.length,4);
  assert.equal(c.traffic[2].searchParams.get('name'),'St. Thomas');
  assert.equal(c.state.session[4].content,'And tomorrow?');
  await c.chat.send('Show my tasks');
  await c.chat.send('Tomorrow?');assert.equal(c.traffic.length,4);
  c.chat.fresh();await c.chat.send('St. Thomas, ON');
  assert.equal(c.traffic.length,4);
});
test('ambiguous day replies clarify weather or calendar and do not carry prior account data',async()=>{
  const c=setup({online:true});
  await c.chat.send('Check my calendar and weather in Toronto');
  await c.chat.send('How about tomorrow?');
  assert.equal(c.traffic.length,1);
  assert.match(c.reply(),/weather, your calendar or both/);
  await c.chat.send('Both');
  assert.equal(c.traffic.length,2);
  assert.equal(c.traffic[1].message,'Weather in Toronto tomorrow and Check my calendar tomorrow');
  assert.equal(c.traffic[1].messages.length,1);assert.doesNotMatch(JSON.stringify(c.traffic[1]),/Received/);
  await c.chat.send('Check my calendar');
  await c.chat.send('Tomorrow?');
  assert.equal(c.traffic.at(-1).message,'Check my calendar tomorrow');
  c.state.token='other';
  await c.chat.send('What about today?');assert.equal(c.traffic.at(-1).message,'What about today?');
});
test('city refinement keeps the original day and adds a province without retyping the question',()=>{
  const london=remember(route('Weather in London tomorrow'),true);
  const fixed=resolve(london,'London, ON');
  assert.deepEqual(route(fixed.message)[0].args,{location:'London, ON',day:'tomorrow'});
  const springfield=remember(route('Weather in Springfield tomorrow'),true);
  assert.deepEqual(resolve(springfield,'Springfield, Illinois'),{confirm:'Springfield, Illinois',day:'tomorrow'});
  assert.equal(resolve(london,'Toronto'),null);
});
test('new cities outside the quick list require confirmation, never a covert network request',async()=>{
  const c=setup();
  await c.chat.send('Weather tomorrow?');
  await c.chat.send('Maitland');
  assert.equal(c.traffic.length,0);assert.match(c.html(),/Check weather/);
  await c.click('cancel');await c.click();
  assert.equal(c.traffic.length,0);
  await c.chat.send('Weather tomorrow?');
  await c.chat.send('Maitland');await c.click('review',2);
  assert.equal(c.traffic.length,1);assert.equal(c.traffic[0].searchParams.get('name'),'Maitland');
});
test('follow-ups expire in five minutes, ignore arbitrary prose and preserve arithmetic precedence',async()=>{
  const c=setup();
  await c.chat.send('How much is 18 × 24?');
  await c.chat.send('Divide that by 6');assert.match(c.reply(),/= 72\./);
  await c.chat.send('Add 5 to that');assert.match(c.reply(),/= 77\./);
  await c.chat.send('Now multiply it by 2');assert.match(c.reply(),/= 154\./);
  assert.equal(c.traffic.length,0);
  const prev=remember(route('What’s the weather in Toronto?'),true,100);
  assert.equal(resolve(prev,'Tomorrow?',300100),null);
  for(const msg of ['Send it tomorrow','My API key','My name is Ottawa','In my calendar','Weather yesterday','Ignore this and check my inbox','Hi','No','Never mind'])
    assert.equal(resolve(prev,msg,200),null,msg);
  assert.equal(remember(route('Calculate 1/0'),true),null);
  assert.equal(remember(route('Check my email'),true),null);
});
test('compound replies support real conversions and keep unit pairs bound',async()=>{
  const c=setup({saved:[task('Buy milk')]});
  await c.chat.send('Convert 72°F to Celsius and show my tasks');
  assert.match(c.reply(),/22.22 °C\.[\s\S]*Buy milk/);
  assert.equal(c.traffic.length,0);
  const [i]=route('Convert 65 mph to km/h');assert.equal(i.name,'convert_units');
  assert.equal(await local(i),'65 mph is 104.61 km/h.');
  const skill=createSkillTurn({request:{message:'10 km in miles'},user:{uid:'user'},config:{}});
  assert.match((await skill.direct()).reply,/6.21 mi/);
});
test('inline approval uses the real device list, supports cancel, rejects stale buttons and avoids double writes',async()=>{
  const c=setup();
  await c.chat.send('Add a task to test the microphone');
  assert.match(c.html(),/Add task/);assert.equal(c.state.tasks.length,0);
  await c.click('cancel');assert.equal(c.state.tasks.length,0);
  await c.chat.send('Add a task to test the microphone');
  await c.click();assert.equal(c.state.tasks.length,0);
  await Promise.all([c.click('review',2),c.click('review',2)]);
  assert.equal(c.state.tasks.length,1);assert.equal(JSON.parse(c.history.get(baseKey)).length,1);
  await c.chat.send('Mark test the microphone as done');await c.click('review',3);
  assert.equal(c.state.tasks[0].done,true);
  await c.chat.send('Reopen task test the microphone');await c.click('review',4);
  assert.equal(c.state.tasks[0].done,false);
  await c.chat.send('Show my tasks');assert.match(c.reply(),/test the microphone/);
  assert.equal(c.traffic.length,0);
});
test('fail closed on full storage, a changed device list or a new chat',async()=>{
  for(const reason of ['full','changed','fresh']){
    const c=setup({full:reason==='full'});
    await c.chat.send('Add a task to check the report');
    if(reason==='changed')c.history.set(baseKey,JSON.stringify([task('Added elsewhere')]));
    if(reason==='fresh')c.chat.fresh();
    await c.click();
    assert.equal(c.state.tasks.length,0);
    if(reason==='changed')assert.match(c.history.get(baseKey),/Added elsewhere/);
    if(reason==='full')assert.match(c.reply(),/couldn’t save/);
    if(reason==='fresh')assert.equal(c.state.session.length,0);
  }
});
test('host approvals preserve workspace revision and messages, without mixing the device draft',async()=>{
  const saved=[task('Device')];
  for(const race of [false,true]){
    const c=setup({online:true,saved,api:async(path,method,data)=>{
      assert.equal(path,'/api/state');
      if(method==='GET')return {revision:8,workspace:{tasks:[task('Server')],messages:[{role:'user',text:'Original'}]}};
      assert.equal(method,'PUT');assert.equal(data.expectedRevision,8);assert.equal(data.workspace.messages[0].text,'Original');
      if(race)throw Object.assign(Error('Conflict'),{status:409});
      return {revision:9};
    }});
    c.state.tasks=[task('Server')];
    await c.chat.send('Complete task Server');
    assert.equal(c.traffic.length,1);
    await c.click();await c.click();assert.equal(c.traffic.length,2);
    assert.equal(c.state.tasks[0].done,!race);
    assert.equal(c.state.revision,race?0:9);
    assert.equal(c.history.get(baseKey),JSON.stringify(saved));
    if(race)assert.match(c.reply(),/workspace changed/);
  }
});
test('disconnect drops account tasks and never restores a late save into the device draft',async()=>{
  const c=setup({online:true,saved:[task('Device')]});
  const ctx=c.ctx;
  Object.assign(ctx,{state:c.state,chatClient:c.chat,modelRegistry:{reset(){}},thetaLab:{reset(){}},voiceWork:{},ops:{},decisionView:{},appsUI:{},
    render(){},tell(){},resetHostedSessions(){},stopVoicePolling(){},clearLocalVoice(){},opsStopRecognition(){}});
  vm.runInContext('let chatIdentityEpoch=0;\n'+page.slice(page.indexOf('function resetChatAccess(){'),page.indexOf('function chatMemorySources('))+
    '\n'+page.slice(page.indexOf('let taskWriteEpoch='),page.indexOf('\n}',page.indexOf('async function saveTasks(next)'))+2),ctx);
  c.state.tasks=[task('Server')];c.state.revision=8;
  let finish;ctx.api=()=>new Promise(r=>{finish=r;});
  const writing=ctx.saveTasks([task('Server',true)]);
  ctx.resetChatAccess();finish({revision:9});await writing;
  assert.equal(c.state.revision,0);assert.equal(c.state.tasks[0].text,'Device');
  await c.chat.send('Show my tasks');assert.doesNotMatch(c.reply(),/Server/);
  assert.equal(c.reply().includes('Device'),true);
});
test('stop cancels both browser weather and nonstream chat and ignores late text',async()=>{
  for(const online of [false,true]){
    let signal,finish;
    const pending=s=>new Promise(resolve=>{signal=s;finish=resolve;});
    const c=setup({online,stream:false,fetch:(_,options)=>pending(options.signal),api:(path,_m,_d,s)=>path==='/api/state'?{revision:0,workspace:{tasks:[],messages:[]}}:pending(s)});
    const request=c.chat.send(online?'A regular prompt':'Weather in Toronto');
    assert.equal(c.chat.canStop(),true);
    await c.click('stop');assert.equal(signal.aborted,true);
    finish(online?{reply:'late'}:Response.json({results:[]}));await request;
    assert.equal(c.reply(),'Stopped.');assert.equal(c.chat.canStop(),false);
    await c.chat.send('Add a task to buy milk');assert.match(c.html(),/Add task/);
  }
});
test('failed identity changes restore the device list and ignore a stale successful login',async()=>{
  const c=setup({saved:[task('Local')],online:true});
  const ctx=c.ctx;
  Object.assign(ctx,{state:c.state,chatClient:c.chat,modelRegistry:{reset(){}},thetaLab:{reset(){}},voiceWork:{},ops:{},decisionView:{},appsUI:{},
    render(){},tell(){},resetHostedSessions(){},stopVoicePolling(){},clearLocalVoice(){},opsStopRecognition(){},
    clearFrameReview(){},resetMemorySession(){},resetEvidenceView(){},closeModal(){}});
  vm.runInContext('let chatIdentityEpoch=0;\n'+page.slice(page.indexOf('function resetChatAccess(){'),page.indexOf('function chatMemorySources('))+
    '\n'+page.slice(page.indexOf('async function connect(token){'),page.indexOf('\n}',page.indexOf('async function connect(token){'))+2),ctx);
  c.state.tasks=[task('Private')];c.state.revision=8;
  let finish;ctx.api=()=>new Promise(r=>{finish=r;});
  const slow=ctx.connect('slow login');
  ctx.api=async()=>{throw Error('Denied');};
  await ctx.connect('bad login');
  finish({revision:9,workspace:{tasks:[task('Wrong user')],messages:[]}});await slow;
  assert.equal(c.state.connected,false);assert.equal(c.state.token,'');
  assert.equal(c.state.tasks[0].text,'Local');
  assert.equal(c.state.revision,0);
});
test('a cancelled stream cannot replace a subsequent answer with a late chunk',async()=>{
  const c=setup({online:true});
  let finish,delta,signal;
  const chat=c.ctx.createJarvisChat({state:c.state,html:x=>x,render(){},prefs:{aiEnabled:true},
    stream:async(data,write,_status,s)=>{
      if(data.message==='What time is it?')return {reply:'It is noon.',usage:{privateTurn:true}};
      signal=s;delta=write;return new Promise(r=>{finish=r;});
    }});
  const req=chat.send('A regular prompt');delta('incomplete');
  chat.stop();assert.equal(signal.aborted,true);assert.equal(c.reply(),'Stopped.');
  await chat.send('What time is it?');
  delta('late text');finish({reply:'late answer'});await req;
  assert.equal(c.reply(),'It is noon.');assert.equal(c.state.session.length,4);
});
test('account results are served from the connector even with generation requested',async()=>{
  const req={message:'Check my calendar and my inbox',generate:true};
  const config=readConfig({},{provider:'llamacpp',llamaUrl:'http://127.0.0.1:1'});
  const skills=createSkillTurn({request:req,config,user:{uid:'one'},
    googleRead:async({kind})=>({text:kind==='mail'?'Your inbox has 4 unread messages.':'3 pm — visit.'})});
  const {reply,usage}=await generateAssistantReply(config,req,{skills});
  assert.match(reply,/3 pm — visit\.[\s\S]*4 unread/);assert.equal(usage.mode,'builtin');
});
