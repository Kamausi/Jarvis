import test from 'node:test';
import assert from 'node:assert/strict';
import '../public/chat-conversions.js';

const {parse,answer}=globalThis.JarvisChatConversions;

test('only the explicit quantity and units enter the conversion schema',()=>{
  for(const q of ['72°F to Celsius','Can you convert 72 degrees Fahrenheit into °C?',
    'What’s 72F in C?', 'How many degrees Celsius is 72 °F?', 'Please convert 72 ° F to C, please.']){
    assert.deepEqual(parse(q),{value:'72',from:'°F',to:'°C'},q);
    assert.equal(answer(parse(q)),'72 °F is 22.22 °C.');
  }
  assert.deepEqual(parse('How many inches are there in 1,500 feet?'),{value:'1500',from:'ft',to:'in'});
});

test('offline answers cover Canadian and US spellings, signed values, large and tiny measurements',()=>{
  for(const [q,result] of [
    ['What is 10 kilometres in miles?', '10 km is 6.21 mi.'],
    ['How many miles is 10 km?', '10 km is 6.21 mi.'],
    ['1 mile in meters', '1 mi is 1,609.34 m.'],
    ['1 in in cm', '1 in is 2.54 cm.'],
    ['1 millimetre to km', '1 mm is 0.000001 km.'],
    ['.5kg to lbs', '0.5 kg is 1.1 lb.'],
    ['5 pounds to kilograms', '5 lb is 2.27 kg.'],
    ['−40C to Fahrenheit', '-40 °C is -40 °F.'],
    ['0 degrees Celsius in kelvin','0 °C is 273.15 K.'],
    ['32°F to C','32 °F is 0 °C.'],
    ['1,500 mL in litres','1,500 mL is 1.5 L.'],
    ['65 mph in km/h','65 mph is 104.61 km/h.'],
    ['90 minutes in hours','90 min is 1.5 h.'],
    ['2 days into seconds','2 d is 172,800 s.']
  ])assert.equal(answer(parse(q)),result,q);
});

test('unsupported, malformed and indirect conversions do not claim ordinary chat',()=>{
  for(const q of [
    null,{},123,undefined,'','What does 72°F mean?','What is 50 CAD in USD?', '1 kg to km', '2x3 m to cm',
    'Convert 2 m to m','60 degrees in C','1,5 km to mi','12.345.678 ft to miles','1e8 ft to m',
    '12345678901234567890 kg to lb','1/2 kg to lb','NaN km to m','10 cups to ml','1 gallon to litres',
    'Do not convert 72°F to C','Can you explain how to convert 72°F to C?', '"13 km in mi"',
    'Convert 3 feet to cm and check my calendar','Show 4 km in miles using Python','10 kg to lb\nhello',
    '10 kg to constructor','10 kg to __proto__','10 kg to lb<script>', ' '.repeat(513)+'10 kg to lb'
  ])assert.equal(parse(q),null,String(q));
});

test('handler checks its own input and never echoes malformed arguments',()=>{
  for(const args of [null,undefined,{from:'km',to:'kg',value:'3'},{from:'km',to:'m',value:'1/3'},
    {from:'km',to:'m',value:2},{from:'constructor',to:'m',value:'2'},
    {from:'km',to:'m',value:'<script>'}])assert.match(answer(args),/^I couldn’t convert those units\.$/);
  assert.match(answer(parse('Convert -500°F to Celsius')),/below absolute zero/);
});
