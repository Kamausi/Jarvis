// JARVIS-owned offline game environment. No OS, browser or third-party game control.
export const WORLD=[
 '###########',
 '#S....#...#',
 '#.##..#.#.#',
 '#...B...#.#',
 '#.##.#....#',
 '#...B....E#',
 '###########'
];
const moves={up:[0,-1],down:[0,1],left:[-1,0],right:[1,0]};
const names=Object.keys(moves);
const same=(a,b)=>a.x===b.x&&a.y===b.y;
const tile=(s,p)=>s.map[p.y]?.[p.x]??'#';
const allowed=(s,p)=>tile(s,p)!=='#';
const key=p=>`${p.x},${p.y}`;
export function createWorld(){
 const beacons=[],map=[];let start=null,exit=null;
 WORLD.forEach((line,y)=>{let row='';[...line].forEach((ch,x)=>{if(ch==='S')start={x,y};if(ch==='E')exit={x,y};if(ch==='B')beacons.push({x,y});row+=ch==='S'?'.':ch;});map.push(row)});
 return {map,pos:start,exit,beacons,collected:[],status:'ready',steps:0,trace:[]};
}
export function observe(s){return {width:s.map[0].length,height:s.map.length,map:s.map.slice(),position:{...s.pos},exit:{...s.exit},beacons:s.beacons.map(x=>({...x})),collected:s.collected.map(x=>({...x})),beaconsCollected:s.collected.length,beaconsTotal:s.beacons.length,steps:s.steps,status:s.status,allowedActions:names.filter(name=>{const d=moves[name];return allowed(s,{x:s.pos.x+d[0],y:s.pos.y+d[1]})})};}
export function applyAction(s,action){
 if(!names.includes(action)||s.status==='completed')return {state:s,applied:false,reason:'Action not available'};
 const d=moves[action],next={x:s.pos.x+d[0],y:s.pos.y+d[1]};
 if(!allowed(s,next))return {state:s,applied:false,reason:'Blocked by wall'};
 const collect=s.beacons.some(p=>same(p,next))&&!s.collected.some(p=>same(p,next));
 const collected=collect?[...s.collected,{...next}]:s.collected.slice();
 const done=same(next,s.exit)&&collected.length===s.beacons.length;
 const step=s.steps+1;
 const receipt={seq:step,action,from:{...s.pos},to:{...next},collected:collect,completed:done};
 return {state:{...s,pos:next,collected,status:done?'completed':'running',steps:step,trace:[...s.trace,receipt]},applied:true,receipt};
}
function pathTo(s,destination){
 let frontier=[s.pos],parents=new Map([[key(s.pos),null]]),byKey=new Map([[key(s.pos),s.pos]]);
 for(let at=0;at<frontier.length;at++){
  const cur=frontier[at];if(same(cur,destination))break;
  for(const name of names){const d=moves[name],p={x:cur.x+d[0],y:cur.y+d[1]};if(!allowed(s,p)||parents.has(key(p)))continue;parents.set(key(p),{previous:key(cur),action:name});byKey.set(key(p),p);frontier.push(p)}
 }
 if(!parents.has(key(destination)))return null;
 const result=[];let cursor=key(destination);
 while(parents.get(cursor)){const record=parents.get(cursor);result.unshift(record.action);cursor=record.previous}
 return result;
}
export function plan(s){
 if(s.status==='completed')return null;
 const targets=s.beacons.filter(b=>!s.collected.some(c=>same(b,c))).map(b=>pathTo(s,b)).filter(Boolean);
 if(targets.length===0){const exitPath=pathTo(s,s.exit);return exitPath?.[0]??null}
 targets.sort((a,b)=>a.length-b.length);return targets[0][0]??null;
}
export function runAuto(state,limit=1){
 if(!Number.isInteger(limit)||limit<0||limit>10000)throw Error('Invalid action budget');
 let s=state,actions=0;while(actions<limit&&s.status!=='completed'){
  const next=plan(s);if(next==null)break;
  const r=applyAction(s,next);if(!r.applied)break;s=r.state;actions++;
 }
 return {state:s,actions};
}
export function replay(receipts){
 if(!Array.isArray(receipts)||receipts.length>10000)throw Error('Invalid replay');
 let s=createWorld();for(const t of receipts){if(!t||!names.includes(t.action))throw Error('Invalid replay action');const result=applyAction(s,t.action);if(!result.applied||JSON.stringify(result.receipt)!==JSON.stringify(t))throw Error('Replay mismatch');s=result.state}
 return s;
}
export function serialize(s){return JSON.stringify({schema:1,trace:s.trace})}
export function restore(raw){const data=JSON.parse(raw);if(data?.schema!==1||!Array.isArray(data.trace))throw Error('Invalid saved game');return replay(data.trace)}
