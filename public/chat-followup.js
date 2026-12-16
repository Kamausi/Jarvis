// One short-lived continuation per open chat. Keep only typed, validated
// parameters. Model responses, event names and saved messages cannot set them.
(function(root){
  'use strict';
  const {route,city,calculate}=root.JarvisChatSkills;
  const lifetime=5*60*1000;
  const known=new Set(('St. Thomas|St Thomas|London|Toronto|Ottawa|Winnipeg|Montreal|Montréal|Quebec City|Calgary|Halifax|Edmonton|Windsor|Brampton|Mississauga|Hamilton|Kitchener|Waterloo|Guelph|Vancouver|Victoria|Regina|Saskatoon|New York|New York City|Paris|Berlin|Tokyo|Chicago|Los Angeles|Sydney|San Francisco|Miami|Boston|Seattle|Detroit').toLowerCase().split('|'));
  function remember(matches,connected,now=Date.now()){
    if(!matches?.length)return null;
    const weather=matches.find(i=>i.name==='get_weather')?.args;
    const calendar=connected&&matches.some(i=>i.name==='check_calendar');
    const expression=matches.length===1&&matches[0].name==='calculate'&&matches[0].args.expression;
    const validMath=expression&&calculate(expression).startsWith(expression+' = ');
    if(!weather&&!calendar&&!validMath)return null;
    return Object.freeze({until:now+lifetime,calendar,
      weather:weather?Object.freeze({location:city(weather.location),day:weather.day}):null,
      expression:validMath?expression:''});
  }
  function math(q,expr){
    const value='(-?(?:\\d+(?:\\.\\d+)?|\\.\\d+))';
    const pair=q.match(new RegExp('^(?:now )?(?:divide (?:it|that|the result) by|divided by|/|÷) *'+value+'$','i'));
    let op='/',n=pair?.[1];
    if(!n){
      const m=q.match(new RegExp('^(?:now )?(multiply (?:it|that|the result) by|times|multiplied by|plus|minus|[+*×-]) *'+value+'$','i'));
      const rev=q.match(new RegExp('^(?:now )?(?:add '+value+' to|subtract '+value+' from) (?:it|that|the result)$','i'));
      if(m){op=/^(?:plus|\+)$/i.test(m[1])?'+':/^(?:minus|-)$/i.test(m[1])?'-':'*';n=m[2];}
      else if(rev){op=rev[1]?'+':'-';n=rev[1]||rev[2];}
      else return '';
    }
    const resolved='Calculate ('+expr+')'+op+n;
    return route(resolved)[0]?.name==='calculate'?resolved:'';
  }
  function resolve(previous,text,now=Date.now()){
    if(!previous||now>=previous.until||typeof text!=='string'||text.length>100||/[\r\n]/.test(text))return null;
    let q=text.trim().replace(/^(?:and |then )/i,'').replace(/[?!.]+$/,'').replace(/,? please$/i,'').trim();
    if(previous.expression){
      const message=math(q,previous.expression);
      return message?{message}:null;
    }
    const {weather,calendar}=previous;
    if(previous.pendingDay&&/^(?:both|(?:my )?(?:calendar|schedule|meetings)|(?:the )?(?:weather|forecast))$/i.test(q))q+=' '+previous.pendingDay;
    const d=q.match(/^(?:(?:what|how) about |for )?(?:(both|(?:my )?(?:calendar|schedule|meetings)|(?:the )?(?:forecast|weather)) (?:for )?)?(today|tomorrow)$/i);
    if(d){
      const which=(d[1]||'').toLowerCase(),day=d[2].toLowerCase();
      const wantCalendar=!which||which==='both'||/calendar|meetings|schedule/.test(which);
      const wantWeather=!which||which==='both'||/weather|forecast/.test(which);
      if(!which&&weather&&calendar)return {clarify:'Do you mean the weather, your calendar or both for '+day+'?',pendingDay:day};
      const parts=[];
      if(weather&&wantWeather)parts.push('Weather'+(weather.location?' in '+weather.location:'')+' '+day);
      if(calendar&&wantCalendar)parts.push('Check my calendar '+day);
      return parts.length?{message:parts.join(' and ')}:null;
    }
    if(!weather)return null;
    // Accept an explicit location, or a short known city when we just
    // requested one. Never forward arbitrary chat text to a geocoder.
    const match=q.match(/^(?:(?:what|how) about )?(?:in|for) (.+?)(?: (today|tomorrow))?$/i);
    const named=q.match(/^(?:(?:what|how) about )?(.+?)(?: (today|tomorrow))?$/i);
    const place=city((match||named)?.[1]);
    if(!place||/\b(?:cancel|stop|quit|skip|later|another|anything|no|yes|hello|help|thanks|nevermind|okay|ok|manager|plans|business|details|file|appointments?|revenue|savings|salary|taxes|birthday|reminders?|gmail|meetings?|tasks?|calendar|account|news|your|settings|privacy|security|instead|unread|yesterday|next|last|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(place))return null;
    const simple=place.split(', ')[0].toLowerCase();
    const refine=place.includes(', ')&&simple===weather.location.split(', ')[0].toLowerCase();
    const isKnown=known.has(simple)&&(!place.includes(',')||/^(?:ON|Ontario|Canada|BC|British Columbia|Alberta|Manitoba|Québec|Quebec|UK|England|United Kingdom|USA|US|United States)$/i.test(place.split(', ')[1]));
    if(!isKnown){
      // A bare name could also be an unrelated new topic. Keep it on
      // device until the user explicitly chooses the forecast action.
      if(match||refine||(!weather.location&&/^\p{Lu}[\p{L}.'-]*(?:,? \p{Lu}[\p{L}.'-]*){0,3}$/u.test(place)))
        return {confirm:place,day:(match||named)[2]?.toLowerCase()||weather.day};
      return null;
    }
    if(weather.location&&!match&&!refine&&!/^(?:what|how) about /i.test(q))return null;
    const day=(match||named)[2]?.toLowerCase()||weather.day;
    const message='Weather in '+place+' '+day;
    const next=route(message);
    return next.length===1&&next[0].name==='get_weather'&&next[0].args.location===place?{message}:null;
  }
  root.JarvisFollowup=Object.freeze({remember,resolve});
})(globalThis);
