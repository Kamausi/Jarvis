/** Encrypted, bounded JARVIS config snapshot. Never touches downloaded assets or secrets. */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
const LIMIT=8*1024*1024,MAX_FILES=300,MAX_BACKUPS=12;
const SKIP=/^(?:.*(?:secret|token|password|credential|private.?key|firebase|auth|session|keystore).*|\..*)$/i;
const BLOCKED_DIRS=new Set(['intelligence-backups','downloads','transfers','node_modules','.git','models','vault','cache','temp','tmp','inbox','backup','backups']);
const ID=/^[0-9a-f-]{36}$/;
const zip=x=>zlib.gzipSync(Buffer.from(JSON.stringify(x)));
const unzip=b=>JSON.parse(zlib.gunzipSync(b,{maxOutputLength:LIMIT+2*1024*1024}).toString('utf8'));
const err=s=>{throw Error(s)};
async function findFiles(root){let budget=LIMIT,files=[];
 async function walk(dir,depth=0){if(depth>4||files.length>=MAX_FILES)return;for(const entry of await fs.readdir(dir,{withFileTypes:true})){if(files.length>=MAX_FILES)break;if(SKIP.test(entry.name))continue;if(entry.isDirectory()){if(!BLOCKED_DIRS.has(entry.name.toLowerCase()))await walk(path.join(dir,entry.name),depth+1);continue;}
 if(!entry.isFile()||!/\.(?:json|jsonl|md|txt)$/i.test(entry.name))continue;
 const full=path.join(dir,entry.name),st=await fs.lstat(full);if(!st.isFile()||st.size>Math.min(budget,1*1024*1024))continue;const buffer=await fs.readFile(full);if(buffer.length>budget)continue;const relative=path.relative(root,full).split(path.sep).join('/');files.push({path:relative,sha256:crypto.createHash('sha256').update(buffer).digest('hex'),data:buffer.toString('base64')});budget-=buffer.length;
 }}await walk(root);return files;}
async function derive(password,salt){if(typeof password!=='string'||password.length<12||password.length>1024)err('Passphrase must be 12–1024 characters');return new Promise((ok,no)=>crypto.scrypt(password,salt,32,{N:16384,maxmem:64*1024*1024},(e,key)=>e?no(e):ok(key)));}
async function atomic(file,buffer){const temp=file+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(temp,buffer,{mode:0o600,flag:'wx'});try{await fs.rename(temp,file)}catch(e){await fs.rm(temp,{force:true});throw e;}}
async function checkedDestination(root,relative){if(typeof relative!=='string'||relative.startsWith('/')||relative.includes('\\')||relative.split('/').some(s=>!s||s==='.'||s==='..'||SKIP.test(s)||BLOCKED_DIRS.has(s.toLowerCase())))err('Invalid snapshot destination');
 const dest=path.resolve(root,relative);if(!dest.startsWith(root+path.sep))err('Snapshot path escapes workspace');
 let part=root;for(const segment of relative.split('/').slice(0,-1)){part=path.join(part,segment);const st=await fs.lstat(part).catch(e=>e.code==='ENOENT'?null:Promise.reject(e));if(st&&!st.isDirectory())err('Invalid backup directory');}
 const st=await fs.lstat(dest).catch(e=>e.code==='ENOENT'?null:Promise.reject(e));if(st&&!st.isFile())err('Refusing unsafe existing snapshot target');return dest;}
export class VaultBackup{
 constructor(root){this.root=path.resolve(root);this.dir=path.join(this.root,'intelligence-backups')}
 async create(password){await fs.mkdir(this.dir,{recursive:true,mode:0o700});const files=await findFiles(this.root);if(!files.length)err('No eligible configuration files found');const payload=zip({schema:1,createdAt:new Date().toISOString(),files});const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),key=await derive(password,salt);const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);const ciphertext=Buffer.concat([cipher.update(payload),cipher.final()]);const id=crypto.randomUUID();
 const blob=Buffer.from(JSON.stringify({schema:'jarvis.backup.v1',salt:salt.toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')}));await atomic(path.join(this.dir,id+'.jbackup'),blob);
 await this.prune();return {id,fileCount:files.length,encrypted:true,sizeBytes:blob.length,createdAt:new Date().toISOString()};}
 async load(id,password){if(typeof id!=='string'||!ID.test(id))err('Invalid backup ID');const p=path.join(this.dir,id+'.jbackup');const data=JSON.parse(await fs.readFile(p,'utf8'));if(data.schema!=='jarvis.backup.v1')err('Unsupported backup format');const key=await derive(password,Buffer.from(data.salt,'base64'));const decipher=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(data.iv,'base64'));decipher.setAuthTag(Buffer.from(data.tag,'base64'));const raw=Buffer.concat([decipher.update(Buffer.from(data.ciphertext,'base64')),decipher.final()]);const decoded=unzip(raw);if(decoded.schema!==1||!Array.isArray(decoded.files)||decoded.files.length>MAX_FILES)err('Invalid encrypted snapshot');return decoded;}
 async preview(id,password){const snapshot=await this.load(id,password);return {id,createdAt:snapshot.createdAt,files:snapshot.files.map(f=>({path:f.path,sha256:f.sha256,bytes:Buffer.from(f.data,'base64').length}))};}
 async restore(id,password,confirm){if(confirm!=='RESTORE')err('Typed RESTORE confirmation required');const snapshot=await this.load(id,password);const prepared=[];
 for(const f of snapshot.files){if(!f||!/^[a-f0-9]{64}$/.test(f.sha256)||typeof f.data!=='string')err('Corrupt backup entry');const data=Buffer.from(f.data,'base64');if(crypto.createHash('sha256').update(data).digest('hex')!==f.sha256)err('Backup checksum mismatch');const dest=await checkedDestination(this.root,f.path);prepared.push({dest,data});}
 // All entries validated before any target changes; original contents retained for rollback.
 const previous=[];try{for(const f of prepared){await fs.mkdir(path.dirname(f.dest),{recursive:true,mode:0o700});previous.push({dest:f.dest,buffer:await fs.readFile(f.dest).catch(e=>e.code==='ENOENT'?null:Promise.reject(e))});await atomic(f.dest,f.data)}}catch(e){for(const p of previous.reverse()){if(p.buffer===null)await fs.rm(p.dest,{force:true});else await atomic(p.dest,p.buffer)}throw e;}
 return {restored:prepared.length,id};}
 async list(){await fs.mkdir(this.dir,{recursive:true,mode:0o700});const rows=[];for(const item of await fs.readdir(this.dir)){if(!ID.test(item.slice(0,-8))||!item.endsWith('.jbackup'))continue;const stat=await fs.stat(path.join(this.dir,item));rows.push({id:item.slice(0,-8),createdAt:stat.birthtime.toISOString(),bytes:stat.size,encrypted:true})}return rows.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
 async prune(){const rows=await this.list();for(const row of rows.slice(MAX_BACKUPS))await fs.rm(path.join(this.dir,row.id+'.jbackup'),{force:true});}
}
