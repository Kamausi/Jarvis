import {open} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {wavInput} from '../src/realtime-voice.mjs';

async function main() {
  const {values}=parseArgs({options:{wav:{type:'string'},text:{type:'string'}}});
  if(Boolean(values.wav)===Boolean(values.text))throw Error('Supply either --wav file.wav or --text "your message".');
  if(!process.env.JARVIS_DEV_TOKEN)throw Error('Set your local JARVIS_DEV_TOKEN.');
  const port=Number(process.env.JARVIS_PORT||3000);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid local JARVIS port.');
  let route,body,type;
  if(values.wav){
    const handle=await open(values.wav,'r');
    try{
      const stat=await handle.stat();
      if(!stat.isFile()||stat.size>3145728||stat.size<44)throw Error('Select a regular WAV file up to 3 MiB.');
      const data=Buffer.alloc(stat.size+1);
      const {bytesRead}=await handle.read(data,0,data.length,0);
      if(bytesRead!==stat.size)throw Error('The file changed while being read.');
      body=data.subarray(0,bytesRead);wavInput(body);
    }finally{await handle.close();}
    route='transcribe';type='audio/wav';
  }else{
    if(!values.text.trim()||values.text.length>4000)throw Error('Supply 1–4000 characters.');
    route='text';type='application/json';body=JSON.stringify({message:values.text});
  }
  const result=await fetch('http://127.0.0.1:'+port+'/api/voice/'+route,{method:'POST',redirect:'error',
    headers:{Authorization:'Bearer '+process.env.JARVIS_DEV_TOKEN,'Content-Type':type},body,signal:AbortSignal.timeout(60000)});
  const output=await result.json();
  if(!result.ok)throw Error(output.message||('JARVIS returned HTTP '+result.status));
  console.log(JSON.stringify(output,null,2));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
