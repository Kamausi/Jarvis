#!/usr/bin/env node
// Controlled loopback peer for the runtime comparison, never a real model.
import {createServer} from 'node:http';
const args=process.argv.slice(2),get=key=>args[args.indexOf(key)+1],model=get('--alias');
const storage=args.includes('--moe-cache-mib');
if(storage){
  const valid=args.includes('--cpu-moe')&&get('--load-mode')==='mmap'&&Number(get('--moe-cache-mib'))>0;
  const on=process.env.LLAMA_MOE_CACHE_DIRECT_IO==='1',off=process.env.LLAMA_MOE_CACHE_DIRECT_IO==='0';
  if(!valid||!(on||off))throw Error('Fixture received unsupported storage arguments');
  if(!get('--model').includes('silent')){
    process.stderr.write('mmap host experts, direct I/O '+(on?'on':'off')+'\n');
    if(on)process.stderr.write('fixture opened with direct I/O (alignment: 4096 bytes)\n');
  }
}
const concurrent=args.includes('--ctx-checkpoints');
if(concurrent&&(!args.includes('--metrics')||!['8','0'].includes(get('--ctx-checkpoints'))||get('--checkpoint-min-step')!=='256'||Number(get('--parallel'))<2))throw Error('Unexpected concurrency flags.');
const service=createServer(async(req,res)=>{
  const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
  if(req.url==='/metrics'&&concurrent)return res.end('llamacpp:n_tokens_max 674\nllamacpp:n_busy_slots_per_decode 2.0\n');
  if(req.url==='/health')return json({status:'ok'});
  if(req.url==='/v1/models')return json({data:[{id:model}]});
  const chunks=[];for await(const b of req)chunks.push(b);
  const p=JSON.parse(Buffer.concat(chunks));
  if(req.url==='/completion'&&storage){
    if(p.cache_prompt!==false||!p.stream||p.seed!==17||p.temperature!==0||p.n_predict!==64||p.prompt.length<1000){res.writeHead(400);return res.end();}
    res.setHeader('Content-Type','text/event-stream');
    return res.end('data: '+JSON.stringify({content:'the archive',stop:false})+'\n\ndata: '+JSON.stringify({content:'',stop:true,timings:{prompt_n:310,prompt_ms:100,prompt_per_second:3100,predicted_n:2,predicted_ms:200,predicted_per_second:10,cache_n:0}})+'\n\n');
  }
  if(p.stream){
    const last=p.messages.at(-1).content;
    if(concurrent){
      const source=p.messages[0].role==='system'?p.messages[1].content:p.messages[0].content;
      const code=source.match(/ARCHIVE-\d+/)?.[0];
      if(!code||!p.cache_prompt||p.max_tokens!==32){res.writeHead(400);return res.end();}
      const answer=last.endsWith('ACK.')?'ACK':code;
      res.setHeader('Content-Type','text/event-stream');
      return res.end('data: '+JSON.stringify({model,choices:[{delta:{content:answer},finish_reason:'stop'}],usage:{prompt_tokens:610,prompt_tokens_details:{cached_tokens:520},completion_tokens:2}})+'\n\ndata: [DONE]\n\n');
    }
    const hasCheckpoint=p.messages.some(m=>m.content.includes('The session checkpoint code is EMBER-74'));
    let reply='JARVIS_READY';
    if(last.includes('Reply only with ACK'))reply='ACK';
    if(last.includes('earlier turn'))reply=hasCheckpoint?'EMBER-74':'unknown';
    res.setHeader('Content-Type','text/event-stream');
    return res.end('data: '+JSON.stringify({model,choices:[{delta:{content:reply},finish_reason:'stop'}],usage:{prompt_tokens:31,prompt_tokens_details:{cached_tokens:3},completion_tokens:2}})+'\n\ndata: [DONE]\n\n');
  }
  const first=p.messages[0].content;
  let message={role:'assistant'},finish='stop';
  if(first.includes('READY'))message.content='READY';
  else if(p.messages.at(-1).role==='tool')message.content=JSON.parse(p.messages.at(-1).content).stage;
  else{
    finish='tool_calls';
    message.tool_calls=[{type:'function',id:'test-call',function:{name:'lookup_project',arguments:JSON.stringify({project:first.includes('Underflow')?'Underflow':'JARVIS'})}}];
  }
  json({model,choices:[{message,finish_reason:finish}],usage:{completion_tokens:6}});
});
service.listen(Number(get('--port')),get('--host'));
