/** Typed, deterministic System-One matcher. Does NOT claim to be Jev or a trained model. */
const stop=new Set('a an the is are i we my for of from to in on our with as and or that it every everyone keeps now their user users'.split(' '));
const words=s=>new Set(String(s).toLowerCase().match(/[a-z0-9]{2,}/g)?.filter(w=>!stop.has(w))||[]);
const bounded=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n;
export function rankCandidates(query,candidates,{threshold=.84}={}){
 if(!bounded(query,12000)||!Array.isArray(candidates)||!candidates.length||candidates.length>255||!Number.isFinite(threshold)||threshold<.5||threshold>1)throw Error('Invalid decision request');
 const seen=new Set();const q=words(query);
 const ranked=candidates.map(c=>{if(!c||!bounded(c.id,70)||!/^[a-zA-Z0-9_-]+$/.test(c.id)||seen.has(c.id)||!bounded(c.text,5000))throw Error('Invalid candidate');seen.add(c.id);
 const t=words(c.text),overlap=[...q].filter(x=>t.has(x));const score=overlap.length/Math.max(1,Math.sqrt(q.size*t.size));return {id:c.id,score:Number(score.toFixed(4)),evidence:overlap.slice(0,12)};
 }).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
 const top=ranked[0],runner=ranked[1]?.score||0;
 const confidence=Number(Math.min(.79,top.score*.75+Math.max(0,top.score-runner)*.15).toFixed(4));
 const choice=top.score<.13?'none':top.id;
 return {engine:'local-lexical',choice,confidence,threshold,reviewRequired:choice==='none'||confidence<threshold,candidates:ranked,reason:'Lexical similarity is a candidate shortlist, not calibrated model confidence.'};
}
export function routeTriage(query,candidates){const result=rankCandidates(query,candidates);return {...result,canWrite:false,approvalRequired:true};}
export function assembleContext(records,budget=4096){if(!Array.isArray(records)||records.length>100||!Number.isInteger(budget)||budget<80||budget>64000)throw Error('Invalid context budget');
 let remaining=budget;const used=[],skipped=[],parts=[];
 for(const r of records){if(!r||!bounded(r.id,100)||typeof r.content!=='string')throw Error('Invalid context source');const fragment=`[${r.id}]\n${r.content}\n`;if(fragment.length<=remaining){used.push(r.id);parts.push(fragment);remaining-=fragment.length;}else skipped.push(r.id);}
 return {content:parts.join(''),used,skipped,budget,remaining};}
