import {createHash,createPublicKey,generateKeyPairSync,randomUUID,sign,verify} from 'node:crypto';

const raise=(status,message)=>{throw Object.assign(new Error(message),{status});};
const hash=value=>createHash('sha256').update(value).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const safeInt=n=>Number.isSafeInteger(n)&&n>=0;
const fields=['version','kind','actor','transfer','source','target','lineage','epoch','completed'];
const proofFields=['version','kind','manifest'];

function ordered(data,keys) {
  if(!data || typeof data!=='object'||Array.isArray(data)||Object.keys(data).length!==keys.length||keys.some(k=>!Object.hasOwn(data,k)))raise(400,'Malformed transfer fields.');
  return JSON.stringify(Object.fromEntries(keys.map(key=>[key,data[key]])));
}
function envelope(data,keys,identity) {
  return {data,key:identity.publicKey,signature:sign(null,Buffer.from(ordered(data,keys)),identity.privateKey).toString('base64url')};
}
function check(packet,keys,expectedNode) {
  if(!packet||typeof packet.key!=='string'||!/^[\w-]{59}$/.test(packet.key)||typeof packet.signature!=='string'||!/^[\w-]{86}$/.test(packet.signature))raise(400,'Invalid handoff signature encoding.');
  const bytes=Buffer.from(packet.key,'base64url'), content=ordered(packet.data,keys);
  if(hash(bytes)!==expectedNode)raise(409,'Handoff signer does not match this transfer.');
  let key;
  try {key=createPublicKey({key:bytes,format:'der',type:'spki'});}catch {raise(400,'Invalid handoff public key.');}
  if(key.asymmetricKeyType!=='ed25519'||!verify(null,Buffer.from(content),key,Buffer.from(packet.signature,'base64url')))raise(409,'Handoff signature verification failed.');
  return packet.data;
}
function manifestData(packet,id,localNode) {
  const d=check(packet,fields,packet?.data?.source);
  if(d.version!==1||d.kind!=='monitor-handoff'||d.actor!==id||!uuid.test(d.transfer)||!uuid.test(d.lineage)||
     !hex.test(d.source)||d.target!==localNode||d.source===d.target||!safeInt(d.epoch)||d.epoch<1||!safeInt(d.completed))raise(409,'Manifest is incompatible with this monitor or host.');
  return d;
}
function fingerprint(packet) {return hash(ordered(packet.data,fields));}
function checkProof(packet,manifest,kind,signer) {
  const d=check(packet,proofFields,signer);
  if(d.version!==1||d.kind!==kind||d.manifest!==fingerprint(manifest))raise(409,'Transfer proof does not apply to this handoff.');
}
function proof(manifest,kind,identity) {
  return envelope({version:1,kind,manifest:fingerprint(manifest)},proofFields,identity);
}

export class ActorHandoff {
  constructor(runtime) {
    this.runtime=runtime;
    this.db=runtime.db;
    this.db.exec(`
     CREATE TABLE IF NOT EXISTS actor_node(id INTEGER PRIMARY KEY CHECK(id=1),private TEXT NOT NULL,public TEXT NOT NULL);
     CREATE TABLE IF NOT EXISTS actor_owner(actor TEXT PRIMARY KEY,lineage TEXT NOT NULL,epoch INTEGER NOT NULL);
     CREATE TABLE IF NOT EXISTS actor_transfer(id TEXT PRIMARY KEY,actor TEXT NOT NULL,direction TEXT NOT NULL,state TEXT NOT NULL,
         manifest TEXT NOT NULL,prior TEXT NOT NULL,receipt TEXT,release TEXT);
     CREATE INDEX IF NOT EXISTS actor_transfer_lookup ON actor_transfer(actor,direction,state);
    `);
    runtime.transaction(()=>{
      if(!this.db.prepare('SELECT 1 FROM actor_node').get()){
        const pair=generateKeyPairSync('ed25519');
        this.db.prepare('INSERT INTO actor_node VALUES(1,?,?)').run(pair.privateKey.export({type:'pkcs8',format:'pem'}),pair.publicKey.export({type:'spki',format:'der'}).toString('base64url'));
      }
      const row=this.db.prepare('SELECT private,public FROM actor_node').get();
      this.identity={privateKey:row.private,publicKey:row.public};
      this.node=hash(Buffer.from(row.public,'base64url'));
    });
  }
  ownership(id) {
    const row=this.db.prepare('SELECT lineage,epoch FROM actor_owner WHERE actor=?').get(id);
    if(row)return row;
    const lineage=randomUUID();
    this.db.prepare('INSERT INTO actor_owner VALUES(?,?,0)').run(id,lineage);
    return {lineage,epoch:0};
  }
  saved(id,transfer,direction) {
    if(typeof transfer!=='string'||!uuid.test(transfer))raise(400,'A valid transfer ID is required.');
    const record=this.db.prepare('SELECT * FROM actor_transfer WHERE id=? AND actor=? AND direction=?').get(transfer,id,direction);
    if(!record)raise(404,'Transfer not found on this host.');
    return record;
  }
  current(id,direction,states) {
    const rows=this.db.prepare('SELECT * FROM actor_transfer WHERE actor=? AND direction=? ORDER BY rowid DESC LIMIT 1').get(id,direction);
    return rows&&states.includes(rows.state)?rows:null;
  }
  prepare(id,target) {
    if(typeof target!=='string'||!hex.test(target)||target===this.node)raise(400,'Choose a different destination host.');
    return this.runtime.transaction(()=>{
      const row=this.runtime.find(id);
      if(['transferring','transferred'].includes(row.mode)){
        const old=this.current(id,'out',['prepared','released']);
        if(old){const manifest=JSON.parse(old.manifest);if(manifest.data.target===target)return {manifest,state:old.state};}
        raise(409,'This monitor already belongs to a different handoff.');
      }
      if(!['paused','active'].includes(row.mode))raise(409,'Monitor must be active or paused before handoff.');
      const owner=this.ownership(id);
      const d={version:1,kind:'monitor-handoff',actor:id,transfer:randomUUID(),source:this.node,target,lineage:owner.lineage,epoch:owner.epoch+1,completed:row.completed};
      const manifest=envelope(d,fields,this.identity);
      this.db.prepare("INSERT INTO actor_transfer(id,actor,direction,state,manifest,prior) VALUES(?,?,'out','prepared',?,?)").run(d.transfer,id,JSON.stringify(manifest),row.mode);
      this.db.prepare("UPDATE actor SET mode='transferring',generation=generation+1 WHERE id=?").run(id);
      this.db.prepare("UPDATE mailbox SET status='queued',claimed_by=NULL,claimed_until=NULL WHERE actor=? AND status='running'").run(id);
      return {manifest,state:'prepared'};
    });
  }
  stage(id,manifest) {
    const d=manifestData(manifest,id,this.node);
    return this.runtime.transaction(()=>{
      const old=this.db.prepare("SELECT * FROM actor_transfer WHERE id=?").get(d.transfer);
      if(old){
        if(old.direction!=='in'||old.actor!==id||!['staged','activated'].includes(old.state)||fingerprint(JSON.parse(old.manifest))!==fingerprint(manifest))raise(409,'Handoff was cancelled or conflicts with an existing record.');
        return {state:old.state,receipt:JSON.parse(old.receipt)};
      }
      const row=this.runtime.find(id),owner=this.ownership(id);
      // A new host must have a pristine, never-run monitor. Returning monitors
      // can only reclaim their own previously transferred lineage at a newer epoch.
      const pristine=row.mode==='paused'&&row.completed===0&&!this.db.prepare('SELECT id FROM mailbox WHERE actor=? LIMIT 1').get(id)&&owner.epoch===0;
      if(!pristine&&!(row.mode==='transferred'&&owner.lineage===d.lineage&&owner.epoch<d.epoch))raise(409,'Destination monitor has local activity or an incompatible owner.');
      const receipt=proof(manifest,'staged',this.identity);
      this.db.prepare("INSERT INTO actor_transfer(id,actor,direction,state,manifest,prior,receipt) VALUES(?,?,'in','staged',?,?,?)").run(d.transfer,id,JSON.stringify(manifest),row.mode,JSON.stringify(receipt));
      this.db.prepare("UPDATE actor SET mode='staged',generation=generation+1 WHERE id=?").run(id);
      return {state:'staged',receipt};
    });
  }
  release(id,transfer,receipt) {
    return this.runtime.transaction(()=>{
      const row=this.saved(id,transfer,'out'),manifest=JSON.parse(row.manifest);
      checkProof(receipt,manifest,'staged',manifest.data.target);
      if(row.state==='released')return {state:'released',release:JSON.parse(row.release)};
      if(row.state!=='prepared'||this.runtime.find(id).mode!=='transferring')raise(409,'The source cannot release this handoff.');
      const release=proof(manifest,'released',this.identity);
      this.db.prepare("UPDATE actor_transfer SET state='released',receipt=?,release=? WHERE id=?").run(JSON.stringify(receipt),JSON.stringify(release),transfer);
      this.db.prepare("UPDATE actor SET mode='transferred',generation=generation+1 WHERE id=?").run(id);
      this.db.prepare('UPDATE actor_owner SET epoch=? WHERE actor=?').run(manifest.data.epoch,id);
      this.db.prepare("UPDATE mailbox SET status='retired',finished=? WHERE actor=? AND status IN ('queued','running')").run(this.runtime.clock(),id);
      return {state:'released',release};
    });
  }
  activate(id,transfer,release) {
    const result=this.runtime.transaction(()=>{
      const row=this.saved(id,transfer,'in'),manifest=JSON.parse(row.manifest);
      checkProof(release,manifest,'released',manifest.data.source);
      if(row.state==='activated')return {state:'activated',mode:this.runtime.find(id).mode};
      if(row.state!=='staged'||this.runtime.find(id).mode!=='staged')raise(409,'Destination cannot activate this handoff.');
      this.db.prepare("UPDATE actor_transfer SET state='activated',release=? WHERE id=?").run(JSON.stringify(release),transfer);
      this.db.prepare('UPDATE actor_owner SET lineage=?,epoch=? WHERE actor=?').run(manifest.data.lineage,manifest.data.epoch,id);
      this.db.prepare("UPDATE actor SET mode='active',completed=?,last_ok=NULL,snapshot=NULL,fault=NULL,generation=generation+1,next_sample=? WHERE id=?").run(manifest.data.completed,this.runtime.clock(),id);
      return {state:'activated',mode:'active'};
    });
    this.runtime.supervise();
    return result;
  }
  cancel(id,transfer,cancellation) {
    return this.runtime.transaction(()=>{
      const direction=cancellation?'in':'out',record=this.saved(id,transfer,direction),manifest=JSON.parse(record.manifest);
      const proofOfCancel=cancellation||proof(manifest,'cancelled',this.identity);
      if(cancellation)checkProof(proofOfCancel,manifest,'cancelled',manifest.data.source);
      if(record.state==='cancelled')return {state:'cancelled',cancellation:proofOfCancel};
      if(record.state!==(direction==='in'?'staged':'prepared'))raise(409,'A released handoff cannot be cancelled. Retry destination activation.');
      this.db.prepare("UPDATE actor_transfer SET state='cancelled' WHERE id=?").run(transfer);
      this.db.prepare('UPDATE actor SET mode=?,generation=generation+1,next_sample=? WHERE id=?').run(record.prior,this.runtime.clock(),id);
      return {state:'cancelled',cancellation:proofOfCancel};
    });
  }
}
