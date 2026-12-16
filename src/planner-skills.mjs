// Load only the registry installed on the gateway host. No skill can grant a tool permission.
import {createHash} from 'node:crypto';
import {openSync,closeSync,fstatSync,readFileSync} from 'node:fs';
import {isAbsolute} from 'node:path';

const bundled = new URL('../runtime/planner-skills/registry.json',import.meta.url);
const hash = text => createHash('sha256').update(text).digest('hex');
const maximumPrefixBytes = 8192;
const keyPattern = /^[a-z][a-z0-9-]{0,39}@[1-9][0-9]{0,5}$/;
const invalid = reason => { throw Error('Invalid planner skill registry: '+reason); };
function stringList(items,limit,pattern) {
  return Array.isArray(items) && items.length<=limit && new Set(items).size===items.length &&
    items.every(item=>typeof item==='string' && pattern.test(item));
}
export function readSkillRegistry(filename=bundled) {
  if(filename!==bundled && (typeof filename!=='string'||!isAbsolute(filename)))invalid('use an absolute local path');
  const fd=openSync(filename,'r');
  try {
    const file=fstatSync(fd);
    if(!file.isFile()||file.size>131072)invalid('select a regular file up to 128 KiB');
    return JSON.parse(readFileSync(fd,'utf8'));
  } finally {closeSync(fd);}
}
export class PlannerSkills {
  constructor(registry=readSkillRegistry()) {
    if(registry?.format!==1||!Array.isArray(registry.skills)||registry.skills.length>128||
        !stringList(registry.active,64,keyPattern))invalid('invalid format or active list');
    this.records=new Map();this.cache=new Map();
    for(const skill of registry.skills){
      const key=skill?.id+'@'+skill?.version;
      if(!keyPattern.test(key)||typeof skill.id!=='string'||!Number.isInteger(skill.version)||
          this.records.has(key)||typeof skill.text!=='string'||!skill.text.trim()||Buffer.byteLength(skill.text)>4096||
          !stringList(skill.terms,32,/^[a-z0-9]{1,30}$/)||!stringList(skill.requires,12,keyPattern)||
          !stringList(skill.tools,32,/^[a-z][a-z0-9_]{0,63}$/))invalid('invalid skill '+key);
      this.records.set(key,{...skill,key});
    }
    this.active=[...registry.active].sort();
    if(new Set(this.active.map(key=>key.split('@')[0])).size!==this.active.length)invalid('select one active revision per skill');
    // Validate even inactive entries so a later rollback cannot activate a broken dependency.
    const checked=new Set(),visiting=new Set();
    const visit=key=>{
      if(checked.has(key))return;
      const skill=this.records.get(key);
      if(!skill||visiting.has(key))invalid('missing or cyclic dependency at '+key);
      visiting.add(key);for(const dep of skill.requires)visit(dep);
      visiting.delete(key);checked.add(key);
    };
    for(const key of [...this.records.keys(),...this.active])visit(key);
  }
  resolve({goal,toolNames,model,mode='selected'}) {
    if(!['selected','full','off'].includes(mode))invalid('unknown selection mode');
    const terms=new Set(goal.toLowerCase().match(/[a-z0-9]+/g)||[]);
    const available=new Set(toolNames);
    const roots=this.active.map(key=>this.records.get(key)).filter(skill=>
      !skill.tools.length||skill.tools.some(tool=>available.has(tool)));
    const score=skill=>skill.terms.reduce((sum,term)=>sum+Number(terms.has(term)),0);
    const chosen=mode==='off'?[]:mode==='full'?roots:roots.filter(skill=>score(skill)>0)
      .sort((a,b)=>score(b)-score(a)||a.key.localeCompare(b.key));
    const included=new Set(),skipped=[];
    let bytes=0;
    for(const root of chosen){
      const branch=new Set(), versions=new Map([...included].map(key=>[this.records.get(key).id,key]));
      const add=key=>{
        if(included.has(key)||branch.has(key))return true;
        const s=this.records.get(key);
        if(versions.has(s.id)&&versions.get(s.id)!==key)return false;
        versions.set(s.id,key);
        if(s.tools.length&&!s.tools.some(tool=>available.has(tool)))return false;
        for(const dep of [...s.requires].sort())if(!add(dep))return false;
        branch.add(key);return true;
      };
      if(!add(root.key)){skipped.push(root.key);continue;}
      let extra=0;
      for(const key of branch)extra+=Buffer.byteLength('['+key+']\n'+this.records.get(key).text)+2;
      if(bytes+extra>maximumPrefixBytes){skipped.push(root.key);continue;}
      for(const key of branch)included.add(key);
      bytes+=extra;
    }
    // Use one dependency-first prefix for the same selected set, even when query rankings differ.
    const ordered=new Set();
    const order=key=>{
      if(ordered.has(key))return;
      for(const dep of [...this.records.get(key).requires].sort())order(dep);
      ordered.add(key);
    };
    for(const key of [...included].sort())order(key);
    const keys=[...ordered];
    const signature=JSON.stringify([model,keys]);
    const existing=this.cache.get(signature);
    if(existing){this.cache.delete(signature);this.cache.set(signature,existing);}
    const text=existing?.text??keys.map(key=>'['+key+']\n'+this.records.get(key).text).join('\n\n');
    const digest=existing?.digest??hash(JSON.stringify([model,text]));
    if(!existing){this.cache.set(signature,{text,digest});if(this.cache.size>128)this.cache.delete(this.cache.keys().next().value);}
    return {text,receipt:{mode,skills:keys,skipped,digest,bytes:Buffer.byteLength(text),assembledFromCache:Boolean(existing)}};
  }
}
