// English dictation can spell out every number. Rewrite whole, unambiguous
// questions only. Names, tasks, quotations and ordinary chat stay verbatim.
(function(root){
  'use strict';
  const small='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
  const tens='twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
  const digits=small.slice(0,10);
  const digit=w=>/^[0-9]$/.test(w)?Number(w):digits.indexOf(w);

  // Return the first unused token as well as the value. Adjacent number
  // words that do not form a single quantity cannot disappear into a sum.
  function number(words,start){
    let i=start;
    const take=w=>words[i]===w&&++i;
    const negative=take('negative');
    function group(){
      const first=digit(words[i]);
      let value=0;
      if(first>0&&words[i+1]==='hundred'){
        value=first*100;i+=2;
        if(words[i]==='and'&&(small.indexOf(words[i+1])>0||tens.includes(words[i+1])))i++;
      }
      const teen=small.indexOf(words[i]),ten=tens.indexOf(words[i]);
      if(teen>0){value+=teen;i++;}
      else if(ten>=0){
        value+=10*(ten+2);i++;
        if(digit(words[i])>0)value+=digit(words[i++]);
      }
      return value;
    }
    let value;
    if(/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(words[i])){
      value=words[i++];
      if(negative&&/^[+-]/.test(value))return null;
    }else if(take('zero'))value='0';
    else{
      let n=group();
      if(n&&take('thousand')){
        n*=1000;
        if(words[i]==='and'&&(small.indexOf(words[i+1])>0||tens.includes(words[i+1])))i++;
        n+=group();
      }
      if(!n&&words[i]!=='point')return null;
      value=String(n);
    }
    if(!value.includes('.')&&take('point')){
      const first=i;
      let fraction='';
      while(digit(words[i])>=0||words[i]==='oh'){
        fraction+=words[i]==='oh'?'0':digit(words[i]);
        i++;
      }
      if(i===first)return null;
      value+='.'+fraction;
    }
    return {value:(negative?'-':'')+value,end:i};
  }

  function normalize(text){
    if(typeof text!=='string'||text.length>256||/[\x00-\x1f\x7f]/.test(text))return text;
    const s=text.toLowerCase().trim().replace(/’/g,"'").replace(/\s+/g,' ')
      .replace(/^(?:hey |hi )?jarvis,? /,'').replace(/^please /,'').replace(/[.?!]$/,'').replace(/,? please$/,'')
      .replace(/^whats /,'what is ')
      .replace(/\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(?=one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b)/g,'$1 ');
    if(/^(?:(?:can|could|would) you )?(?:tell me (?:the |what )?time(?: it is)?|(?:what |the )?time is it|what(?:'s| is) (?:the )?(?:local )?time)(?: right now| now)?$/.test(s))return 'What time is it?';
    if(/^(?:what(?:'s| is) (?:today'?s|the) date|what (?:day|date) is (?:it|today)|what day of the week is it)(?: today)?$/.test(s))return 'What is the date today?';

    const q=s.replace(/^(?:can|could|would|will) you (?:please )?/,'');
    const words=q.split(' ');
    const tokens=[];
    let hasNumber=false;
    for(let i=0;i<words.length;){
      const n=number(words,i);
      if(n){tokens.push(n.value);i=n.end;hasNumber=true;}
      else tokens.push(words[i++]);
    }
    if(!hasNumber)return text;
    const candidate=tokens.join(' ');
    // Use exactly the existing unit vocabulary and family checks.
    const conversion=candidate.replace(/\bminus (?=\d|\.\d)/,'-');
    if(root.JarvisChatConversions?.parse(conversion))return conversion;
    const value='[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)';
    const follow=candidate.replace(/^(?:and |then )/,'').replace(/^now /,'');
    if(new RegExp('^(?:(?:(?:divide|multiply) (?:it|that|the result) by|divided by|multiplied by|plus|minus|times) '+value+'|(?:add '+value+' to|subtract '+value+' from) (?:it|that|the result))$').test(follow))return follow;

    const math=candidate.replace(/^(?:calculate|compute|evaluate|solve|what(?:'s| is)|how much is|work out) /,'')
      .replace(/^minus (?=\d|\.\d)/,'-');
    const request=math.match(new RegExp('^(multiply|divide|add|subtract) ('+value+') (by|to|and|from) ('+value+')$'));
    if(request){
      const [,verb,a,link,b]=request;
      if(verb==='subtract'&&link==='from')return 'Calculate '+b+' minus '+a;
      if(verb==='add'&&(link==='to'||link==='and'))return 'Calculate '+a+' plus '+b;
      if(verb==='divide'&&link==='by')return 'Calculate '+a+' divided by '+b;
      if(verb==='multiply'&&link==='by')return 'Calculate '+a+' times '+b;
    }
    const op='(?:plus|minus|times|multiplied by|divided by|percent of|[+*/×÷-])';
    return new RegExp('^'+value+'(?: '+op+' '+value+')+$').test(math)?'Calculate '+math:text;
  }
  // A grammar decoder may recover a single lost number. Never replace a
  // known operand or operator, change word count, or accept a partial match.
  function choose(text,alternate){
    if(typeof alternate!=='string'||!alternate||text.length>160||alternate.length>160||
      !/\b(?:times|plus|minus|divided by|multiplied by)\b/.test(text)||
      !/^(?:what is |calculate |how much is )/.test(text)||normalize(text)!==text)return text;
    const a=text.split(' '),b=alternate.split(' ');
    if(a.length!==b.length||!normalize(alternate).startsWith('Calculate '))return text;
    const numeric=w=>small.includes(w)||tens.includes(w)||['hundred','thousand'].includes(w);
    let edits=0;
    for(let i=0;i<a.length;i++){
      if(a[i]===b[i])continue;
      if(++edits>1||numeric(a[i])||!numeric(b[i])||
        /^(?:point|minus|plus|negative|times|by|divided|multiplied|and)$/.test(a[i]))return text;
    }
    return alternate;
  }
  root.JarvisPhrases=Object.freeze({normalize,choose});
})(globalThis);
