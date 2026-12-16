#!/usr/bin/env python3
"""JARVIS Trust Kernel v1. Offline SQLite state and terminal-only authorization.
Note: isolate this executable from untrusted agents; it is not an OS sandbox.
"""
import sys,os,json,sqlite3,hashlib,time,uuid,tempfile,stat,hmac
from pathlib import Path
BASE=Path(os.getenv('JARVIS_TRUST_HOME',str(Path.home()/'jarvis'/'trust'))).expanduser().resolve()
DB=BASE/'trust.db'
UID=os.environ.get('JARVIS_TRUST_UID','local-dev')
MAX_CONTENT=262144

def fail(code,msg):
 print(json.dumps({'error':code,'message':msg}));raise SystemExit(2)
def now():return int(time.time())
def ident(prefix):return prefix+'_'+uuid.uuid4().hex[:20]
def digest(b):return hashlib.sha256(b).hexdigest()
def js(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False)
def read():
 raw=sys.stdin.read(1048576)
 try:
  body=json.loads(raw or '{}');assert isinstance(body,dict);return body
 except Exception:fail('bad_json','Expected JSON object')
def dbconn():
 BASE.mkdir(parents=True,exist_ok=True,mode=0o700);os.chmod(BASE,0o700)
 c=sqlite3.connect(DB,timeout=10,isolation_level=None);c.row_factory=sqlite3.Row
 c.execute('PRAGMA journal_mode=WAL');c.execute('PRAGMA busy_timeout=10000');c.execute('PRAGMA foreign_keys=ON')
 c.executescript('''
 CREATE TABLE IF NOT EXISTS grants(uid TEXT,root TEXT,active INTEGER,PRIMARY KEY(uid,root));
 CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,uid TEXT,capability TEXT,resource TEXT,status TEXT,created_at INTEGER,decision_at INTEGER);
 CREATE TABLE IF NOT EXISTS changes(id TEXT PRIMARY KEY,uid TEXT,path TEXT,prior_hash TEXT,new_hash TEXT,new_text TEXT,status TEXT,backup TEXT,request_id TEXT,created_at INTEGER);
 CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,uid TEXT,job_key TEXT,kind TEXT,title TEXT,state TEXT,checkpoint TEXT,created_at INTEGER,updated_at INTEGER,UNIQUE(uid,job_key));
 CREATE TABLE IF NOT EXISTS job_evidence(id TEXT PRIMARY KEY,uid TEXT,job_id TEXT,state TEXT,payload TEXT,created_at INTEGER,FOREIGN KEY(job_id) REFERENCES jobs(id));
 CREATE TABLE IF NOT EXISTS decisions(uid TEXT,project TEXT,decision_key TEXT,version INTEGER,status TEXT,text TEXT,source TEXT,created_at INTEGER,updated_at INTEGER,PRIMARY KEY(uid,project,decision_key,version));
 CREATE TABLE IF NOT EXISTS sync_outbox(id TEXT PRIMARY KEY,uid TEXT,scope TEXT,kind TEXT,payload TEXT,status TEXT,created_at INTEGER);
 CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY AUTOINCREMENT,uid TEXT,event TEXT,payload TEXT,prev_hash TEXT,hash TEXT,created_at INTEGER);
 ''')
 os.chmod(DB,0o600)
 return c
def event(c,verb,payload):
 prev=c.execute('SELECT hash FROM audit ORDER BY seq DESC LIMIT 1').fetchone()
 prev=prev['hash'] if prev else 'GENESIS'
 stamp=now();data=js({'uid':UID,'event':verb,'payload':payload,'timestamp':stamp})
 h=digest((prev+data).encode())
 c.execute('INSERT INTO audit(uid,event,payload,prev_hash,hash,created_at) VALUES (?,?,?,?,?,?)',(UID,verb,data,prev,h,stamp))
def tx(c,fn):
 c.execute('BEGIN IMMEDIATE')
 try:res=fn();c.execute('COMMIT');return res
 except Exception:c.execute('ROLLBACK');raise
def record(r):return dict(r) if r is not None else None
def trusted(body):
 if body.get('channel')!='terminal':fail('terminal_required','Approval, apply and undo are only available in trusted local terminal tooling')
 secret=BASE/'.owner-review-token'
 if secret.is_file() and not hmac.compare_digest(str(body.get('reviewToken','')),secret.read_text().strip()):fail('owner_review_required','Local owner review credential required')
def filepath(p,exists=True):
 if not isinstance(p,str) or not p or '\x00' in p:fail('invalid_path','Invalid path')
 value=Path(p).expanduser().absolute()
 # Reject symlinks at every level; fail closed on absent original.
 parts=[value,*value.parents]
 for f in parts:
  if f.is_symlink():fail('symlink_denied','Symlink access is not permitted')
 try:
  if exists and (not value.is_file() or not stat.S_ISREG(value.stat().st_mode)):fail('not_file','Regular file required')
 except OSError:fail('not_file','Cannot read file')
 return value.resolve()
def permitted(c,p):
 for r in c.execute('SELECT root FROM grants WHERE uid=? AND active=1',(UID,)):
  root=Path(r['root'])
  if p==root or root in p.parents:return True
 return False
def approved(c,request,p):
 row=c.execute('SELECT * FROM requests WHERE id=? AND uid=? AND status=?',(request,UID,'approved')).fetchone()
 return bool(row and row['capability']=='file.write' and row['resource']==str(p))
def fstate(c,verb,b):
 if verb=='status':
  data={}
  for table in ('grants','requests','changes','jobs','decisions','sync_outbox'):
   data[table]=c.execute(f'SELECT COUNT(*) FROM {table} WHERE uid=?',(UID,)).fetchone()[0]
  data.update({'offline':True,'syncEnabled':False,'localFilesOnly':True,'cloudUploads':0,'user':UID})
  return data
 if verb=='grant':
  root=filepath(b.get('root'),exists=False)
  if not root.is_dir():fail('not_directory','Grant requires an existing folder')
  def do():
   c.execute('INSERT INTO grants VALUES (?,?,1) ON CONFLICT(uid,root) DO UPDATE SET active=1',(UID,str(root)));event(c,'grant',{'root':str(root)});return {'root':str(root),'active':True}
  return tx(c,do)
 if verb=='revoke':
  root=filepath(b.get('root'),exists=False)
  def do():
   c.execute('UPDATE grants SET active=0 WHERE uid=? AND root=?',(UID,str(root)));event(c,'revoke',{'root':str(root)});return {'root':str(root),'active':False}
  return tx(c,do)
 if verb=='request':
  cap=b.get('capability');resource=b.get('resource');source=b.get('source','agent')
  if cap not in ('file.write','tool.execute','network.egress','device.action','financial.spend') or not isinstance(resource,str) or len(resource)>1024:fail('invalid_capability','Unsupported capability or resource')
  rid=ident('pr');
  def do():
   c.execute('INSERT INTO requests VALUES (?,?,?,?,?,?,?)',(rid,UID,cap,resource,'pending_review',now(),None));event(c,'request',{'id':rid,'capability':cap,'resource':resource,'source':str(source)[:64]});return {'id':rid,'status':'pending_review','capability':cap,'resource':resource}
  return tx(c,do)
 if verb in ('approve','deny'):
  trusted(b);rid=b.get('requestId');status='approved' if verb=='approve' else 'denied'
  def do():
   row=c.execute('SELECT * FROM requests WHERE id=? AND uid=?',(rid,UID)).fetchone()
   if not row:fail('not_found','Request not found')
   if row['status'] not in ('pending_review',status):fail('invalid_state','Request already reviewed')
   c.execute('UPDATE requests SET status=?,decision_at=? WHERE id=?',(status,now(),rid));event(c,status,{'id':rid});return {'id':rid,'status':status}
  return tx(c,do)
 if verb=='grants':return {'items':[dict(r) for r in c.execute('SELECT root,active FROM grants WHERE uid=? ORDER BY root',(UID,))]}
 if verb=='requests':
  return {'items':[dict(x) for x in c.execute('SELECT * FROM requests WHERE uid=? ORDER BY created_at DESC LIMIT 100',(UID,))]}
 if verb=='preview':
  p=filepath(b.get('path'));value=b.get('content')
  if not isinstance(value,str) or len(value.encode())>MAX_CONTENT:fail('content_limit','Text content must be <=256 KiB')
  if not permitted(c,p):fail('permission_denied','File must be in an approved root')
  old=p.read_bytes();new=value.encode();cid=ident('ch');original=digest(old);modified=digest(new)
  def do():
   c.execute('INSERT INTO changes VALUES (?,?,?,?,?,?,?,?,?,?)',(cid,UID,str(p),original,modified,value,'previewed',None,None,now()))
   event(c,'preview',{'id':cid,'path':str(p),'priorHash':original,'newHash':modified})
   return {'id':cid,'status':'previewed','path':str(p),'beforeHash':original,'afterHash':modified,'beforeBytes':len(old),'afterBytes':len(new),'diffAvailable':True}
  return tx(c,do)
 if verb=='changes':
  return {'items':[dict(x) for x in c.execute('SELECT id,path,status,prior_hash,new_hash,created_at FROM changes WHERE uid=? ORDER BY created_at DESC LIMIT 100',(UID,))]}
 if verb in ('apply','undo'):
  trusted(b);cid=b.get('changeId')
  row=c.execute('SELECT * FROM changes WHERE uid=? AND id=?',(UID,cid)).fetchone()
  if not row:fail('not_found','Change not found')
  p=filepath(row['path']);
  if not permitted(c,p):fail('permission_denied','Folder grant revoked')
  if verb=='apply':
   if row['status']=='applied':return {'id':cid,'status':'applied','idempotent':True}
   if row['status']!='previewed':fail('invalid_state','Only previewed changes may be applied')
   if not approved(c,b.get('requestId'),p):fail('approval_required','Exact file.write request must be approved')
   if digest(p.read_bytes())!=row['prior_hash']:fail('source_changed','File changed after preview; refresh preview')
   data=row['new_text'].encode();backups=BASE/'backups';backups.mkdir(exist_ok=True,mode=0o700)
   bk=backups/(cid+'.bak')
   # Backup original then write fsynced temp in same filesystem.
   original=p.read_bytes();bk.write_bytes(original);os.chmod(bk,0o600)
   fd,tmp=tempfile.mkstemp(prefix='.jarvis-',dir=p.parent)
   try:
    with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
    os.chmod(tmp,p.stat().st_mode & 0o777);os.replace(tmp,p)
   finally:
    if os.path.exists(tmp):os.unlink(tmp)
   def done():
    c.execute('UPDATE changes SET status=?,backup=?,request_id=? WHERE id=?',('applied',str(bk),b.get('requestId'),cid));event(c,'file.applied',{'id':cid,'afterHash':row['new_hash']});return {'id':cid,'status':'applied','verification':{'sha256':digest(p.read_bytes())}}
   return tx(c,done)
  if row['status']=='reverted':return {'id':cid,'status':'reverted','idempotent':True}
  if row['status']!='applied':fail('invalid_state','Change has not been applied')
  if digest(p.read_bytes())!=row['new_hash']:fail('source_changed','File changed since apply; refusing undo')
  backup=Path(row['backup']);
  if not backup.is_file() or digest(backup.read_bytes())!=row['prior_hash']:fail('backup_missing','Cannot verify backup')
  fd,tmp=tempfile.mkstemp(prefix='.jarvis-undo-',dir=p.parent)
  try:
   with os.fdopen(fd,'wb') as f:f.write(backup.read_bytes());f.flush();os.fsync(f.fileno())
   os.chmod(tmp,p.stat().st_mode & 0o777);os.replace(tmp,p)
  finally:
   if os.path.exists(tmp):os.unlink(tmp)
  def done():
   c.execute('UPDATE changes SET status=? WHERE id=?',('reverted',cid));event(c,'file.reverted',{'id':cid});return {'id':cid,'status':'reverted','verification':{'sha256':digest(p.read_bytes())}}
  return tx(c,done)
 if verb=='job-create':
  key=b.get('key');kind=b.get('kind');title=b.get('title')
  if not all(isinstance(v,str) and 0<len(v)<=160 for v in (key,kind,title)):fail('bad_job','Valid key/kind/title required')
  def do():
   prior=c.execute('SELECT * FROM jobs WHERE uid=? AND job_key=?',(UID,key)).fetchone()
   if prior:return {'id':prior['id'],'state':prior['state'],'existing':True}
   jid=ident('job');stamp=now();c.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?,?,?)',(jid,UID,key,kind,title,'queued','{}',stamp,stamp));event(c,'job.created',{'id':jid,'kind':kind});return {'id':jid,'state':'queued','existing':False}
  return tx(c,do)
 if verb=='job-advance':
  jid=b.get('jobId');target=b.get('state');checkpoint=b.get('checkpoint');evidence=b.get('evidence')
  allowed={'queued':['running','cancelled','waiting_approval'],'waiting_approval':['running','cancelled'],'running':['created','executed','tested','failed','cancelled','waiting_approval'],'created':['tested','confirmed','failed'],'executed':['tested','confirmed','failed'],'tested':['confirmed','failed'],'failed':['queued','cancelled'],'confirmed':[],'cancelled':[]}
  def do():
   row=c.execute('SELECT * FROM jobs WHERE uid=? AND id=?',(UID,jid)).fetchone()
   if not row:fail('not_found','Job not found')
   if target not in allowed.get(row['state'],[]):fail('invalid_transition','Illegal job state transition')
   if target in ('tested','confirmed') and not isinstance(evidence,dict):fail('evidence_required','Verified stages require evidence')
   if target=='tested' and evidence.get('exitCode',1)!=0:fail('test_failed','Test exit code must be zero')
   new_checkpoint=js(checkpoint) if isinstance(checkpoint,dict) else row['checkpoint']
   c.execute('UPDATE jobs SET state=?,checkpoint=?,updated_at=? WHERE id=?',(target,new_checkpoint,now(),jid))
   if isinstance(evidence,dict):c.execute('INSERT INTO job_evidence VALUES (?,?,?,?,?,?)',(ident('ev'),UID,jid,target,js(evidence),now()))
   event(c,'job.state',{'id':jid,'from':row['state'],'to':target})
   return {'id':jid,'state':target,'checkpoint':json.loads(new_checkpoint)}
  return tx(c,do)
 if verb=='jobs':return {'items':[dict(r) for r in c.execute('SELECT id,job_key,kind,title,state,checkpoint,updated_at FROM jobs WHERE uid=? ORDER BY updated_at DESC LIMIT 100',(UID,))]}
 if verb=='receipt':
  row=c.execute('SELECT id,title,state,updated_at FROM jobs WHERE uid=? AND id=?',(UID,b.get('jobId'))).fetchone()
  if not row:fail('not_found','Job not found')
  return {'id':row['id'],'title':row['title'],'status':row['state'],'timestamp':row['updated_at'],'evidence':[{'state':r['state'],'data':json.loads(r['payload']),'at':r['created_at']} for r in c.execute('SELECT state,payload,created_at FROM job_evidence WHERE uid=? AND job_id=? ORDER BY created_at',(UID,row['id']))]}
 if verb=='decision-propose':
  project=b.get('project');key=b.get('key');text=b.get('text');source=b.get('source')
  if not all(isinstance(v,str) and 0<len(v)<=2000 for v in (project,key,text,source)):fail('invalid_decision','Source, project, key, text required')
  def do():
   recent=c.execute('SELECT MAX(version) AS v FROM decisions WHERE uid=? AND project=? AND decision_key=?',(UID,project,key)).fetchone();version=(recent['v'] or 0)+1
   c.execute('INSERT INTO decisions VALUES (?,?,?,?,?,?,?,?,?)',(UID,project,key,version,'proposed',text,source,now(),now()));event(c,'decision.proposed',{'project':project,'key':key,'version':version});return {'project':project,'key':key,'version':version,'status':'proposed'}
  return tx(c,do)
 if verb=='decision-set':
  trusted(b);project=b.get('project');key=b.get('key');status=b.get('status')
  if status not in ('approved','rejected','superseded','verified'):fail('invalid_status','Unsupported decision status')
  def do():
   row=c.execute('SELECT * FROM decisions WHERE uid=? AND project=? AND decision_key=? ORDER BY version DESC LIMIT 1',(UID,project,key)).fetchone()
   if not row:fail('not_found','Decision not found')
   if row['status']==status:return {'version':row['version'],'status':status,'idempotent':True}
   if status=='verified' and row['status']!='approved':fail('approval_required','Approve before verifying')
   c.execute('UPDATE decisions SET status=?,updated_at=? WHERE uid=? AND project=? AND decision_key=? AND version=?',(status,now(),UID,project,key,row['version']))
   if status=='approved':c.execute("UPDATE decisions SET status='superseded' WHERE uid=? AND project=? AND decision_key=? AND version<? AND status IN ('approved','verified')",(UID,project,key,row['version']))
   event(c,'decision.review',{'project':project,'key':key,'status':status,'version':row['version']})
   return {'version':row['version'],'status':status}
  return tx(c,do)
 if verb=='decisions':
  project=b.get('project');rows=c.execute('SELECT project,decision_key,version,status,text,source,created_at FROM decisions WHERE uid=?'+(' AND project=?' if project else '')+' ORDER BY updated_at DESC, version DESC LIMIT 100',((UID,project) if project else (UID,)))
  return {'items':[dict(r) for r in rows]}
 if verb=='sync-enqueue':
  scope=b.get('scope');kind=b.get('kind');payload=b.get('record')
  if scope!='public_metadata' or kind not in ('project-index','build-receipt','device-presence') or not isinstance(payload,dict):fail('privacy_denied','Only explicitly classified metadata may enter opt-in sync outbox')
  forbidden={'secret','token','password','api_key','apikey','credential','email','phone','rawfile','conversation','privatememory'}
  if any(str(k).replace('-','').replace('_','').lower() in forbidden for k in payload):fail('privacy_denied','Sensitive fields are not eligible for sync')
  if len(js(payload))>8192:fail('oversized','Metadata record too large')
  sid=ident('sync')
  def do():
   c.execute('INSERT INTO sync_outbox VALUES (?,?,?,?,?,?,?)',(sid,UID,scope,kind,js(payload),'queued_local_only',now()));event(c,'sync.enqueued',{'id':sid,'kind':kind});return {'id':sid,'status':'queued_local_only','transmitted':False}
  return tx(c,do)
 if verb=='sync-status':return {'enabled':False,'provider':'none','networkRequests':0,'queued':c.execute('SELECT COUNT(*) FROM sync_outbox WHERE uid=? AND status=?',(UID,'queued_local_only')).fetchone()[0]}
 if verb=='sync-outbox':return {'items':[dict(r) for r in c.execute('SELECT id,scope,kind,payload,status,created_at FROM sync_outbox WHERE uid=? ORDER BY created_at DESC LIMIT 100',(UID,))]}
 if verb=='audit':return {'items':[dict(r) for r in c.execute('SELECT seq,event,payload,prev_hash,hash,created_at FROM audit WHERE uid=? ORDER BY seq DESC LIMIT 100',(UID,))]}
 fail('unknown_command','Unrecognized trust command')
def main():
 verb=sys.argv[1] if len(sys.argv)>1 else 'status';b=read();c=dbconn()
 try:result=fstate(c,verb,b);print(json.dumps(result,ensure_ascii=False,default=str))
 finally:c.close()
if __name__=='__main__':main()
