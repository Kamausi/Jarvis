import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';

function peer(role,env) {
  const prefix='JARVIS_ACTOR_'+role;
  const token=env[prefix+'_TOKEN'];
  if(!token||/[\r\n]/.test(token))throw Error('Set '+prefix+'_TOKEN to this gateway’s access token.');
  const url=new URL(env[prefix+'_URL']);
  if(url.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||
    url.username||url.password||url.search||url.hash||!['/api','/api/','/agent-api','/agent-api/'].includes(url.pathname))throw Error('Set '+prefix+'_URL to a local forwarded gateway /api or /agent-api endpoint.');
  return async function request(path,body) {
    const response=await fetch(url.href.replace(/\/$/,'')+'/actors/'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
    const result=await response.json();
    if(!response.ok)throw Object.assign(Error(role.toLowerCase()+' gateway: '+(result.error||response.status)),{status:response.status});
    return result;
  };
}

export async function handoffActor(args=process.argv.slice(2),env=process.env) {
  const {positionals}=parseArgs({args,allowPositionals:true});
  const [command,actor,transfer]=positionals;
  if(!['stage','activate','cancel','status'].includes(command)||!['job-monitor','procedure-monitor'].includes(actor)||
    (['activate','cancel'].includes(command)?positionals.length!==3||!/^[0-9a-f-]{36}$/.test(transfer):positionals.length!==2))
    throw Error('Usage: node scripts/handoff-actor.mjs stage|status ACTOR, or activate|cancel ACTOR TRANSFER_ID.');
  const from=peer('SOURCE',env),to=peer('TARGET',env);
  const [source,target]=await Promise.all([from('identity'),to('identity')]);
  if(source.node===target.node)throw Error('Source and destination use the same gateway identity.');
  const action=(name)=>actor+'/handoff-'+name;
  if(command==='status'){
    const [a,b]=await Promise.all([from(actor),to(actor)]);
    return {source:source.node,sourceMode:a.actor.mode,sourceTransfer:a.actor.transfer,target:target.node,targetMode:b.actor.mode,targetTransfer:b.actor.transfer};
  }
  if(command==='cancel'){
    const response=await from(action('cancel'),{transfer});
    // A prior stage request to the target may have failed or lost its response.
    try{await to(action('cancel'),{transfer,cancellation:response.cancellation});}catch(e){if(e.status!==404)throw e;}
    return {transfer,state:'cancelled'};
  }
  if(command==='activate'){
    const [a,b]=await Promise.all([from(actor),to(actor)]);
    if(a.actor.transfer?.id!==transfer||b.actor.transfer?.id!==transfer)throw Error('This ID is not the current transfer on both gateways. Check status.');
  }
  const {manifest}=await from(action('prepare'),{target:target.node});
  if(manifest.data.source!==source.node||manifest.data.target!==target.node||(transfer&&manifest.data.transfer!==transfer))throw Error('Transfer does not match the selected gateways and ID.');
  const staged=await to(action('stage'),{manifest});
  if(command==='stage')return {source:source.node,target:target.node,transfer:manifest.data.transfer,state:staged.state,portableObservations:manifest.data.completed};
  const released=await from(action('release'),{transfer,receipt:staged.receipt});
  const activated=await to(action('activate'),{transfer,release:released.release});
  return {source:source.node,target:target.node,transfer,state:activated.state,targetMode:activated.mode};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  handoffActor().then(result=>console.log(JSON.stringify(result,null,2))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
