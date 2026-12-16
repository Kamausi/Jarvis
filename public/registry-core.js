// Device records describe claims. The authenticated host has a separate store and gate.
(function(root){
  'use strict';
  const hash=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
  const count=x=>x===null||(Number.isSafeInteger(x)&&x>=0);
  const metric=x=>Number.isFinite(x)&&x>=0;
  function check(ok,why){if(!ok)throw Error(why||'Malformed registry record.');}
  function label(s,n=100){
    check(typeof s==='string'&&s.trim().length>0&&s.length<=n&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s),'Enter a short, single-line label.');
    return s.trim();
  }
  function report(raw){
    check(raw&&hash(raw.suiteHash),'Provide the SHA-256 of the ordered evaluation suite.');
    const {suiteHash,passed,p95Ms,peakMiB,at}=raw;
    check(typeof passed==='string'&&/^[01]{1,8192}$/.test(passed),'Expected 1–8,192 ordered pass/fail bits.');
    check(metric(p95Ms)&&(peakMiB===null||metric(peakMiB)),'Check the latency and memory measurements.');
    check(typeof at==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(at)&&Number.isFinite(Date.parse(at)),'Use a UTC timestamp.');
    const iso=new Date(at).toISOString();
    check(iso.slice(0,19)===at.slice(0,19),'Invalid calendar date.');
    return {suiteHash,suite:label(raw.suite),passed,p95Ms,peakMiB,hardware:label(raw.hardware,180),at:iso};
  }
  function compare(before,after){
    check(before&&after&&hash(before.suiteHash)&&before.suiteHash===after.suiteHash,'Choose the same frozen suite.');
    const c=root.jarvisRegressionCounts(before.passed,after.passed);
    const losses=[],fixes=[];
    for(let i=0;i<c.cases;i++)if(before.passed[i]!==after.passed[i])(before.passed[i]==='1'?losses:fixes).push(i+1);
    return {...c,losses,fixes,improved:!c.regressions&&c.gains>0};
  }
  function normalize(rows){
    check(Array.isArray(rows)&&rows.length<=128,'Save up to 128 checkpoints.');
    const seen=new Map(),widths=new Map();
    const clean=rows.map(r=>{
      check(r&&hash(r.id)&&!seen.has(r.id),'Invalid or repeated checkpoint ID.');
      check((r.parentId===null||hash(r.parentId))&&count(r.bytes)&&count(r.parameters)&&count(r.minimumMiB));
      check(Array.isArray(r.reports)&&r.reports.length<=32,'Keep up to 32 reports per checkpoint.');
      const times=new Set();
      const reports=r.reports.map(report).sort((a,b)=>a.at.localeCompare(b.at));
      for(const m of reports){
        const key=m.suiteHash+m.at;
        check(!times.has(key),'This run has already been recorded.');
        times.add(key);
        check(!widths.has(m.suiteHash)||widths.get(m.suiteHash)===m.passed.length,'Case count changed for a frozen suite.');
        widths.set(m.suiteHash,m.passed.length);
      }
      const item={id:r.id,name:label(r.name,300),role:label(r.role),family:label(r.family),parentId:r.parentId,origin:label(r.origin),
        bytes:r.bytes,parameters:r.parameters,minimumMiB:r.minimumMiB,reports};
      seen.set(r.id,item);
      return item;
    });
    for(const item of clean){
      const path=new Set([item.id]);
      let next=item.parentId;
      while(next!==null){
        check(seen.has(next),'A linked parent is missing.');
        check(!path.has(next),'A checkpoint cannot be its own ancestor.');
        path.add(next);next=seen.get(next).parentId;
      }
    }
    return clean;
  }
  function attach(rows,id,data){
    check(hash(id)&&data?.format==='jarvis.registry.report.v1'&&data.checkpointId===id&&rows.some(r=>r.id===id),'This report does not match the selected checkpoint.');
    return normalize(rows.map(r=>r.id===id?{...r,reports:[...r.reports,report(data.report)]}:r));
  }
  function storage(getStore){
    const key='jarvis.checkpointMetadata.v1';
    let snapshot;
    function read(){
      snapshot=undefined;
      const raw=getStore().getItem(key);
      check(raw===null||raw.length<=2000000,'Saved registry exceeds its size limit.');
      const rows=normalize(raw===null?[]:JSON.parse(raw));
      snapshot=raw;return rows;
    }
    function write(rows){
      const clean=normalize(rows),raw=JSON.stringify(clean);
      check(raw.length<=2000000,'Device registry is full. Export and remove older entries first.');
      const store=getStore();
      check(snapshot!==undefined&&snapshot===store.getItem(key),'Saved data changed. Reopen Saved and try again.');
      try{store.setItem(key,raw);}catch{throw Error('Storage is unavailable or full. Nothing was saved.');}
      snapshot=raw;return clean;
    }
    return {read,write};
  }
  root.JarvisRegistry=Object.freeze({compare,normalize,attach,storage});
})(globalThis);
