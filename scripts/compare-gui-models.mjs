// Compare configured multimodal services on the same four synthetic Android-style frames.
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {guiConfig,proposeGui} from '../src/gui-model.mjs';

const fixture=new URL('../runtime/gui/benchmark/',import.meta.url);
function score(action, item) {
  if(action.action_type!==item.expected.type)return false;
  if(action.action_type==='answer')return action.text.trim().toLowerCase()===item.expected.text.toLowerCase();
  const [x,y]=action.coordinate.map((v,i)=>v/1000*([item.width,item.height][i]-1));
  const [left,top,right,bottom]=item.expected.box;
  return x>=left && x<=right && y>=top && y<=bottom;
}
export async function compareGuiModels(profiles,runs=1) {
  if(!Number.isInteger(runs)||runs<1||runs>10||profiles.length!==2)throw Error('Select two model profiles and one to ten runs.');
  const cases=JSON.parse(await readFile(new URL('cases.json',fixture),'utf8'));
  const results=profiles.map((profile,i)=>({slot:i+1,model:profile.model,passed:0,attempts:0,rows:[]}));
  for(let run=0;run<runs;run++){
    for(const [caseIndex,item] of cases.entries()){
      const frame=await readFile(new URL(item.id+'.png',fixture));
      const first=(caseIndex+run)%2;
      for(const i of [first,1-first]){
        const start=performance.now();
        let valid=false,passed=false,error=null;
        try{
          const action=await proposeGui(profiles[i],item.goal,frame,[],AbortSignal.timeout(60000));
          valid=true;passed=score(action,item);
        }catch(e){error=e.status===502?'invalid model response':'endpoint unavailable or timed out';}
        results[i].rows.push({run:run+1,id:item.id,valid,passed,elapsedMs:Math.round(performance.now()-start),error});
        results[i].attempts++;results[i].passed+=Number(passed);
      }
    }
  }
  return {suite:'jarvis-gui-grounding-v1',cases:cases.length,runs,results};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const options=Object.fromEntries(['first-origin','first-model','second-origin','second-model','runs'].map(k=>[k,{type:'string'}]));
    const {values}=parseArgs({options});
    const profiles=['first','second'].map(which=>{
      if(!values[which+'-model']||!values[which+'-origin'])throw Error('Supply --first-origin, --first-model, --second-origin and --second-model.');
      return guiConfig({}, {guiOrigin:values[which+'-origin'],guiModel:values[which+'-model'],guiKey:process.env['JARVIS_GUI_'+which.toUpperCase()+'_KEY']});
    });
    console.log(JSON.stringify(await compareGuiModels(profiles,Number(values.runs??1)),null,2));
  }catch(e){console.error(e.message);process.exitCode=1;}
}
