#!/usr/bin/env python3
"""JARVIS Pass 33 controlled staging/upgrade. Does not push, deploy, or compile APKs."""
import argparse,hashlib,json,os,shutil,subprocess,sys,tempfile,time
from pathlib import Path
SOURCE=Path(__file__).resolve().parents[1]
DIRS=('src','runtime','public','test','tests','docs')
ROOT_FILES=('index.html','package.json','README.md')
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def members():
 items=[SOURCE/f for f in ROOT_FILES]
 for dirname in DIRS:
  if (SOURCE/dirname).exists():items+=sorted(p for p in (SOURCE/dirname).rglob('*') if p.is_file() and not p.is_symlink() and '__pycache__' not in p.parts)
 return [(p,p.relative_to(SOURCE)) for p in items]
def fail(message):raise SystemExit('BLOCKED: '+message)
def clean(repo):
 if (repo/'.git').exists():
  r=subprocess.run(['git','-C',str(repo),'status','--porcelain'],capture_output=True,text=True)
  if r.returncode or r.stdout.strip():fail('Git working tree is not clean; preserve uncommitted changes before integration.')
def safe(destination,repo):
 if not destination.is_relative_to(repo):fail('Destination escaped JARVIS repository')
 for part in [destination,*destination.parents]:
  if part.exists() and part.is_symlink():fail('Refusing symlink destination: '+str(part))
def stage(dest):
 if dest.exists():fail('Target directory already exists; no changes made')
 dest.parent.mkdir(parents=True,exist_ok=True)
 with tempfile.TemporaryDirectory(prefix='.jarvis-pass33-stage-',dir=dest.parent) as temporary:
  temp=Path(temporary)/'new';temp.mkdir()
  for src,relative in members():
   target=temp/relative;target.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(src,target)
  os.rename(temp,dest)
 print('Staged clean integrated JARVIS source: '+str(dest))
 print('Next: cd '+str(dest)+' && npm test')
def upgrade(repo,activate):
 if not repo.is_dir():fail('Existing repository does not exist; use --stage NEW_DIRECTORY for a fresh isolated build.')
 index=repo/'index.html'
 if not index.is_file():fail('Current repository has no index.html')
 existing=index.read_text(errors='replace')
 if not all(x in existing for x in ('PASS31_NEURAL_GAME','PASS32_INTELLIGENCE','JARVIS_DOWNLOADS_PASS30')):
  fail('Unrecognized frontend: automatic migration would overwrite custom work. Use --stage to review the consolidated build first.')
 clean(repo)
 changed=[]
 for src,relative in members():
  dest=repo/relative;safe(dest,repo)
  if not dest.is_file() or sha(src)!=sha(dest):changed.append((src,relative,dest))
 if not changed:print('Already up to date: no changes written.');return
 print('Pass 33 planned changes:',len(changed));print('\n'.join('  '+str(r) for _,r,_ in changed[:75]))
 if not activate:print('PREVIEW ONLY. Add --activate after reviewing.');return
 backups=repo.parent/'.jarvis-pass33-backups';backups.mkdir(mode=0o700,exist_ok=True)
 unique=time.strftime('%Y%m%dT%H%M%S')+'-'+os.urandom(4).hex();dir=backups/unique;dir.mkdir(mode=0o700)
 manifest={'schema':'jarvis.pass33.rollback.v1','repo':str(repo.resolve()),'createdAt':time.time(),'files':[]}
 try:
  for i,(src,rel,dst) in enumerate(changed):
   was=dst.is_file();before=sha(dst) if was else None;original=None
   if was:original=f'original-{i:04d}';shutil.copy2(dst,dir/original)
   dst.parent.mkdir(parents=True,exist_ok=True)
   with tempfile.NamedTemporaryFile(dir=dst.parent,delete=False) as fp:tmp=Path(fp.name)
   shutil.copy2(src,tmp);os.replace(tmp,dst)
   manifest['files'].append({'relative':rel.as_posix(),'hadOriginal':was,'backupFile':original,'beforeSha256':before,'installedSha256':sha(dst)})
  (dir/'manifest.json').write_text(json.dumps(manifest,indent=2))
  os.chmod(dir/'manifest.json',0o600)
 except Exception:
  for entry in reversed(manifest['files']):
   dest=repo/entry['relative']
   if entry['hadOriginal']:shutil.copy2(dir/entry['backupFile'],dest)
   elif dest.exists():dest.unlink()
  raise
 print('Activation complete; source updated only. No service was restarted or deployed.')
 print('Manifest: '+str(dir/'manifest.json'))
def main():
 p=argparse.ArgumentParser(description=__doc__)
 group=p.add_mutually_exclusive_group(required=True);group.add_argument('--stage',type=Path);group.add_argument('--repo',type=Path)
 p.add_argument('--activate',action='store_true',help='Write only to a known clean Pass 32 repository')
 args=p.parse_args()
 if args.stage:
  if args.activate:fail('--stage creates a fresh directory; do not add --activate')
  stage(args.stage.expanduser().absolute())
 else:upgrade(args.repo.expanduser().resolve(),args.activate)
if __name__=='__main__':main()
