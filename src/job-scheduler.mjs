// Compare queues on observed step elapsed times. Older waiting jobs take priority at the next scheduling opportunity.
const UNKNOWN_MS = 1000;
const MAX_WAIT_MS = 30000;

function estimateTable(jobs) {
  const table = new Map();
  for (const job of jobs) {
    for (const step of job.steps) {
      const ms = Date.parse(step.finishedAt) - Date.parse(step.startedAt);
      if (step.status !== 'completed' || !Number.isFinite(ms) || ms < 0) continue;
      const key = step.serverId + '/' + step.toolName;
      const times = table.get(key) || [];
      times.push(ms);
      table.set(key,times);
    }
  }
  for (const [key, samples] of table) {
    samples.sort((a,b)=>a-b);
    table.set(key,samples[Math.floor(samples.length/2)]);
  }
  return table;
}

function queueOrder(list, estimates, policy, now) {
  const queue = list.map(job => ({
    id:job.id,
    queued:Date.parse(job.queuedAt || job.updatedAt),
    estimatedMs:job.steps.slice(job.cursor).reduce((ms,step)=>ms+(estimates.get(step.serverId+'/'+step.toolName)??UNKNOWN_MS),0)
  }));
  const first = (a,b)=>a.queued-b.queued;
  queue.sort((a,b)=>{
    if (policy==='fifo') return first(a,b);
    const oldA = now-a.queued >= MAX_WAIT_MS, oldB = now-b.queued >= MAX_WAIT_MS;
    if (oldA !== oldB) return oldA ? -1 : 1;
    return oldA ? first(a,b) : a.estimatedMs-b.estimatedMs || first(a,b);
  });
  return queue;
}
export function schedulingView(jobs,policy,now=Date.now()) {
  const records=[...jobs], estimates=estimateTable(records), waiting=records.filter(j=>j.status==='queued');
  return {policy,waitBoundMs:MAX_WAIT_MS,unknownStepMs:UNKNOWN_MS, observedTools:estimates.size,
    fifo:queueOrder(waiting,estimates,'fifo',now), toolAware:queueOrder(waiting,estimates,'tool-aware',now)};
}
