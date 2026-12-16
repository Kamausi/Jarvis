import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {VaultBackup} from '../src/backup-core.mjs';
async function fixture(fn){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'jarvis-pass32-'));try{return await fn(dir);}finally{await fs.rm(dir,{recursive:true,force:true})}}
test('encrypted snapshot can preview and restore approved JSON data',()=>fixture(async dir=>{
 await fs.mkdir(path.join(dir,'config'));await fs.writeFile(path.join(dir,'config','profile.json'),'old-state');
 const b=new VaultBackup(dir);const report=await b.create('long-secret-passphrase');assert.equal(report.fileCount,1);
 const blob=await fs.readFile(path.join(dir,'intelligence-backups',report.id+'.jbackup'));
 assert.equal(blob.includes(Buffer.from('old-state')),false);
 await fs.writeFile(path.join(dir,'config','profile.json'),'changed');
 const preview=await b.preview(report.id,'long-secret-passphrase');assert.equal(preview.files[0].path,'config/profile.json');
 await b.restore(report.id,'long-secret-passphrase','RESTORE');assert.equal(await fs.readFile(path.join(dir,'config','profile.json'),'utf8'),'old-state');
}));
test('wrong password or missing typed confirmation cannot restore',()=>fixture(async dir=>{
 await fs.writeFile(path.join(dir,'data.json'),'safe');const b=new VaultBackup(dir);const r=await b.create('very-long-password');
 await assert.rejects(b.preview(r.id,'incorrect-password'));
 await assert.rejects(b.restore(r.id,'very-long-password','NO'));
}));
test('symlink files are never included and suspicious names are refused',()=>fixture(async dir=>{
 await fs.writeFile(path.join(dir,'data.json'),'ok');await fs.symlink('/etc/hosts',path.join(dir,'sneaky.json'));
 const b=new VaultBackup(dir);const r=await b.create('very-long-password');assert.equal(r.fileCount,1);
 await assert.rejects(b.preview('../escape','very-long-password'));
}));
test('backups contain no raw credentials or hidden workspaces',()=>fixture(async dir=>{
 await fs.writeFile(path.join(dir,'data.json'),'ok');await fs.writeFile(path.join(dir,'api-token.json'),'verysecret');
 await fs.mkdir(path.join(dir,'downloads'));await fs.writeFile(path.join(dir,'downloads','history.json'),'nope');
 const b=new VaultBackup(dir);const r=await b.create('very-long-password');assert.equal(r.fileCount,1);
}));
