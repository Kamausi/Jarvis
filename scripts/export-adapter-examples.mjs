import {parseArgs} from 'node:util';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

export async function exportExamples(args=process.argv.slice(2),env=process.env){
 const {values:v}=parseArgs({args,options:Object.fromEntries(['gateway','procedure','revision','development','heldout','out'].map(k=>[k,{type:'string'}]))});
 const base=new URL(v.gateway||'http://127.0.0.1:3200');
 if(!['http:','https:'].includes(base.protocol)||!['127.0.0.1','[::1]'].includes(base.hostname)||base.pathname!=='/'||base.username||base.password||base.hash||base.search)throw Error('Use a literal loopback gateway origin.');
 const token=env.JARVIS_MCP_UI_TOKEN||env.JARVIS_DEV_TOKEN;
 if(!token||!v.out||!/^[-0-9a-f]{36}$/.test(v.procedure||'')||!Number.isSafeInteger(Number(v.revision))||Number(v.revision)<1)
   throw Error('Supply --procedure, --revision, --development, --heldout and --out, with a gateway token in the environment.');
 const selection={revision:Number(v.revision),development:v.development?.split(',')??[],heldout:v.heldout?.split(',')??[]};
 const response=await fetch(base.origin+'/api/procedures/'+v.procedure+'/adapter-examples',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify(selection),redirect:'error',signal:AbortSignal.timeout(30000)});
 const data=await response.json();if(!response.ok)throw Error(data.error||'Export failed.');
 const dir=resolve(v.out);
 if(data.format!=='jarvis.read-adapter.v1' || !Array.isArray(data.development) || !Array.isArray(data.heldout))throw Error('Invalid dataset from gateway.');
 const {development,heldout,...meta}=data;await mkdir(dir,{mode:0o700});
 try{
  const hashes={};
  for(const [name,rows]of Object.entries({development,heldout})){
   const bytes=JSON.stringify(rows);hashes[name]=createHash('sha256').update(bytes).digest('hex');
   await writeFile(join(dir,name+'.json'),bytes,{flag:'wx',mode:0o600});
  }
  await writeFile(join(dir,'manifest.json'),JSON.stringify({...meta,hashes},null,2),{flag:'wx',mode:0o600});
 }catch(e){await rm(dir,{recursive:true,force:true});throw e;}
 return {directory:dir,development:development.length,heldout:heldout.length};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log(JSON.stringify(await exportExamples()));}catch(e){console.error(e.message);process.exitCode=1;}
}
