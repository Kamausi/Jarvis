// Portable, in-memory nearest-neighbour index. A distribution is never a Theta vector.
(function(root){
  'use strict';
  const hash=/^[a-f0-9]{64}$/, uint=n=>Number.isSafeInteger(n)&&n>=0;
  function ensure(ok){if(!ok)throw Error('Invalid or incompatible checkpoint report.');}
  function vector(v,width){
    ensure(Array.isArray(v)&&v.length===width&&v.every(Number.isFinite)&&Math.abs(Math.hypot(...v)-1)<.0001);
    return v.slice();
  }
  function record(raw){
    ensure(raw&&typeof raw.name==='string'&&raw.name.trim()&&raw.name.length<=300&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(raw.name));
    const {format,name,checkpointId,encoderId,seconds,tokens,windows}=raw;
    if(format==='jarvis.theta.v1'){
      ensure([checkpointId,encoderId].every(h=>typeof h==='string'&&hash.test(h))&&uint(tokens)&&tokens>0&&uint(windows)&&windows>0&&Number.isFinite(seconds)&&seconds>=0);
      return {format,name,checkpointId,encoderId,seconds,tokens,windows,vector:vector(raw.vector,128)};
    }
    const {sha256,structureHash,tensors,parameters,bytes,floatParameters,dtypes,blocks256,summaryVector}=raw;
    ensure(format==='jarvis.stats.v1'&&[sha256,structureHash].every(h=>typeof h==='string'&&hash.test(h)));
    ensure([tensors,parameters,bytes,floatParameters,blocks256].every(uint)&&floatParameters<=parameters&&tensors>0);
    ensure(dtypes&&typeof dtypes==='object'&&!Array.isArray(dtypes)&&Object.keys(dtypes).every(k=>/^(?:BF16|F16|F32|F64|BOOL|[IU](?:8|16|32|64))$/.test(k)&&uint(dtypes[k])));
    ensure(Object.values(dtypes).reduce((n,count)=>n+count,0)===tensors);
    ensure(floatParameters?Array.isArray(summaryVector):summaryVector===null);
    return {format,name,sha256,structureHash,tensors,parameters,bytes,floatParameters,dtypes:{...dtypes},blocks256,
      summaryVector:floatParameters?vector(summaryVector,65):null};
  }
  const id=r=>r.encoderId?r.encoderId+':'+r.checkpointId:'stats:'+r.sha256;
  const features=r=>r.encoderId?r.vector:r.summaryVector;
  const cosine=(a,b)=>Math.min(1,Math.max(-1,a.reduce((sum,v,i)=>sum+v*b[i],0)/(Math.hypot(...a)*Math.hypot(...b))));
  function nearest(records,ref){
    if(!features(ref))return [];
    return records.filter(r=>id(r)!==id(ref)&&features(r)&&r.encoderId===ref.encoderId&&r.format===ref.format)
      .map(r=>({record:r,score:cosine(features(ref),features(r))}))
      .sort((a,b)=>b.score-a.score||id(a.record).localeCompare(id(b.record)));
  }
  function parse(o){
    const rows=o?.format==='jarvis.weight-index.v1'?o.records:[o];
    ensure(Array.isArray(rows)&&rows.length>0&&rows.length<=128);
    return rows.map(record);
  }
  root.JarvisWeightIndex=Object.freeze({record,id,parse,nearest});
})(globalThis);
