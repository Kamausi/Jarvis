// The same bounded retrieval policy runs over SQLite FTS5 and the portable source list.
// No retrieved text enters a prompt or becomes an instruction.
export function investigate(query,mode,lookup) {
  const modes={quick:[1,3,1],standard:[2,6,2],deep:[3,10,3],forensic:[4,16,4]};
  if(typeof mode!=='string'||!Object.hasOwn(modes,mode)||typeof query!=='string'||query.length>400)throw Error('Choose a search mode and a query of up to 400 characters.');
  const [limit,count,target]=modes[mode];
  const ignore=new Set('the a an in to is about of with and or it on my for how can what when does do find search are us this'.split(' '));
  const words=s=>Array.from(new Set(s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]));
  const terms=words(query).filter(w=>!ignore.has(w)).slice(0,12);
  if(!terms.length)throw Error('Enter at least one topic to investigate.');
  const thesaurus=['agent agents workflow workers supervision supervisor orchestration','memory screenshots screenshot visual pixels','model models inference llama llama.cpp gpu ram vram storage','resume goals checkpoints persistent recovery','review verification typed plans tools tool calls','security vulnerabilities patches safety','search indexing retrieval evidence research','context history compression compact'].map(row=>row.split(' '));
  const related=keys=>Array.from(new Set(thesaurus.filter(row=>row.some(w=>keys.includes(w))).flat().filter(w=>!keys.includes(w)&&!w.includes('.')))).slice(0,12);
  const found=new Map(),steps=[];
  let gaps=terms,results=[],stop='Search budget reached';
  for(let i=0;i<limit;i++){
    const focus=gaps.length?gaps:terms;
    const keys=i===0?terms:i===1?focus:i===2?related(focus):Array.from(new Set([...terms,...related(terms)])).slice(0,20);
    const all=i===0&&terms.length>1;
    const label=['All terms','Missing terms or broader matches','Related concepts','Verified follow-up'][i];
    if(!keys.length)continue;
    const previous=found.size;
    const hits=lookup(keys,all,i===3,count*6);
    for(const row of hits){
      if(row.status==='retracted'||(i===3&&row.status!=='verified'))continue;
      const fields=words(row.title+' '+row.excerpt);
      const matches=terms.filter(w=>fields.includes(w));
      const partial=keys.filter(w=>fields.includes(w));
      if(!partial.length||all&&partial.length!==keys.length)continue;
      const rank=matches.length*10+Math.min(partial.length,3)+(row.status==='verified'?4:0);
      const id=row.url;
      if(!found.has(id)||rank>found.get(id).rank)found.set(id,{...row,matches,rank});
    }
    results=Array.from(found.values()).sort((a,b)=>b.rank-a.rank||a.title.localeCompare(b.title)).slice(0,count);
    const coverage=new Set(results.flatMap(x=>x.matches));
    gaps=terms.filter(w=>!coverage.has(w));
    steps.push({label,added:found.size-previous,keys});
    const reviewed=results.filter(r=>r.status==='verified'&&r.matches.length);
    if(!gaps.length&&reviewed.length>=target&&terms.every(w=>reviewed.some(r=>r.matches.includes(w)))){
      stop='Reviewed coverage target reached';break;
    }
    if(i===1&&limit===2&&previous===found.size)stop='No additional sources';
  }
  if(!results.length)stop='No matching evidence';
  const reviewed=results.filter(r=>r.status==='verified'&&r.matches.length);
  return {mode,steps,results,stop,gaps,unverified:terms.filter(w=>!reviewed.some(r=>r.matches.includes(w))),
    reviewed:reviewed.length,target,terms};
}
