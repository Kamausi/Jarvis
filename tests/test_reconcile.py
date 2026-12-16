import unittest,tempfile,subprocess,sys,shutil
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SCRIPT=ROOT/'scripts/reconcile.py'
ROLLBACK=ROOT/'scripts/rollback.py'
class ReconcileTests(unittest.TestCase):
 def test_stage_new_directory_has_working_merged_backend(self):
  with tempfile.TemporaryDirectory() as d:
   dest=Path(d)/'jarvis-new'
   p=subprocess.run([sys.executable,str(SCRIPT),'--stage',str(dest)],capture_output=True,text=True)
   self.assertEqual(p.returncode,0,p.stderr)
   self.assertIn('PASS33_UNIFIED_APPS',(dest/'index.html').read_text())
   self.assertIn('PASS32_INTELLIGENCE',(dest/'src/server.js').read_text())
   self.assertTrue((dest/'runtime/trust/jarvis_trust.py').exists())
   self.assertTrue((dest/'README.md').exists())
   self.assertTrue((dest/'docs/INTEGRATION-MATRIX.md').exists())
   again=subprocess.run([sys.executable,str(SCRIPT),'--stage',str(dest)],capture_output=True,text=True)
   self.assertNotEqual(again.returncode,0)
 def test_unknown_frontend_refused_without_data_loss(self):
  with tempfile.TemporaryDirectory() as d:
   dest=Path(d)/'repo';dest.mkdir();(dest/'index.html').write_text('Important user frontend')
   p=subprocess.run([sys.executable,str(SCRIPT),'--repo',str(dest),'--activate'],capture_output=True,text=True)
   self.assertNotEqual(p.returncode,0)
   self.assertEqual((dest/'index.html').read_text(),'Important user frontend')
 def test_known_baseline_activation_then_idempotency_and_bytewise_rollback(self):
  with tempfile.TemporaryDirectory() as d:
   dest=Path(d)/'repo';dest.mkdir();original=(ROOT/'index.html').read_text().replace('PASS33_UNIFIED_APPS','PREVIOUS_APP_STATE')
   (dest/'index.html').write_text(original)
   p=subprocess.run([sys.executable,str(SCRIPT),'--repo',str(dest),'--activate'],capture_output=True,text=True)
   self.assertEqual(p.returncode,0,p.stderr)
   assert 'Manifest: ' in p.stdout,p.stdout
   manifest=Path(p.stdout.split('Manifest: ')[1].splitlines()[0])
   self.assertTrue(manifest.exists())
   second=subprocess.run([sys.executable,str(SCRIPT),'--repo',str(dest),'--activate'],capture_output=True,text=True)
   self.assertEqual(second.returncode,0,second.stderr)
   self.assertIn('Already up to date',second.stdout)
   restored=subprocess.run([sys.executable,str(ROLLBACK),'--manifest',str(manifest)],capture_output=True,text=True)
   self.assertEqual(restored.returncode,0,restored.stderr)
   self.assertEqual((dest/'index.html').read_text(),original)
if __name__=='__main__':unittest.main()
