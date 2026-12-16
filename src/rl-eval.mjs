/** Evaluate a previously learned Q policy without retraining or trusting its metadata. */
import {createWorld,applyAction} from './game-engine.mjs';
const ACTIONS=['up','down','left','right'];
export function evaluateLearnedPolicy(policy,maxSteps=120){
 if(policy?.schema!=='jarvis.rl.tabular.v1'||!policy.q||typeof policy.q!=='object')throw Error('Invalid learned policy');
 let world=createWorld();const actions=[];
 for(let i=0;i<maxSteps&&world.status!=='completed';i++){
  let mask=0;world.beacons.forEach((p,j)=>{if(world.collected.some(v=>v.x===p.x&&v.y===p.y))mask|=(1<<j)});
  const key=[world.pos.x,world.pos.y,mask].join(',');const weights=policy.q[key];
  if(!Array.isArray(weights)||weights.length!==4||!weights.every(Number.isFinite))break;
  let best=0;for(let j=1;j<4;j++)if(weights[j]>weights[best])best=j;
  const action=ACTIONS[best],r=applyAction(world,action);if(!r.applied)break;world=r.state;actions.push(action);
 }
 return {completed:world.status==='completed',steps:actions.length,actions,position:world.pos,policy:'learned Q-table',trainedEpisodes:policy.episodes};
}
