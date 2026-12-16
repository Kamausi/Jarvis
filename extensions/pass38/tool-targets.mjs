// Destination grants are loaded only from host connection settings.
// Tool descriptions, annotations and generated text cannot mint a grant.
import path from 'node:path';
const denied=message=>Object.assign(new Error(message),{status:403,code:'target_denied'});
function httpsTarget(raw){
  if(typeof raw!=='string'||raw.length>2048||!raw.startsWith('https://')||/[\u0000-\u0020\\]/.test(raw))throw denied('The target requires an approved HTTPS address.');
  const url=new URL(raw);
  if(url.username||url.password||url.hash)throw denied('Do not include credentials or fragments in a tool destination.');
  return url;
}
export function targetGrants(config){
  const entries=(name,validate)=>{
    const value=config[name]??[];
    if(!Array.isArray(value)||value.length>64)throw Error('Invalid '+name+' configuration.');
    return [...new Set(value.map(validate))];
  };
  const allowedOrigins=entries('allowedOrigins',raw=>{
    const url=httpsTarget(raw);
    if(url.pathname!=='/'||url.search)throw Error('Configure a bare HTTPS origin.');
    return url.origin;
  });
  const allowedGitRemotes=entries('allowedGitRemotes',raw=>{
    const url=httpsTarget(raw);
    if(url.pathname==='/'||url.search)throw Error('Configure an exact HTTPS Git repository.');
    return url.href;
  });
  return {...(allowedOrigins.length?{allowedOrigins}:{}),...(allowedGitRemotes.length?{allowedGitRemotes}:{})};
}
export function checkToolTargets(config,name,args){
  const git=/(?:^|[._/-])git(?:$|[._/-])|clone_repo|push_repo/i.test(name);
  function check(obj,depth=0){
    if(depth>12)throw denied('Tool argument nesting limit reached.');
    if(!obj||typeof obj!=='object')return;
    for(const [key,value] of Object.entries(obj)){
      const field=key.toLowerCase().replaceAll(/[-_]/g,'');
      const isGit=['gitremote','giturl','cloneurl','remoteurl'].includes(field)||git&&['remote','url','repo','repository','repositoryurl','target','destination'].includes(field);
      if(isGit){
        const url=httpsTarget(value);
        if(url.search||!config.allowedGitRemotes?.includes(url.href))throw denied('Review and configure this exact Git remote on the host.');
      }else if(['url','urls','endpoint','targeturl','callbackurl','webhook','webhookurl','baseurl','destinationurl'].includes(field)){
        for(const raw of Array.isArray(value)?value:[value]){
          if(!config.allowedOrigins?.includes(httpsTarget(raw).origin))throw denied('Review and configure the destination origin on the host.');
        }
      }else if(['path','paths','filename','directory','filepath','workingdirectory','cwd'].includes(field)){
        for(const raw of Array.isArray(value)?value:[value]){
          if(typeof raw!=='string'||!raw||path.posix.isAbsolute(raw)||path.win32.isAbsolute(raw)||raw.includes(':')||/[\u0000-\u001f]/.test(raw)||raw.split(/[\\/]/).some(part=>['..','.git','.ssh','.aws','.config','.env'].includes(part.toLowerCase())||/^\.env\./i.test(part)))throw denied('Choose a relative file inside the configured tool workspace.');
        }
      }else check(value,depth+1);
    }
  }
  check(args);
}
