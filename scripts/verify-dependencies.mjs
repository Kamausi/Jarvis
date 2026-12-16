// Verify the host's installed files against a fresh offline replay of the reviewed lock.
// Nothing under the running installation is changed and no lifecycle scripts run.
import {readFile,lstat,readlink,copyFile,mkdtemp,readdir,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

export function checkLock(lock){
  if(lock?.lockfileVersion!==3||!lock.packages?.[''])throw Error('Expected the reviewed npm v3 lockfile.');
  let packages=0;
  for(const [key,pin] of Object.entries(lock.packages)){
    if(!key)continue;
    const url=new URL(pin.resolved);
    if(!/^node_modules\/(?:[@a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+$/.test(key)||key.split('/').some(p=>p==='..'||p==='.')||
        url.origin!=='https://registry.npmjs.org'||url.search||url.hash||url.username||url.password||!url.pathname.endsWith('.tgz')||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pin.integrity)||pin.link)
      throw Error('Invalid package origin, path or integrity for '+key);
    packages++;
  }
  if(!packages)throw Error('No locked dependencies.');
  return packages;
}

export async function inventory(dir){
  const hashes=new Map();
  async function visit(key){
    const file=join(dir,key),s=await lstat(file);
    if(s.isDirectory()){
      for(const name of (await readdir(file)).sort()){
        if(!key&&name==='.package-lock.json')continue;
        await visit(key?key+'/'+name:name);
      }
    }else if(s.isSymbolicLink()&&key.startsWith('.bin/')){
      hashes.set(key,'link '+await readlink(file));
    }else if(s.isFile()){
      hashes.set(key,createHash('sha256').update(await readFile(file)).digest('hex'));
    }else throw Error('Unexpected link or special file in '+(key||'node_modules'));
  }
  await visit('');
  return hashes;
}

export async function verify(dir,includeOptional=false){
  const lock=await readFile(join(dir,'package-lock.json'));
  const packages=checkLock(JSON.parse(lock));
  const scratch=await mkdtemp(join(tmpdir(),'jarvis-replay-'));
  try{
    await Promise.all(['package.json','package-lock.json'].map(file=>copyFile(join(dir,file),join(scratch,file))));
    const env={PATH:process.env.PATH,HOME:process.env.HOME,NODE_OPTIONS:'',npm_config_ignore_scripts:'true',npm_config_offline:'true'};
    if(process.env.npm_config_cache)env.npm_config_cache=process.env.npm_config_cache;
    try{
      await promisify(execFile)('npm',['ci','--offline','--ignore-scripts','--no-audit','--no-fund',includeOptional?'--include=optional':'--omit=optional'],
        {cwd:scratch,env,timeout:120000,maxBuffer:1048576});
    }catch{throw Error('Offline replay failed. Check npm availability, cache completeness and integrity.');}
    const [expected,installed]=await Promise.all([scratch,dir].map(folder=>inventory(join(folder,'node_modules'))));
    const changed=[...new Set([...expected.keys(),...installed.keys()])].filter(k=>expected.get(k)!==installed.get(k));
    if(changed.length)throw Error(changed.length+' dependency entries differ. First mismatch '+JSON.stringify(changed[0]));
    const count=Array.from(expected.keys()).filter(k=>/^(@[^/]+\/)?[^/]+\/package.json$/.test(k)).length;
    if(!count||includeOptional&&!expected.has('firebase-admin/package.json'))throw Error('The requested package set is incomplete.');
    return {locked:packages,installedTopLevel:count,compared:expected.size,includeOptional,
      lockSha256:createHash('sha256').update(lock).digest('hex')};
  }finally{await rm(scratch,{recursive:true,force:true});}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  try{
    if(process.argv.slice(2).some(k=>k!=='--include-optional'))throw Error('Only --include-optional is supported.');
    console.log(JSON.stringify(await verify(fileURLToPath(new URL('../',import.meta.url)),process.argv.includes('--include-optional'))));
  }catch(e){console.error(e.message);process.exitCode=1;}
}
