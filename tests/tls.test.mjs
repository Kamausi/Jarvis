import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import {promisify} from 'node:util';
import {execFile as cbExecFile,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {temp} from './helpers.mjs';
const execFile=promisify(cbExecFile);
test('real HTTPS accepts a trusted test certificate and rejects untrusted TLS',async t=>{
 const dir=await temp();const cert=path.join(dir,'cert.pem'),key=path.join(dir,'key.pem');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1'],{stdio:'ignore'});
 const bytes=Buffer.alloc(96*1024,42);const server=https.createServer({cert:await fs.readFile(cert),key:await fs.readFile(key)},(req,res)=>{const m=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range||'');if(!m){res.writeHead(200,{'Content-Length':bytes.length,ETag:'"https-v1"'});res.end(bytes);return;}const s=+m[1],e=Math.min(+m[2],bytes.length-1);res.writeHead(206,{'Content-Range':`bytes ${s}-${e}/${bytes.length}`,'Content-Length':e-s+1,ETag:'"https-v1"'});res.end(bytes.subarray(s,e+1));});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true});});
 const url=`https://127.0.0.1:${server.address().port}/https.bin`;
 const untrusted=await execFile(process.execPath,['tests/tls-client.mjs',path.join(dir,'untrusted'),url],{env:{...process.env,NODE_EXTRA_CA_CERTS:''},timeout:10000});assert.equal(JSON.parse(untrusted.stdout).status,'failed');
 const trusted=await execFile(process.execPath,['tests/tls-client.mjs',path.join(dir,'trusted'),url],{env:{...process.env,NODE_EXTRA_CA_CERTS:cert},timeout:10000});const r=JSON.parse(trusted.stdout);assert.equal(r.status,'completed');assert.equal(r.bytes,bytes.length);assert.equal(r.sha256,createHash('sha256').update(bytes).digest('hex'));
});
