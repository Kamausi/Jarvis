import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

export const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
export const digest=data=>'sha256:'+createHash('sha256').update(data).digest('hex');
export function string(value,limit=2048) {
  if(typeof value!=='string'||!value||value.length>limit||/[\x00-\x1f\x7f]/.test(value))throw Error('Invalid identifier or text.');
  return value;
}
export function canonical(v) {
  if(Array.isArray(v))return v.map(canonical);
  if(!object(v))return v;
  return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
}
export function summarizeSkill(entry) {
  const uri=string(entry?.uri);
  if(!object(entry.frontmatter))throw Error('Invalid skill metadata.');
  const name=string(entry.frontmatter.name,120);
  if(typeof entry.frontmatter.description!=='string')throw Error('Invalid skill description.');
  let files=null;
  if(entry.resources!=='dynamic') {
    if(!Array.isArray(entry.resources)||!entry.resources.length||entry.resources.length>512)throw Error('Invalid skill manifest.');
    files=entry.resources.map(f=>{
      if(!/^sha256:[a-f0-9]{64}$/.test(f.digest)||!Number.isSafeInteger(f.size)||f.size<0)throw Error('Invalid skill digest or size.');
      return {uri:string(f.uri),digest:f.digest,size:f.size};
    }).sort((a,b)=>a.uri<b.uri?-1:a.uri>b.uri?1:0);
    if(!files.some(f=>f.uri===uri)||new Set(files.map(f=>f.uri)).size!==files.length)throw Error('Missing or duplicate skill file.');
  }
  const fingerprint=digest(JSON.stringify(canonical({uri,frontmatter:entry.frontmatter,files})));
  return {uri,name,description:entry.frontmatter.description.slice(0,400),fingerprint,files};
}
export function verifyPreview(entry,fileUri,reply) {
  const skill=summarizeSkill(entry);
  const file=skill.files?.find(f=>f.uri===fileUri);
  if(!file || file.size>128*1024)throw Error('Only manifest-listed text files up to 128 KiB can be reviewed.');
  const part=reply.contents?.[0];
  if(reply.resultType!=='complete'||reply.contents?.length!==1||part?.uri!==fileUri)throw Error('Unexpected resource response.');
  let bytes;
  if(typeof part.text==='string'&&part.blob===undefined) bytes=Buffer.from(part.text);
  else if(typeof part.blob==='string'&&part.text===undefined&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(part.blob)) bytes=Buffer.from(part.blob,'base64');
  else throw Error('Invalid skill file content.');
  if(bytes.length!==file.size || digest(bytes)!==file.digest)throw Error('Skill bytes differ from the reviewed manifest.');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  if(text.includes('\0'))throw Error('Only text can be reviewed.');
  // Preview supports a small plain-string frontmatter subset. Reject other YAML syntax
  // instead of interpreting aliases, tags or nested data with a partial YAML parser.
  if(fileUri===entry.uri) {
    const block=/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    if(!block)throw Error('Missing skill frontmatter.');
    const fields=Object.create(null);
    for(const line of block[1].split(/\r?\n/)) {
      if(!line.trim())continue;
      const m=/^([a-zA-Z][a-zA-Z0-9_-]{0,80}): +([^\s].*?)\s*$/.exec(line);
      if(!m||/^[\[\]{}&*!|>@`#"'%,?:-]|\s#|:[\s]|^(?:true|false|null|~|[\d.+-]+)$/i.test(m[2])||Object.hasOwn(fields,m[1]))throw Error('This skill uses YAML outside the supported plain-string preview format.');
      fields[m[1]]=m[2];
    }
    if(!isDeepStrictEqual(canonical(fields),canonical(entry.frontmatter)))throw Error('Skill frontmatter differs from its entry.');
  }
  return {uri:fileUri,digest:file.digest,size:file.size,text};
}

export function questions(raw={}) {
  if(!object(raw)||Object.keys(raw).length>8)throw Error('Unsupported input requests.');
  return Object.entries(raw).map(([key,v])=>{
    string(key,160);
    if(v?.method!=='elicitation/create'||(v.params?.mode??'form')!=='form')throw Error('The server requested an unsupported input method.');
    const schema=v.params?.requestedSchema;
    const fields=Object.entries(object(schema?.properties)?schema.properties:{});
    const required=Array.isArray(schema?.required)?schema.required:[];
    // Only explicit booleans or pre-defined choices can leave this interface.
    let supported=schema?.type==='object'&&fields.length<=8 && required.every(k=>fields.some(([name])=>name===k)) &&
      !Object.keys(schema||{}).some(k=>!['$schema','type','title','description','properties','required','additionalProperties'].includes(k));
    const options=fields.map(([name,field])=>{
      string(name,80);
      const title=String(field?.title||name).slice(0,160);
      const simple=object(field)&&Object.keys(field).every(k=>['type','title','description','enum'].includes(k));
      if(simple && field.type==='boolean' && !field.enum) return {name,title,type:'boolean',required:required.includes(name)};
      if(simple && field.type==='string' && Array.isArray(field.enum)&&field.enum.length>0&&field.enum.length<=32 && field.enum.every(v=>typeof v==='string'&&v.length<=160&&v.length))return {name,title,type:'enum',choices:field.enum,required:required.includes(name)};
      supported=false;return {name,title,type:'unsupported'};
    });
    return {key,message:String(v.params?.message||'').slice(0,700),fields:options,supported};
  });
}

export function validateAnswers(prompts,responses) {
  if(!object(responses)||Object.keys(responses).length!==prompts.length||!prompts.length)throw Error('Review all outstanding questions.');
  const result=Object.create(null);
  for(const q of prompts) {
    const reply=Object.hasOwn(responses,q.key)?responses[q.key]:null;
    if(!reply||!['accept','decline','cancel'].includes(reply.action))throw Error('Choose a response to each question.');
    if(reply.action!=='accept') {result[q.key]={action:reply.action};continue;}
    if(!q.supported||!object(reply.content)||Object.keys(reply.content).some(k=>!q.fields.some(f=>f.name===k)))throw Error('Unsupported form or unexpected response field.');
    const content=Object.create(null);
    for(const f of q.fields) {
      if(!Object.hasOwn(reply.content,f.name)){if(f.required)throw Error('Missing required selection.');continue;}
      const val=reply.content[f.name];
      if(f.type==='boolean'?typeof val!=='boolean':!f.choices.includes(val))throw Error('Invalid response selection.');
      content[f.name]=val;
    }
    result[q.key]={action:'accept',content};
  }
  return result;
}
