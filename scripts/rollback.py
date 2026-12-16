#!/usr/bin/env python3
"""Restore exact Pass 33 pre-activation bytes, rejecting user edits and symlinks."""
import argparse,hashlib,json,shutil
from pathlib import Path

def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def main():
 p=argparse.ArgumentParser();p.add_argument('--manifest',type=Path,required=True);a=p.parse_args()
 mf=a.manifest.resolve();d=json.loads(mf.read_text());assert d.get('schema')=='jarvis.pass33.rollback.v1'
 root=Path(d['repo']).resolve();items=d['files']
 for x in items:
  dst=root/x['relative']
  if not dst.is_relative_to(root) or dst.is_symlink() or not dst.is_file() or digest(dst)!=x['installedSha256']:
   raise SystemExit('BLOCKED: destination changed since activation: '+str(dst))
  if x['hadOriginal'] and digest(mf.parent/x['backupFile'])!=x['beforeSha256']:
   raise SystemExit('BLOCKED: rollback original failed integrity check')
 for x in reversed(items):
  dst=root/x['relative']
  if x['hadOriginal']:shutil.copy2(mf.parent/x['backupFile'],dst)
  else:dst.unlink()
 print('Rollback successful. Restored prior contents and removed only files created by Pass 33.')
if __name__=='__main__':main()
