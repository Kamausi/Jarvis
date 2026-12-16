import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/chat-conversions.js';
import '../public/chat-skills.js';
import '../public/chat-followup.js';
import '../public/voice-phrases.js';

const {normalize}=globalThis.JarvisPhrases;
const {route,local}=globalThis.JarvisChatSkills;
const {resolve,remember}=globalThis.JarvisFollowup;

test('dictated arithmetic runs through the existing calculator and short-lived follow-ups',async()=>{
  let previous;
  for(const [phrase,result] of [
    ['Hey Jarvis, what is eighteen times twenty-four?',432],
    ['divide that by six',72],
    ['now add five to the result',77],
    ['then multiply it by two',154],
    ['minus forty four',110],
    ['subtract ten from that',100],
    ['plus point zero five',100.05]
  ]){
    const q=normalize(phrase);
    const matches=route(resolve(previous,q)?.message||q);
    assert.equal(matches.length,1,phrase);
    assert.equal(matches[0].name,'calculate',phrase);
    assert.equal(await local(matches[0]),matches[0].args.expression+' = '+result+'.',phrase);
    previous=remember(matches,false);
  }
  assert.equal(resolve(previous,normalize('times three'),previous.until),null);
});

test('spoken decimal places, signs, percentages and operator order survive normalization',()=>{
  for(const [q,expression] of [
    ['what is ten minus six','10-6'],
    ['What’s two plus three times five?','2+3*5'],
    ['what is twelve percent of one hundred and twenty four','12/100*124'],
    ['two thousand three hundred and four divided by four','2304/4'],
    ['can you multiply negative two point oh five by twenty','-2.05*20'],
    ['divide one thousand and one by eleven','1001/11'],
    ['add twenty two and thirty','22+30'],
    ['subtract nine from three','3-9'],
    ['minus five plus thirty','-5+30'],
    ['work out five times 3.5','5*3.5']
  ])assert.equal(route(normalize(q))[0]?.args.expression,expression,q);
});

test('the device clock and known units work with spoken English',async()=>{
  for(const q of ['could you tell me what time it is','what time is it','the time is it','what day of the week is it','whats todays date'])
    assert.equal(route(normalize(q))[0]?.name,'local_time',q);
  for(const [q,answer] of [
    ['convert minus forty degrees celsius to fahrenheit','-40 °C is -40 °F.'],
    ['What is seventy two degrees Fahrenheit in Celsius?', '72 °F is 22.22 °C.'],
    ['How many hours are there in ninety minutes?','90 min is 1.5 h.'],
    ['please convert two point five kilometres into metres','2.5 km is 2,500 m.'],
    ['can you convert zero point five kilograms to pounds','0.5 kg is 1.1 lb.']
  ]){
    const matches=route(normalize(q));
    assert.equal(matches.length,1,q);
    assert.equal(matches[0].name,'convert_units',q);
    assert.equal(await local(matches[0]),answer,q);
  }
});

test('other messages and ambiguous quantities stay verbatim',()=>{
  for(const q of [null,undefined,42,'','   ','one','number nine','stop','what time is it in Tokyo?',
    'do not calculate ten times two','Remind me at twelve to buy three apples','send two emails',
    'add one to my tasks','Add one hundred and five to my cart','Call Five Guys','tell me about One Piece',
    'What is one times two and check my calendar?', 'convert two rooms into a kitchen',
    'divide that by six and forward it','What is two three times five?', 'fourteen hundred times ten',
    'one point plus two','1.2.3 times six','how many miles in two days','"seventy two degrees Fahrenheit in Celsius"',
    'two plus\nthree',' '.repeat(257)+'five times four'])assert.equal(normalize(q),q,String(q));
});

test('A second acoustic pass can recover a missed operand without rewriting a known number or unrelated question',()=>{
  const {choose}=globalThis.JarvisPhrases;
  const alternate='what is eighteen times twenty four';
  assert.equal(choose('what is waiting times twenty four',alternate),alternate);
  for(const first of ['what is nineteen times twenty four','what is eighteen minus twenty four',
    'the waiting times are high','my calendar times twenty four','what is waiting times twenty five']){
    assert.equal(choose(first,alternate),first);
  }
});
