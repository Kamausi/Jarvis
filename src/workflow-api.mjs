import {adapterExamples} from './workflow-adapter-examples.mjs';

export async function workflowRoute(req,res,url,procedures,{json,getBody,jobs}) {
  const path=url.pathname;
  if(path!=='/api/procedures' && !path.startsWith('/api/procedures/'))return false;
  if (!procedures) {json(res,503,{error:'Procedure operations require a private gateway token and a durable job store.'});return true;}
  try {
    if(path==='/api/procedures' && req.method==='GET')json(res,200,{items:procedures.list()});
    else if(path==='/api/procedures' && req.method==='POST')json(res,201,{procedure:await procedures.create(await getBody(req))});
    else if(path==='/api/procedures/policy' && req.method==='POST') {
      const body=await getBody(req);json(res,200,procedures.changePolicy(body.project,body.expectedVersion));
    } else {
      const match=/^\/api\/procedures\/([0-9a-f-]{36})(?:\/(cases|propose|evaluate|promote|rollback|run|adapter-examples))?$/.exec(path);
      if(!match){json(res,404,{error:'Unknown procedure endpoint'});return true;}
      const [,id,action]=match;
      if(!action && req.method==='GET'){
        const p=procedures.get(id),runs=(await jobs.list()).filter(j=>j.procedureId===id);
        json(res,200,{procedure:p,runs,currentPolicy:procedures.policy(p.project),requiresReview:!p.activeVersion||!procedures.validationCurrent(p)});
      } else if(!action||req.method!=='POST')json(res,405,{error:'Method not allowed'});
      else {
        const body=await getBody(req);
        if(action==='adapter-examples')json(res,200,await adapterExamples(procedures,id,body));
        if(action==='evaluate')json(res,200,procedures.evaluation(procedures.get(id),body.version));
        if(action==='cases')json(res,201,{procedure:await procedures.addCase(id,body)});
        if(action==='propose')json(res,201,{procedure:await procedures.propose(id,body)});
        if(action==='promote'||action==='rollback')json(res,200,{procedure:await procedures.promote(id,{version:body.version,rollback:action==='rollback'})});
        if(action==='run')json(res,202,await procedures.run(id,body));
      }
    }
  }catch(error){
    const message=String(error.message||'Procedure request failed.');
    const status=error.status ?? (message==='Job not found'?404:message==='Request too large'?413:400);
    json(res,status,{error:message.slice(0,240)});
  }
  return true;
}
