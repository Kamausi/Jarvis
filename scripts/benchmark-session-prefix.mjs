// Paired same-model, same-endpoint measurements. No conversation records are read.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { privateInferenceOrigin } from '../src/inference-router.mjs';
import {streamAssistantReply} from '../src/inference.js';

export async function benchmarkPrefix({origin,model,rounds=4,key=''}) {
  if (!model || !Number.isInteger(rounds) || rounds<1 || rounds>20) throw Error('Supply a model and 1–20 rounds.');
  const config={provider:'llamacpp',llamaUrl:privateInferenceOrigin(origin).origin,model,routeInputBudget:65536,routeKey:key};
  const samples=[];
  for(let round=0;round<rounds;round++) {
    // Alternate order. Each arm gets its own nonce and equivalent priming request.
    for(const cachePrompt of (round%2?[true,false]:[false,true])) {
      const prefix='Fixture '+randomUUID()+'\n'+'Record the cobalt sensor reading as 17. '.repeat(40);
      const body={generate:true,temperature:0,maxTokens:8,message:prefix};
      const run=(request,cache)=>streamAssistantReply(config,request,{sessionCachePrompt:cache,onDelta:()=>{}});
      const prime=await run(body,false);
      const follow=await run({...body,message:'Answer with the recorded sensor reading.',
        messages:[{role:'user',content:prefix},{role:'assistant',content:prime.reply}]},cachePrompt);
      const u=follow.usage;
      samples.push({round:round+1,mode:cachePrompt?'llama-prefix':'text-rebuild',firstTextMs:u.firstTokenMs,
        elapsedMs:u.elapsedMs,promptTokens:u.promptTokens??null,reportedCachedPromptTokens:u.cachedPromptTokens??null});
    }
  }
  const median=values=>{
    const sorted=values.toSorted((a,b)=>a-b),mid=Math.floor(sorted.length/2);
    return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  };
  const modes=['text-rebuild','llama-prefix'].map(mode=>{
    const rows=samples.filter(r=>r.mode===mode);
    return {mode,medianFirstTextMs:median(rows.map(r=>r.firstTextMs)),medianElapsedMs:median(rows.map(r=>r.elapsedMs)),
      reportedCacheHits:rows.filter(r=>r.reportedCachedPromptTokens>0).length,reportedCacheCounts:rows.filter(r=>r.reportedCachedPromptTokens!==null).length};
  });
  return {model,rounds,samples,modes};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [origin,model,count] = process.argv.slice(2);
  try{console.log(JSON.stringify(await benchmarkPrefix({origin,model,rounds:count?Number(count):4,key:process.env.JARVIS_BENCHMARK_KEY||''}),null,2));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
