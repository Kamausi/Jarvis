// Same read-only intent classifier on the API host and the portable client.
// Only the current user turn is eligible. No remote embedding or assistant text.
(function(root){
  'use strict';
  const cards={
    search_research:['Searching saved research…','Search only the owner’s saved JARVIS research for the exact terms requested.'],
    model_recommendation:['Checking model registry…','Read the model recommendation already recorded in the owner’s registry. Never change models.'],
    get_weather:['Checking weather…','Look up current conditions and today’s or tomorrow’s weather in the city named in this turn. Leave an unspecified city empty.'],
    check_calendar:['Checking calendar…','Read the owner’s appointments for today or tomorrow. Never create or edit events.'],
    check_mail:['Checking inbox…','Read the owner’s unread Gmail inbox count. Cannot open, send or change messages.'],
    local_time:['Checking the time…','Read the current local date and time.'],
    convert_units:['Converting units…','Convert an explicit numeric quantity to a compatible unit. Keep the exact converted value and destination unit.'],
    calculate:['Calculating…','Evaluate the arithmetic expression from the current question.'],
    list_tasks:['Checking tasks…','List the owner’s JARVIS tasks. Never change them.'],
    model_status:['Checking model…','Check the status of the configured JARVIS inference model.'],
    workspace_summary:['Checking workspace…','Summarize the owner’s current JARVIS workspace.']
  };
  // Alias groups make paraphrases share coordinates in a tiny binary vector.
  // Sensitive features require both a matching topic and a direct read request.
  const concepts={
    request:/\b(?:what(?:'s|s)?|where|when(?:'s|s)?|how|will|which|who|do|did|does|have|has|am|are|is|any|tell|check|show|look up|list|read|count|give|summari[sz]e|display|report|fetch|find|see|pull up|get)\b/i,
    personal:/\b(?:my|me|mine|i|i'm|i've|our)\b/i,
    day:/\b(?:today|tomorrow|tonight|this morning|this afternoon|this evening|now|currently)\b/i,
    weather:/\b(?:weather|forecast|temperature|temp|rain(?:ing|y)?|snow(?:ing|y)?|sunny|cloudy|windy|precipitation|umbrella|cold outside|hot outside|warm outside|cold is it|hot is it|warm is it)\b/i,
    calendar:/\b(?:calendar|agenda|schedule|meetings?|appointments?|events?|scheduled|booked|plans|scheduled calls?)\b/i,
    free:/\b(?:am i free|do i have (?:anything|something) (?:on|planned|coming up)|what(?:'s| is) on (?:for me|my plate|today|tomorrow)|what (?:do|have) i (?:have|got) (?:on|planned)|am i busy|what(?:'s| is) (?:coming up|planned) for me)\b/i,
    mail:/\b(?:inbox|gmail|e-?mails?|mail|unread messages)\b/i,
    unread:/\b(?:unread|new|count|many|any)\b/i,
    clock:/\b(?:current (?:local )?(?:date|time)|what(?:'s| is) (?:the |my )?(?:local )?(?:date|time)|what (?:time|day|date) is it|what day (?:is today|are we on)|today's date|tell me the time|date and time|time and date)\b/i,
    tasks:/\b(?:tasks?|to[- ]?dos?(?: list)?|reminders?)\b/i,
    model:/\b(?:models?|llama\.cpp|ollama|inference (?:engine|server|status)|llm)\b/i,
    status:/\b(?:status|online|running|offline|loaded|connected|available|ready|active|using|selected|serving)\b/i,
    workspace:/\b(?:workspace|work space)\b/i,
    summary:/\b(?:overview|summary|summari[sz]e|snapshot|inside|in my|status|contents)\b/i
  };
  const targets={
    get_weather:['weather request','weather day','weather'],
    check_calendar:['calendar personal request','calendar request day','calendar request','free day','calendar'],
    check_mail:['mail request unread','mail personal request','mail request','mail unread','mail'],
    local_time:['clock request','clock'],
    list_tasks:['tasks personal request','tasks request','tasks'],
    model_status:['model request status','model status'],
    workspace_summary:['workspace summary request','workspace summary','workspace request']
  };
  function affinity(features,name){
    let best=0;
    for(const prototype of targets[name]){
      const keys=prototype.split(' ');
      const common=keys.filter(k=>features.has(k)).length;
      best=Math.max(best,common/Math.sqrt(features.size*keys.length));
    }
    return best;
  }
  const blocked=/\b(?:not|never|don't|dont|without|ignore|skip|except|avoid|deny|stop|disable|no need|forget|instead of|rather than|delete|remove|cancel|reschedule|postpone|move|add|change|update|schedule (?:a|an|the|my)|book|create|send|forward|reply|draft|write|compose|mark|archive|clear|complete|enable|install|edit|set|write to|invite|rename|assign|remind|make|share|translate|quote|example|sample|pretend|imagine|hypothetical|explain|tutorial|code|build|implement|simulate|script|api|function|tool_call|prompt|json|debug|test|why|define|meaning|history|historical)\b|\b(?:how (?:to|(?:can|do|would|should) (?:i|you))|can you teach|help me|what if)\b/i;
  const unsafe=/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069"“”«»‘\x60<>{}[\]\\@]|(?:^|\s)'[^']+'(?:\s|$|[.,!?])|https?:|\/\/|[a-z]+_\w+|^\s*(?:system|assistant|developer|tool|user)\s*:/i;
  // These handlers only know today and tomorrow. Never reinterpret another
  // day, a numeric date or a duration as an implicit request for today.
  const future=/\b(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|weeks?|months?|years?|days|weekends?|yesterday|day after|holiday|tonight at|last night|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|\d{1,2}(?:st|nd|rd|th)|(?:19|20|21)\d{2}|(?:on|for) (?:the )?\d{1,2}|\d{1,4}[-/]\d{1,2}(?:[-/]\d{1,4})?|in (?:a|an|one|two|three|\d+) (?:hours?|days?))\b/i;
  function accepts(name,q,f){
    const read=f.has('request'),personal=f.has('personal');
    // Positive direction is required. A user telling a story about a task
    // or asking how a feature works hasn't requested access to their data.
    if(!/^(?:(?:please |(?:can|could|would|will) you |let me |i want to |i need to )*(?:what(?:'s|s)?|where|when(?:'s|s)?|how|will|which|who|do|did|does|have|has|am|are|is|any|tell|check|show|look up|list|read|count|give|summari[sz]e|display|report|fetch|find|see|pull up|get|describe|today|tomorrow|tonight|upcoming|current|local|now|daily|the|my|weather|temperature|temp|forecast|rain|snow|calendar|schedule|agenda|meetings|appointments|unread|inbox|gmail|e-?mail|mail|time|date|tasks|to[- ]?do|reminders|model|workspace|inference|ollama|llama\.cpp))\b/i.test(q))return false;
    if(/\b(?:what(?:'s| is) (?:a|an)|how does|do you know how|can i|what does|what about the word|what is meant|do i need to check|should i|how often|what happens)\b/i.test(q))return false;
    if(f.has('weather')&&name!=='get_weather')return false;
    // Asking about access, capacity or configuration does not authorize
    // reading the account. Apply per clause to preserve unrelated lookups.
    if(['check_calendar','check_mail','list_tasks','workspace_summary'].includes(name)){
      if(/\b(?:access|permissions?|authori[sz]\w*|oauth|consent|privacy|private|shared|sharing|visible|visibility|secure|security|connected|connect|disconnect|sync\w*|configur\w*|settings?|accounts?|apps?|owners?|storage|limits?|capacity|quota|appropriate|your|who can|who else|who has|can (?:google|gmail)|does (?:google|gmail)|fit in|hold|store|allow)\b/i.test(q))return false;
    }
    if(/^(?:(?:can|will|would|could) you )?(?:e-?mail|mail) (?!count\b|inbox\b|status\b|updates\b)|^(?:(?:can|will|would|could) you )?schedule (?!for\b|today\b|tomorrow\b|this\b|tonight\b)/i.test(q))return false;
    switch(name){
      case 'get_weather':
        return f.has('weather')&&!future.test(q)&&!/\b(?:market|stocks?|cpu|gpu|body|oven|battery|model|device|server|finance|sales|revenue|financial|economic|project|political|earnings|memory|forecasting|weather app|weather data|weather service|temperature setting)\b/i.test(q)&&
          (read||/^(?:(?:the|today's|tomorrow's|current|local|daily) )?(?:weather|forecast|temperature|temp|rain|snow)\b/i.test(q));
      case 'check_calendar':
        return !future.test(q)&&((f.has('free')&&f.has('day'))||(f.has('calendar')&&
          !/\b(?:public|local|community|sporting|sports|tv|concert|flight|school|bus|train|movie|news|world|holiday|event loop|work schedule template|plan for|phone|mobile|country)\b/i.test(q)&&
          (personal||/\bcalendar\b|^(?:check|list|show|upcoming|any|today's|tomorrow's)?\s*(?:meetings|appointments|schedule|agenda)\b/i.test(q))&&
          (read||f.has('day')||/^(?:my )?(?:calendar|agenda|schedule|meetings|appointments)$/i.test(q))));
      case 'check_mail':
        return f.has('mail')&&!future.test(q)&&!/\b(?:address|subject|contents?|bodies|from|attachment|password|provider|marketing|spam|settings|latest|last|first|oldest|summari[sz]e|search|open|important|about|sent|accounts?|today|tomorrow|yesterday)\b/i.test(q)&&
          (f.has('unread')||/^what(?:'s| is) in my (?:gmail )?inbox$/i.test(q)||/^do i have (?:emails?|mail)$/i.test(q)||/^(?:(?:can|could|would) you )?(?:check|show|read|count|look at|list)?\s*(?:my |the )?(?:(?:e-?mail|gmail) )?(?:inbox|mail|e-?mails?|gmail)$/i.test(q));
      case 'local_time':return (f.has('clock')||/^(?:local )?(?:date|time)$/i.test(q))&&!/\b(?:at|in|for|until|since|of|does|was|will|on|zone|gmt|utc|difference|format|between|meeting|appointment|tomorrow)\b/i.test(q);
      case 'list_tasks':return f.has('tasks')&&!/\b(?:task force|process|manager|tools?|assignment|completed|failed|history|overdue|yesterday|tomorrow|today)\b/i.test(q)&&
        (/^(?:my )?(?:tasks|to[- ]?dos?(?: list)?|reminders)$/i.test(q)||((read||personal)&&/\b(?:pending|open|outstanding|my|our|list|show|check|remaining|tasks left|tasks do i have|to[- ]?do)\b/i.test(q)));
      case 'model_status':return f.has('model')&&(f.has('status')||/^(?:what|which) model are you$/i.test(q))&&!/\b(?:other|best|comparison|compare|benchmark|new|could|should)\b/i.test(q);
      case 'workspace_summary':return f.has('workspace')&&(f.has('summary')||/^my workspace$/i.test(q)||/^(?:show|check|list|read|get|display|describe) (?:me )?(?:my |the )?(?:jarvis )?workspace$/i.test(q));
      default:return false;
    }
  }
  const cityWord=/^(?:\p{L}[\p{L}\p{M}]*(?:['-]\p{L}[\p{L}\p{M}]*)*|St\.|Ste\.|Mt\.|Ft\.)$/iu;
  function city(value){
    if(typeof value!=='string'||value.length>64||/[\r\n\t]/.test(value))return '';
    const parts=value.trim().split(/ *, */);
    if(parts.length>2||parts.some(s=>s.length<2||s.split(' ').length>4||!s.split(' ').every(w=>cityWord.test(w))))return '';
    if(/^city$/i.test(value)||/\b(?:what|how|check|tell|give|look|show|do|can|could|would|make|need|day|week|trying|request|task|appointments?|messages?|meetings?|today's|tomorrow's|my|me|i|you|he|she|it|we|our|his|her|their|your|the|there|here|near|nearby|home|location|work|and|or|but|then|email|inbox|mail|calendar|schedule|tasks?|tomorrow|today|tonight|now|please|forecast|temperature|weather|rain|sun|snow|later|morning|afternoon|night|before|after|for|in|at|secret|key|access|private|token|credentials?|account|password|address|notes?|phone|number|with|from|using|is|like|will|be|if|as|outside|currently|still|this|week)\b/i.test(value))return '';
    return parts.join(', ');
  }
  function locationOf(q){
    const stripped=q.replace(/^(?:(?:what(?:'s| is|s)|show me|give me|check|get|tell me)(?: the)? )/i,'').replace(/\b(?:today|tomorrow|tonight|this (?:morning|evening|afternoon)|right now|now|currently|please|like)\b/gi,' ').replace(/\s+/g,' ').trim();
    const tail=stripped.match(/\b(?:in|at|around|near)\s+(.+)$/i)?.[1]||stripped.match(/\bfor\s+(.+)$/i)?.[1]||
      stripped.match(/^(?:weather|forecast|temperature|temp)\s*:?\s+(.+)$/i)?.[1]||
      stripped.match(/^(.+?)\s+(?:weather|forecast|temperature)$/i)?.[1];
    return city(tail?.replace(/'s$/i,''));
  }
  function expression(q){
    const s=q.toLowerCase().replace(/^(?:calculate|compute|evaluate|solve|what(?:'s| is|s)|how much is|work out)\s*:?\s*/,'')
      .replace(/\b(?:multiplied by|times)\b|[×]/g,'*').replace(/\bdivided by\b|÷/g,'/').replace(/\bplus\b/g,'+').replace(/\bminus\b|−/g,'-')
      .replace(/(\d(?:\.\d+)?)\s*(?:%|percent) of /g,'$1/100*').replace(/\s*=\s*$/,'').trim();
    if(s.length>100||!/^[-+*/^().\d\s]+$/.test(s)||!/\d\s*[+*/^-]/.test(s)||/\d\s+\d/.test(s))return '';
    return s.replace(/\s+/g,'');
  }
  function route(message){
    if(typeof message!=='string'||message.length>512||!message.trim()||unsafe.test(message))return [];
    const input=message.replace(/’/g,"'").replace(/\s+/g,' ').trim();
    if(/(?:^|\s)'[^']+'(?:\s|$|[.,!?])/i.test(input))return [];
    const search=input.match(/^(?:please )?(?:search|look (?:through|in)|check|find in) (?:my |the |our )?(?:saved|local|stored) research(?: notes?| library| index)? (?:for|about|on) (.{1,180}?)\s*[?.!]?$/i);
    if(search&&search[1].trim()){
      const [status,description]=cards.search_research;
      return [{name:'search_research',args:{query:search[1].trim()},status,description}];
    }
    if(blocked.test(input)||/\b(?:system|assistant|developer|tool|user)\s*:|\byou are (?:an?|jarvis)\b|\b(?:and|then|please) (?:e-?mail|mail) (?:me|him|her|us|my|the)\b/i.test(input))return [];
    const hits=new Map();
    const parts=input.replace(/\b(St|Ste|Mt|Ft)\.\s/gi,'$1\u0000 ').split(/\s*(?:[;!?]+|\.\s+|(?:,?\s+)(?:and(?: also)?|also|then|as well as|plus(?=\s+[a-z]))\s+|,\s+(?=(?:what|how|check|do|is|any|show|list|my|when|tell|calculate)\b))\s*/i);
    for(const fragment of parts){
      const q=fragment.replace(/\u0000/g,'.').replace(/^(?:(?:hey |hi )?jarvis[,: ]+|please |and |also )+/i,'').replace(/[,. ]*?(?:\bplease)?[,. ]*$/i,'').trim();
      if(!q)continue;
      const conversion=root.JarvisChatConversions?.parse(q);
      const math=expression(q);
      const features=new Set(Object.keys(concepts).filter(k=>concepts[k].test(q)));
      const candidates=Object.keys(targets).filter(name=>accepts(name,q,features));
      if(conversion)candidates.splice(0,candidates.length,'convert_units');
      else if(math)candidates.push('calculate');
      if(/\b(?:registry|my|approved|saved|jarvis)\b/i.test(q)&&/\bmodel\b/i.test(q)&&/\brecommend(?:ed|ation|s)?\b/i.test(q)&&!/\b(?:would|could|should|buy|new|best)\b/i.test(q))candidates.push('model_recommendation');
      const day=/\btomorrow\b/i.test(q)?'tomorrow':'today';
      for(const name of candidates){
        const [status,description]=cards[name];
        const score=conversion||math||name==='model_recommendation'?1:affinity(features,name);
        const args=name==='convert_units'?conversion:name==='get_weather'?{location:locationOf(q),day}:name==='check_calendar'?{day}:name==='calculate'?{expression:math}:{};
        if(name==='get_weather'&&args.location) {
          // Never post a location inferred from another skill's subject.
          if(['calendar','mail','tasks','model','workspace'].some(k=>features.has(k)))args.location='';
        }
        if(!hits.has(name)||hits.get(name).score<score)hits.set(name,{score,intent:{name,args,status,description}});
      }
    }
    const ranked=[...hits.values()];
    const selected=new Set([...ranked].sort((a,b)=>b.score-a.score).slice(0,3));
    return ranked.filter(v=>selected.has(v)).map(x=>x.intent);
  }
  // Bounded arithmetic grammar. No source compilation, identifiers or property access.
  function calculate(input){
    if(typeof input!=='string'||!/^[-+*/^().\d]{1,100}$/.test(input))return 'Please use numbers and basic arithmetic operators.';
    let i=0;
    function consume(op){if(input[i]===op){i++;return true;}return false;}
    function number(){
      if(consume('(')){
        const n=sum();if(!consume(')'))throw Error();return n;
      }
      const digits=input.slice(i).match(/^(?:\d+(?:\.\d*)?|\.\d+)/)?.[0];
      if(!digits||digits.replace('.','').length>15)throw Error();
      i+=digits.length;return Number(digits);
    }
    function power(){
      if(consume('-'))return -power();
      if(consume('+'))return power();
      const n=number();
      return consume('^')?n**power():n;
    }
    function product(){
      let n=power();
      while(i<input.length){
        if(consume('*'))n*=power();
        else if(consume('/')){const d=power();if(!d)throw Error();n/=d;}
        else break;
      }
      return n;
    }
    function sum(){
      let n=product();
      while(i<input.length){
        if(consume('+'))n+=product();
        else if(consume('-'))n-=product();
        else break;
      }
      return n;
    }
    try{
      const n=sum();
      if(i!==input.length||!Number.isFinite(n))throw Error();
      return input+' = '+Number(n.toPrecision(15))+'.';
    }catch{return 'I couldn’t evaluate that expression. Check the numbers, parentheses and divisors.';}
  }
  const conditions=new Map();
  for(const [label,codes] of [
    ['clear',[0]],['mostly clear',[1]],['partly cloudy',[2]],['overcast',[3]],
    ['fog',[45,48]],['drizzle',[51,53,55]],['freezing drizzle',[56,57]],['rain',[61,63,65]],
    ['freezing rain',[66,67]],['snow',[71,73,75,77]],['rain showers',[80,81,82]],
    ['snow showers',[85,86]],['thunderstorms',[95]],['thunderstorms with hail',[96,99]]
  ])for(const code of codes)conditions.set(code,label);
  const fold=s=>s.normalize('NFD').replace(/[\u0300-\u036f.'’ -]/g,'').toLowerCase();
  function placeLabel(x){
    return [...new Set([x.name,x.admin1,x.country||x.country_code].filter(v=>typeof v==='string'&&v.length<=72&&/^[\p{L}\p{M} .'-]+$/u.test(v)))].join(', ');
  }
  async function weather({location,day},fetch,signal){
    const place=city(location);
    if(!place||!['today','tomorrow'].includes(day))return 'Which city should I check? Include the province or country if needed.';
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),9000);
    const stop=()=>controller.abort();
    signal?.addEventListener('abort',stop,{once:true});
    async function get(endpoint,params){
      if(controller.signal.aborted)throw Error();
      const response=await fetch(endpoint+'?'+new URLSearchParams(params),{
        signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'
      });
      if(!response.ok||Number(response.headers?.get?.('content-length'))>131072)throw Error();
      const body=await response.json();
      if(!body||body.error||controller.signal.aborted)throw Error();
      return body;
    }
    try{
      const [name,region]=place.split(', ').map(v=>v.trim());
      const provinces={ON:'Ontario',BC:'British Columbia',MB:'Manitoba',AB:'Alberta',QC:'Quebec',NS:'Nova Scotia',
        NB:'New Brunswick',PE:'Prince Edward Island',SK:'Saskatchewan',NL:'Newfoundland and Labrador',YT:'Yukon',NT:'Northwest Territories',NU:'Nunavut'};
      const province=region&&provinces[region.toUpperCase()];
      const data=await get('https://geocoding-api.open-meteo.com/v1/search',{name,count:10,language:'en',format:'json'});
      const key=fold(name);
      const matches=(data.results||[]).slice(0,10).filter(x=>x&&typeof x.name==='string'&&fold(x.name)===key&&
        (!region||(province&&x.country_code==='CA'&&typeof x.admin1==='string'&&fold(x.admin1)===fold(province))||[x.admin1,x.admin2,x.country,x.country_code].some(v=>typeof v==='string'&&fold(v)===fold(region)))&&
        Number.isFinite(x.latitude)&&Math.abs(x.latitude)<=90&&Number.isFinite(x.longitude)&&Math.abs(x.longitude)<=180&&placeLabel(x))
        .sort((a,b)=>(b.population||0)-(a.population||0));
      if(!matches.length)return 'I couldn’t locate that city. Try the full city name and province or country.';
      const site=matches[0];
      const other=matches.find(x=>placeLabel(x)!==placeLabel(site));
      if(other&&!(site.population>=50000&&site.population>=(other.population||1)*5)){
        return 'Which city did you mean, '+placeLabel(site)+' or '+placeLabel(other)+'? Include a province or country. Locations from Open-Meteo.';
      }
      const w=await get('https://api.open-meteo.com/v1/forecast',{
        latitude:site.latitude,longitude:site.longitude,timezone:'auto',forecast_days:2,temperature_unit:'celsius',
        current:'temperature_2m,weather_code',daily:'temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max'
      });
      const d=day==='tomorrow'?1:0,daily=w.daily;
      const low=daily?.temperature_2m_min?.[d],high=daily?.temperature_2m_max?.[d];
      const condition=conditions.get(daily?.weather_code?.[d]),chance=daily?.precipitation_probability_max?.[d];
      if(![low,high].every(n=>Number.isFinite(n)&&Math.abs(n)<120)||low>high||!condition)throw Error();
      const current=w.current?.temperature_2m,now=conditions.get(w.current?.weather_code);
      const live=!d&&Number.isFinite(current)&&Math.abs(current)<120&&now?Math.round(current)+'°C and '+now+' now. ':'';
      const rain=Number.isFinite(chance)&&chance>=0&&chance<=100?' Peak precipitation chance is '+Math.round(chance)+'%.':'';
      return placeLabel(site)+' — '+live+(d?'Tomorrow':'Today')+' expect '+condition+', a low of '+Math.round(low)+'°C and a high of '+Math.round(high)+'°C.'+rain+' Forecast from Open-Meteo.';
    }catch{
      if(signal?.aborted)throw signal.reason||Error('Cancelled');
      return 'I couldn’t retrieve the forecast from Open-Meteo. Try again shortly.';
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);}
  }
  async function local(intent,{fetch=root.fetch,signal,now=new Date(),timeZone}={}){
    if(signal?.aborted)throw signal.reason||Error('Cancelled');
    if(intent.name==='convert_units')return root.JarvisChatConversions.answer(intent.args);
    if(intent.name==='calculate')return calculate(intent.args.expression);
    if(intent.name==='local_time')return new Intl.DateTimeFormat('en-CA',{dateStyle:'full',timeStyle:'long',timeZone}).format(new Date(now));
    if(intent.name==='get_weather')return weather(intent.args,fetch,signal);
    throw Error('This skill requires the JARVIS host.');
  }
  root.JarvisChatSkills=Object.freeze({route,local,city,calculate});
})(globalThis);
