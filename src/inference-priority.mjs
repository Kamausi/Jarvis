// A request can opt into yielding its own unfinished work. Foreground jobs never cancel other foreground jobs.
const endpoints=new Map();
function unavailable(reason) {
  return Object.assign(new Error(reason),{status:429,code:'inference_preempted'});
}

export function admitGeneration(origin,priority) {
  const current=endpoints.get(origin)??new Set();
  const background=priority==='background';
  if(background&&current.size)throw unavailable('This endpoint is busy. Retry the background request later.');
  const controller=new AbortController();
  const request={background,started:false,controller};
  current.add(request);
  endpoints.set(origin,current);
  if(!background){
    for(const job of current)if(job.background&&!job.started)job.controller.abort();
  }
  return {
    signal:controller.signal,
    markStarted:()=>{request.started=true;},
    error:()=>unavailable('Background generation yielded to interactive work. Retry it later.'),
    release:()=>{
      current.delete(request);
      if(!current.size)endpoints.delete(origin);
    }
  };
}
