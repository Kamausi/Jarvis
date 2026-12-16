// A local, fixed vocabulary keeps conversion requests separate from ordinary chat.
// Each non-temperature unit has a scale relative to its family's base unit.
(function(root){
  'use strict';
  const units=new Map(),aliases=new Map();
  function group(family,entries){
    for(const [symbol,scale,names] of entries){
      units.set(symbol,{family,scale});
      for(const name of [symbol,...names.split('|')])aliases.set(name.toLowerCase(),symbol);
    }
  }
  group('length',[
    ['mm',.001,'millimeter|millimeters|millimetre|millimetres'],
    ['cm',.01,'centimeter|centimeters|centimetre|centimetres'],
    ['m',1,'meter|meters|metre|metres'],
    ['km',1000,'kilometer|kilometers|kilometre|kilometres|kms'],
    ['in',.0254,'inch|inches'],['ft',.3048,'foot|feet'],['yd',.9144,'yard|yards'],['mi',1609.344,'mile|miles']
  ]);
  group('mass',[
    ['mg',.000001,'milligram|milligrams'],['g',.001,'gram|grams'],['kg',1,'kilogram|kilograms|kgs|kilo|kilos'],
    ['lb',.45359237,'lbs|pound|pounds'],['oz',.028349523125,'ounce|ounces']
  ]);
  group('volume',[
    ['mL',.001,'milliliter|milliliters|millilitre|millilitres'],['L',1,'liter|liters|litre|litres']
  ]);
  group('duration',[
    ['ms',.001,'millisecond|milliseconds'],['s',1,'sec|secs|second|seconds'],['min',60,'mins|minute|minutes'],
    ['h',3600,'hour|hours|hr|hrs'],['d',86400,'day|days'],['wk',604800,'week|weeks']
  ]);
  group('speed',[
    ['km/h',1,'kph|kmh|kilometers per hour|kilometres per hour'],
    ['mph',1.609344,'mi/h|miles per hour'],['m/s',3.6,'meters per second|metres per second']
  ]);
  group('temperature',[
    ['°C',1,'c|celsius|degrees celsius|degree celsius|degrees c|degree c'],
    ['°F',1,'f|fahrenheit|degrees fahrenheit|degree fahrenheit|degrees f|degree f'],['K',1,'kelvin|kelvins']
  ]);

  function valid(value,from,to){
    return typeof value==='string'&&/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)&&value.length<=16&&
      value.replace(/\D/g,'').length<=14&&units.has(from)&&units.has(to)&&
      from!==to&&units.get(from).family===units.get(to).family;
  }
  function parse(text){
    if(typeof text!=='string'||text.length>512||/[\x00-\x1f\x7f]/.test(text))return null;
    const s=text.toLowerCase().replace(/\s+/g,' ').trim().replace(/’/g,"'").replace(/−/g,'-').replace(/° /g,'°')
      .replace(/[!?.]$/,'').replace(/,? please$/,'').replace(/^please /,'');
    // Parse a complete clause, so a quote or instruction containing a number
    // cannot trigger the skill. Both measurement words must be exact aliases.
    const direct=s.match(/^(?:(?:(?:can|could|would|will) you (?:please )?)?convert |what(?:'s| is) |how much is )?([+-]?[\d,.]+) ?([a-z°/ ]+?) (?:in|to|into|as) ([a-z°/ ]+)$/);
    let value,source,target;
    if(direct)[,value,source,target]=direct;
    else{
      const reverse=s.match(/^how (?:much|many) ([a-z°/ ]+?) (?:(?:is|are)(?: there)? (?:in )?|in )([+-]?[\d,.]+) ?([a-z°/ ]+)$/);
      if(!reverse)return null;
      [,target,value,source]=reverse;
    }
    if(value.includes(',')&&!/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value))return null;
    value=value.replace(/,/g,'');
    const from=aliases.get(source),to=aliases.get(target);
    return valid(value,from,to)?{value,from,to}:null;
  }

  const format=digits=>new Intl.NumberFormat('en-CA',{maximumFractionDigits:digits});
  const precise=format(14),rounded=format(2);
  const tiny=new Intl.NumberFormat('en-CA',{maximumSignificantDigits:3});
  function answer(args){
    const {value,from,to}=args||{};
    if(!valid(value,from,to))return 'I couldn’t convert those units.';
    const n=Number(value)||0,unit=units.get(from);
    let result;
    if(unit.family==='temperature'){
      if(n<({'°C':-273.15,'°F':-459.67,K:0})[from])return 'I couldn’t convert that temperature. It is below absolute zero.';
      const c=from==='°C'?n:from==='°F'?(n-32)*5/9:n-273.15;
      result=to==='°C'?c:to==='°F'?c*9/5+32:c+273.15;
      if(Math.abs(result)<1e-12)result=0;
    }else result=n*unit.scale/units.get(to).scale;
    const show=Math.abs(result)<1?tiny:rounded;
    return precise.format(n)+' '+from+' is '+show.format(result)+' '+to+'.';
  }
  root.JarvisChatConversions=Object.freeze({parse,answer});
})(globalThis);
