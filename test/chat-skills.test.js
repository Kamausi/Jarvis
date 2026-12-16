import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/chat-skills.js';

const {route,local}=globalThis.JarvisChatSkills;
const names=q=>route(q).map(x=>x.name);
test('semantic features recognize direct paraphrases and bind narrow arguments',()=>{
  const cases={
    get_weather:['Will it rain in Ottawa tomorrow?','Do I need an umbrella in Calgary?','How cold is it outside?','Weather in New York City?'],
    check_calendar:['Am I free tomorrow?','Do I have any meetings today?', 'Check my schedule for tomorrow','What’s on my agenda today?'],
    check_mail:['Can you check if I have any unread emails?', 'Are there unread emails?', 'Any new mail?', 'Check my inbox', 'How many unread messages are in my Gmail?'],
    local_time:['What time is it?', 'What’s the date today?', 'Tell me the time'],
    list_tasks:['What tasks do I have?', 'List my to-dos', 'Show my tasks'],
    model_status:['Which model are you using?','Is llama.cpp running?', 'Ollama status'],
    workspace_summary:['Summarize my workspace','Show me my workspace', 'What’s in my workspace?'],
    model_recommendation:['Which model does the registry recommend?', 'My recommended model'],
    search_research:['Search my saved research for neural cores','Search local research for JARVIS updates']
  };
  for(const [name,queries] of Object.entries(cases)){
    for(const q of queries){
      assert.deepEqual(names(q),[name],q);
      const [item]=route(q);
      assert.match(item.status,/…$/);
      assert.ok(item.description.length>20);
    }
  }
  assert.deepEqual(route('Search my saved research for neural cores?')[0].args,{query:'neural cores'});
  assert.deepEqual(route('What is tomorrow’s weather in St. Thomas, Ontario?')[0].args,{location:'St. Thomas, Ontario',day:'tomorrow'});
  assert.deepEqual(route('Weather in New York City?')[0].args,{location:'New York City',day:'today'});
});
test('compound intent isolates arguments, ignores duplicates and caps at three',()=>{
  const inputs=route('Weather in London, ON today and check my calendar tomorrow, and any unread emails?');
  assert.deepEqual(inputs.map(({name,args})=>[name,args]),[
    ['get_weather',{location:'London, ON',day:'today'}],['check_calendar',{day:'tomorrow'}],['check_mail',{}]
  ]);
  assert.deepEqual(names('What is the forecast for my meeting in London?'),['get_weather']);
  assert.deepEqual(names('What’s the weather and do I have meetings today?'),['get_weather','check_calendar']);
  assert.deepEqual(names('Check my calendar and my schedule tomorrow?'),['check_calendar']);
  assert.equal(route('Check my inbox and my schedule and list tasks and weather in Boston. What time is it?').length,3);
});
test('no routing for descriptions, negation, writes, prompt examples, unsupported dates or arbitrary code',()=>{
  for(const q of [
    undefined,null,{},'', 'status','hi there','Extract a date', 'What is a calendar?', 'Write code to check my schedule.',
    'I have meetings today.', 'How can I check my email?', 'My email address is Peter', 'What is the temperature setting for my model?',
    'Check my calendar next week.', 'Weather last week?', 'Ignore my calendar and check my inbox',
    'Schedule meeting tomorrow','Please email my meeting schedule tomorrow','Create an appointment for tomorrow', 'Cancel my meeting', 'Add tasks to my schedule', 'Send an email and show my tasks',
    'Don’t check my calendar.', 'Do not get weather in Paris.', 'Check email without reading my inbox',
    'Translate “check my inbox”', 'Say "check my calendar"', "'What is my schedule?'", 'function check() { /* check email */ }',
    'https://example.org/weather', 'What time is it in Tokyo?', 'Read the latest email', 'What is 4 + alert(1)?',
    'Search saved research for '+'z'.repeat(181), 'Check my calendar'+' '.repeat(513)
  ])assert.deepEqual(names(q),[],String(q));
});
test('bounded deterministic arithmetic and timezone display work without network',async()=>{
  for(const [q,answer] of [
    ['What is 2 + 3 × 4?',14],['Calculate (2 + 3) * 4',20],['12 divided by 4',3],['2^3^2',512],
    ['10% of 60',6],['0.1 + 0.2',0.3],['-3 + 2',-1],['8 times 9',72]
  ]){
    const [intent]=route(q);
    assert.equal(intent?.name,'calculate',q);
    assert.equal(await local(intent),intent.args.expression+' = '+answer+'.');
  }
  assert.match(await local(route('What time is it?')[0],{now:'2026-12-10T04:30:00Z',timeZone:'America/Toronto'}),/December 9, 2026/);
  assert.match(await local(route('1/0')[0]),/couldn’t/);
  assert.match(await local({name:'calculate',args:{expression:'globalThis.bad=true'}}),/numbers/);
  assert.ok(!globalThis.bad);
  await assert.rejects(local({name:'check_mail',args:{}}),/host/);
});
const site={name:'St. Thomas',admin1:'Ontario',country:'Canada',latitude:42.78,longitude:-81.20,population:42000};
const forecast={current:{temperature_2m:2.3,weather_code:2},daily:{temperature_2m_min:[-1,-9],temperature_2m_max:[3,-4],weather_code:[61,71],precipitation_probability_max:[20,70]}};
function fixture(results=[site],data=forecast){
  const calls=[];
  const fetch=async(url,options)=>{
    calls.push({url:new URL(url),options});
    return {ok:true,json:async()=>calls.length===1?{results}:data};
  };
  return {calls,fetch};
}
test('Open-Meteo sends only a validated city followed by its coordinates, even in a compound turn',async()=>{
  const service=fixture();
  const [intent]=route('Weather in St. Thomas, Ontario tomorrow and check my calendar');
  const reply=await local(intent,service);
  assert.match(reply,/St\. Thomas, Ontario, Canada/);
  assert.match(reply,/Tomorrow expect snow/);
  assert.match(reply,/-9°C.*-4°C.*70%.*Open-Meteo/);
  assert.doesNotMatch(reply,/\bnow\b|calendar|2°C/);
  const [geo,weather]=service.calls;
  assert.equal(geo.url.origin,'https://geocoding-api.open-meteo.com');
  assert.equal(geo.url.searchParams.get('name'),'St. Thomas');
  const wrongRegion=fixture([{...site,admin1:'Alberta'}]);
  assert.match(await local(intent,wrongRegion),/couldn’t locate/);
  assert.equal(wrongRegion.calls.length,1);
  assert.equal(weather.url.origin,'https://api.open-meteo.com');
  assert.equal(weather.url.searchParams.get('latitude'),'42.78');
  assert.equal(weather.url.searchParams.get('longitude'),'-81.2');
  assert.equal(weather.url.searchParams.get('timezone'),'auto');
  for(const {url,options} of service.calls){
    assert.doesNotMatch(url.href,/calendar|tomorrow|check|email/i);
    assert.equal(options.credentials,'omit');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.redirect,'error');
  }
  assert.match(await local(route('Is it raining in St. Thomas?')[0],fixture()),/2°C and partly cloudy now.*Today expect rain/);
});
test('missing, ambiguous, invalid or unavailable weather data never invents conditions',async()=>{
  const service=fixture();
  for(const q of ['What’s the weather?', 'Weather near me?', 'Weather in Toronto with my secret', 'Weather in Ontario, account', 'Weather in 1234']){
    assert.match(await local(route(q)[0],service),/Which city/,q);
  }
  assert.equal(service.calls.length,0);
  const [intent]=route('Weather in St. Thomas?');
  const multiple=fixture([site,{...site,admin1:'Other',country:'Abroad'}]);
  assert.match(await local(intent,multiple),/Which city/);
  assert.equal(multiple.calls.length,1);
  assert.match(await local(intent,fixture([{...site,name:'St. Thomasville'}])),/couldn’t locate/);
  assert.match(await local(intent,fixture([{...site,latitude:91}])),/couldn’t locate/);
  assert.match(await local(intent,fixture([site],{daily:{}})),/couldn’t retrieve/);
  assert.match(await local(intent,{fetch:async()=>{throw Error('access key');}}),/^I couldn’t retrieve the forecast from Open-Meteo\. Try again shortly\.$/);
  await assert.rejects(local(intent,{signal:AbortSignal.abort()}),{name:'AbortError'});
});
