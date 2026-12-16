#!/usr/bin/env python3
"""JARVIS File Vault: locally approved, metadata-only device file index.
CLI grants are intentionally unavailable through its HTTP adapter.
"""
import hashlib,json,os,pathlib,re,sqlite3,sys,time,uuid

HOME=pathlib.Path.home().resolve()
ROOT=HOME/'jarvis'
DB=pathlib.Path(os.environ.get('JARVIS_VAULT_DB',str(ROOT/'data/vault/index.sqlite')))
ARTIFACT_DIR=pathlib.Path(os.environ.get('JARVIS_ARTIFACT_DIR',str(ROOT/'artifacts')))
UID=os.environ.get('JARVIS_VAULT_UID','local-dev')
SKIP_DIRS={'.git','.ssh','.config','.cache','.npm','.gradle','node_modules','__pycache__','.local','.venv','venv','proc','sys','dev','Android'}
SKIP_ENDINGS={'.env','.pem','.key','.p12','.pfx','.jks','.keystore','.sqlite','.db','.asc','.gpg','.kdbx'}
SKIP_NAMES={'id_rsa','id_ed25519','credentials','token','secrets','server.env','model.env','.nomedia'}
MAX_FILE_BYTES=2**42

def abort(code,message):
 print(json.dumps({'error':code,'message':message}));raise SystemExit(2)
def body():
 if sys.stdin.isatty():return {}
 try:return json.loads(sys.stdin.read() or '{}')
 except Exception:abort('invalid_json','Invalid JSON')
def db():
 DB.parent.mkdir(parents=True,exist_ok=True);os.chmod(DB.parent,0o700)
 c=sqlite3.connect(DB,timeout=15);c.row_factory=sqlite3.Row;c.execute('PRAGMA journal_mode=WAL')
 c.executescript('''CREATE TABLE IF NOT EXISTS roots(uid TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,label TEXT NOT NULL,added INTEGER NOT NULL,PRIMARY KEY(uid,id));
 CREATE TABLE IF NOT EXISTS files(uid TEXT NOT NULL,ref TEXT NOT NULL,root TEXT NOT NULL,rel TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,mtime INTEGER NOT NULL,PRIMARY KEY(uid,ref));
 CREATE INDEX IF NOT EXISTS files_lookup ON files(uid,root,rel);''')
 c.commit()
 if DB.exists():os.chmod(DB,0o600)
 return c

def permitted_name(name):
 n=name.lower();return bool(name and not name.startswith('.') and n not in SKIP_NAMES and not any(n.endswith(x) for x in SKIP_ENDINGS) and '.env.' not in n and not (n.startswith('id_') and len(n)<30))
def root_safe(path):
 path=path.resolve(strict=True)
 if not path.is_dir():abort('not_directory','Folder does not exist')
 if path==pathlib.Path('/') or path==HOME or path==ROOT or path==HOME.parent:abort('unsafe_root','Select a specific media or project folder, not the entire home or filesystem')
 if str(path).startswith(('/proc/','/sys/','/dev/','/data/data/','/data/user/')):abort('unsafe_root','Protected system and private app directories cannot be granted')
 if any(x in SKIP_DIRS or x.startswith('.') for x in path.parts[1:]):abort('unsafe_root','Sensitive or internal directories are not eligible')
 if path.is_relative_to(ROOT) and path.relative_to(ROOT).parts[0] in {'config','runtime','logs'}:abort('unsafe_root','Internal JARVIS service files are not eligible')
 if ROOT/'config'==path or ROOT/'config' in path.parents:abort('unsafe_root','Configuration and credentials are excluded')
 return path

def root_id(path):return hashlib.sha256(str(path).encode()).hexdigest()[:20]
def file_id(uid,root,rel):return hashlib.sha256((uid+'\x00'+root+'\x00'+rel).encode()).hexdigest()[:32]
def roots(c):return [dict(x) for x in c.execute('SELECT * FROM roots WHERE uid=? ORDER BY label',(UID,))]
def show_roots(c):return {'roots':[{'id':r['id'],'label':r['label'],'path':r['path']} for r in roots(c)]}
def grant(c,folder):
 path=root_safe(pathlib.Path(folder).expanduser());id=root_id(path)
 c.execute('INSERT OR IGNORE INTO roots(uid,id,path,label,added) VALUES(?,?,?,?,?)',(UID,id,str(path),path.name,time.time_ns()));c.commit()
 return {'root':id,'path':str(path),'note':'Metadata-only access; no files uploaded'}
def revoke(c,id):
 with c:
  if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='evidence_vectors'").fetchone():
   c.execute('DELETE FROM evidence_vectors WHERE uid=? AND ref IN (SELECT ref FROM files WHERE uid=? AND root=?)',(UID,UID,id))
  c.execute('DELETE FROM roots WHERE uid=? AND id=?',(UID,id))
  c.execute('DELETE FROM files WHERE uid=? AND root=?',(UID,id))
 return {'revoked':id}
def under(path,root):
 try:return path.relative_to(root)
 except ValueError:return None

def index(c,request):
 limit=min(max(int(request.get('limit',10000)),1),30000); scanned=0; skipped=0
 for r in roots(c):
  base=pathlib.Path(r['path'])
  if not base.is_dir():continue
  for curr,dirs,files in os.walk(base,followlinks=False):
   here=pathlib.Path(curr);dirs[:]=[d for d in dirs if permitted_name(d) and d.lower() not in SKIP_DIRS and not (here/d).is_symlink()]
   for name in files:
    if scanned>=limit:break
    candidate=here/name
    if not permitted_name(name) or candidate.is_symlink():skipped+=1;continue
    try:
     real=candidate.resolve(strict=True);rel=under(real,base)
     if rel is None or not real.is_file():skipped+=1;continue
     stat=real.stat()
     if stat.st_size>MAX_FILE_BYTES:skipped+=1;continue
     rels=rel.as_posix();fid=file_id(UID,r['id'],rels)
     c.execute('INSERT OR REPLACE INTO files(uid,ref,root,rel,name,size,mtime) VALUES(?,?,?,?,?,?,?)',(UID,fid,r['id'],rels,name,stat.st_size,int(stat.st_mtime)));scanned+=1
    except (OSError,PermissionError):skipped+=1
   if scanned>=limit:break
  if scanned>=limit:break
 c.commit();return {'indexed':scanned,'skipped':skipped,'limitReached':scanned>=limit,'copiesCreated':0}

def results(c,rows):
 return {'items':[{'ref':r['ref'],'root':r['root'],'relativePath':r['rel'],'name':r['name'],'size':r['size'],'modified':r['mtime']} for r in rows]}
def search(c,request):
 q=str(request.get('query',''))[:250].strip();limit=min(max(int(request.get('limit',60)),1),100)
 if q: rows=c.execute('SELECT * FROM files WHERE uid=? AND (name LIKE ? OR rel LIKE ?) ORDER BY mtime DESC LIMIT ?',(UID,'%'+q.replace('%','\\%').replace('_','\\_')+'%','%'+q.replace('%','\\%').replace('_','\\_')+'%',limit)).fetchall()
 else:rows=c.execute('SELECT * FROM files WHERE uid=? ORDER BY mtime DESC LIMIT ?',(UID,limit)).fetchall()
 return results(c,rows)
def locate(c,request):
 ref=str(request.get('ref',''))
 if not re.fullmatch('[0-9a-f]{32}',ref):abort('bad_ref','Invalid file reference')
 row=c.execute('SELECT f.*,r.path,r.added AS grant_version FROM files f JOIN roots r ON f.root=r.id AND f.uid=r.uid WHERE f.uid=? AND f.ref=?',(UID,ref)).fetchone()
 if not row:abort('not_found','File unavailable or access revoked')
 try:
  real,stat=approved_source(row['path'],row['rel'])
 except (ValueError,RuntimeError,OSError):
  abort('not_found','File no longer accessible in its approved folder')
 return {'path':str(real),'name':row['name'],'size':stat.st_size,'ref':ref,'version':source_version(stat),'grantVersion':str(row['grant_version'])}

def approved_source(folder,relative):
 root=pathlib.Path(folder)
 target=root/relative
 if any(not permitted_name(part) for part in pathlib.Path(relative).parts):
  raise ValueError('Protected path')
 real=target.resolve(strict=True)
 if real!=target or root.resolve(strict=True)!=root or under(real,root) is None:
  raise ValueError('Path changed after approval')
 stat=real.stat()
 if not real.is_file():
  raise ValueError('Not a regular file')
 return real,stat

def source_version(stat):
 return ':'.join(str(v) for v in (stat.st_dev,stat.st_ino,stat.st_size,stat.st_mtime_ns,stat.st_ctime_ns))

def save(c,req):
 name=str(req.get('name','note.txt'));content=req.get('content')
 if not isinstance(content,str) or len(content.encode('utf-8'))>1024*1024:abort('invalid_content','Text artifact must be at most 1 MiB')
 if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.(?:txt|md|json|csv|html|js|css|svg|xml|py)',name,re.I) or '..' in name:abort('invalid_name','Unsupported artifact name')
 directory=ARTIFACT_DIR/hashlib.sha256(UID.encode()).hexdigest()[:14]
 directory.mkdir(parents=True,exist_ok=True,mode=0o700);os.chmod(directory,0o700)
 newname=uuid.uuid4().hex[:12]+'-'+name;dest=directory/newname
 fd=os.open(dest,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
 with os.fdopen(fd,'w',encoding='utf-8') as f:f.write(content)
 rid=root_id(directory);c.execute('INSERT OR IGNORE INTO roots(uid,id,path,label,added) VALUES(?,?,?,?,?)',(UID,rid,str(directory),'JARVIS artifacts',time.time_ns()))
 ref=file_id(UID,rid,newname);stat=dest.stat();c.execute('INSERT INTO files(uid,ref,root,rel,name,size,mtime) VALUES(?,?,?,?,?,?,?)',(UID,ref,rid,newname,newname,stat.st_size,int(stat.st_mtime)));c.commit()
 return {'ref':ref,'name':newname,'bytes':stat.st_size,'storedLocally':True,'cloudUpload':False}
def status(c):
 f=c.execute('SELECT COUNT(*) AS count,COALESCE(SUM(size),0) AS size FROM files WHERE uid=?',(UID,)).fetchone()
 return {'roots':len(roots(c)),'files':f['count'],'indexedBytes':f['size'],'storage':'local','cloudUpload':False,'mode':'read-only-grants-plus-artifacts','androidPrivateAppData':False}
def main():
 args=sys.argv[1:]
 if not args:abort('usage','jarvis-vault {bootstrap|grant|revoke|roots|index|search|locate|save|status}')
 c=db();cmd=args[0];req=body() if cmd in ('index','search','locate','save') or cmd.startswith('evidence-') else {}
 if cmd=='bootstrap':
  for p in (ROOT/'projects',ROOT/'artifacts'):
   p.mkdir(parents=True,exist_ok=True)
   grant(c,str(p))
  result=show_roots(c)
 elif cmd=='grant' and len(args)==2:result=grant(c,args[1])
 elif cmd=='revoke' and len(args)==2:result=revoke(c,args[1])
 elif cmd=='roots':result=show_roots(c)
 elif cmd=='index':result=index(c,req)
 elif cmd=='search':result=search(c,req)
 elif cmd=='locate':result=locate(c,req)
 elif cmd=='save':result=save(c,req)
 elif cmd=='status':result=status(c)
 elif cmd.startswith('evidence-'):
  from jarvis_evidence import operate
  result=operate(c,UID,cmd,req,locate,approved_source,source_version,abort)
 else:abort('usage','Unknown command or missing arguments')
 print(json.dumps(result,ensure_ascii=False))
if __name__=='__main__':main()
