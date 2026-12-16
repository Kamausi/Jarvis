import {createHash, randomUUID} from 'node:crypto';
import {guiError, selectedImage, proposeGui} from './gui-model.mjs';
import {openPractice,inspectPractice} from './gui-practice.mjs';

const runtime=new WeakMap();
const goal='Open the Release checklist note and pin it.';
const lifetime=5*60*1000;
const digest=png=>createHash('sha256').update(png).digest('hex');
const observation=frame=>({session:frame.session,revision:frame.revision,stage:frame.stage,
  digest:digest(frame.png),image:'data:image/png;base64,'+frame.png.toString('base64')});
const sameFrame=(a,b)=>a.session===b.session && a.revision===b.revision && a.stage===b.stage && digest(a.png)===digest(b.png);
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const nextStage={notes:'opened',opened:'pinned'};

export async function guiRoute(req,res,url,config,uid,send,read) {
  const endpoint=url.pathname.slice('/api/gui/'.length);
  const model=config.gui;
  if(req.method==='GET'&&endpoint==='status')return send(res,200,{configured:!!model,model:model?.model??null,location:model?.location??null,practice:!!model?.device});
  if(req.method!=='POST'||!['propose','practice/open','practice/inspect','practice/propose','practice/apply','practice/release'].includes(endpoint)) throw guiError(404,'Unknown Android action route.');
  if(!model)throw guiError(503,'Configure JARVIS_GUI_ORIGIN and a local multimodal model on the JARVIS host.');
  const state=runtime.get(config)??{busy:false,lease:null};runtime.set(config,state);
  if(state.busy)throw guiError(429,'Another Android action request is active. Try again.');
  state.busy=true;
  const controller=new AbortController();
  const abort=()=>controller.abort();
  const expiry=setTimeout(()=>{controller.abort();if(!req.complete)req.destroy();},65000);
  res.once('close',abort);
  try {
    const body=await read(req,endpoint==='propose'?4200000:4096);
    if(endpoint==='propose'){
      if(!exact(body,['width','height','rgb','goal','revision'])||typeof body.goal!=='string'||!body.goal.trim()||body.goal.length>500||
        !Number.isSafeInteger(body.revision)||body.revision<0)throw guiError(400,'Supply the selected frame, goal and revision.');
      const image=selectedImage(body);
      const action=await proposeGui(model,body.goal,image,[],controller.signal);
      return send(res,200,{action,model:model.model,revision:body.revision,digest:digest(image),mode:'manual'});
    }
    if(!model.device)throw guiError(503,'Configure an Android practice device on the JARVIS host.');
    if(state.lease?.expires<=Date.now())state.lease=null;
    const lease=state.lease;
    if(lease && lease.uid!==uid)throw guiError(409,'The practice device is in use.');
    if(endpoint==='practice/open'){
      if(!exact(body,[]))throw guiError(400,'Unexpected device options.');
      const frame=await openPractice(model.device);
      const history=lease?.frame.session===frame.session?lease.history:[];
      state.lease={uid,expires:Date.now()+lifetime,frame,history,proposal:null};
      return send(res,200,{goal,frame:observation(frame)});
    }
    if(!lease)throw guiError(409,'Open the practice screen to begin a new review.');
    lease.expires=Date.now()+lifetime;
    if(endpoint==='practice/release'){
      if(!exact(body,[]))throw guiError(400,'Unexpected review fields.');
      state.lease=null;return send(res,200,{released:true});
    }
    if(endpoint==='practice/inspect'){
      if(!exact(body,[]))throw guiError(400,'Unexpected review fields.');
      const current=await inspectPractice(model.device);
      if(current.session!==lease.frame.session)lease.history=[];
      lease.frame=current;lease.proposal=null;
      return send(res,200,{goal,frame:observation(current)});
    }
    if(!exact(body,endpoint==='practice/apply'?['proposal','digest','revision']:['digest','revision'])||
       body.digest!==digest(lease.frame.png)||body.revision!==lease.frame.revision)throw guiError(409,'This review no longer matches its observation.');
    const current=await inspectPractice(model.device);
    if(!sameFrame(current,lease.frame)){lease.proposal=null;throw guiError(409,'The Android screen changed. Inspect it again.');}
    if(endpoint==='practice/propose'){
      lease.proposal=null;
      const action=await proposeGui(model,goal,current.png,lease.history,controller.signal);
      const eligible=action.action_type==='click' && !!nextStage[current.stage];
      lease.proposal=eligible?{id:randomUUID(),action}:null;
      return send(res,200,{action,model:model.model,mode:'practice',proposal:lease.proposal?.id??null,revision:current.revision,digest:digest(current.png)});
    }
    const proposal=lease.proposal;
    if(!proposal||body.proposal!==proposal.id)throw guiError(409,'Review the current Android proposal before applying it.');
    // Consume the proposal before calling Android. An uncertain result requires inspection.
    lease.proposal=null;
    const [x,y]=proposal.action.coordinate;
    const after=await inspectPractice(model.device,{session:current.session,revision:current.revision,x,y});
    const verified=after.session===current.session && after.revision===current.revision+1 && after.stage===nextStage[current.stage];
    if(!verified)throw guiError(409,'Android returned an unexpected state. Inspect the screen.');
    lease.frame=after;
    lease.history=[...lease.history,'Verified transition from '+current.stage+' to '+after.stage+'.'].slice(-4);
    return send(res,200,{goal,verified,frame:observation(after)});
  }catch(e){
    if(controller.signal.aborted && !res.destroyed)throw guiError(504,'Android action review timed out.');
    if(e.status)throw e;
    throw guiError(502,'Could not reach the configured local model or Android device.');
  }finally{clearTimeout(expiry);res.off('close',abort);state.busy=false;}
}
