import {DownloadManager} from '../src/download-manager.mjs';
import fs from 'node:fs/promises';
const[root,url]=process.argv.slice(2);const m=new DownloadManager({root,allowedOrigins:[new URL(url).origin],chunkSize:32768});await m.ready;
try{const j=await m.add('local-dev',{url,networkConsent:true});let r;for(let i=0;i<200;i++){r=await m.get('local-dev',j.id);if(['completed','failed','needs_attention'].includes(r.status))break;await new Promise(r=>setTimeout(r,20));}console.log(JSON.stringify({status:r.status,sha256:r.receipt?.sha256,bytes:r.receipt?.bytes,error:r.error}));}
finally{await m.close();}
