import subprocess,tempfile,shutil,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
class AndroidPatch(unittest.TestCase):
 def test_generated_android_project_merge_is_idempotent(self):
  with tempfile.TemporaryDirectory(prefix='jarvis-p23-patch-') as td:
   d=Path(td)/'project';d.mkdir(); (d/'scripts').mkdir();(d/'native/android').mkdir(parents=True)
   shutil.copy2(ROOT/'scripts/patch-android.py',d/'scripts/patch-android.py')
   for f in (ROOT/'native/android').glob('*.kt'):shutil.copy2(f,d/'native/android'/f.name)
   a=d/'android/app/src/main';a.mkdir(parents=True);(a/'AndroidManifest.xml').write_text('<?xml version="1.0"?><manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.jarvis.os"><application android:label="JARVIS" /></manifest>')
   (d/'android/app/build.gradle').write_text("apply plugin: 'com.android.application'\ndependencies {\n}\n")
   (d/'android/build.gradle').write_text('buildscript { dependencies {\n} }\n')
   for i in range(2):
    p=subprocess.run(['python3',str(d/'scripts/patch-android.py')],capture_output=True,text=True,timeout=10)
    self.assertEqual(p.returncode,0,p.stdout+'\n'+p.stderr)
   self.assertTrue((a/'java/dev/jarvis/os/JarvisTelemetrySampler.kt').exists())
   self.assertTrue((a/'java/dev/jarvis/os/JarvisGuiPracticeActivity.kt').exists())
   manifest=(a/'AndroidManifest.xml').read_text()
   self.assertEqual(manifest.count('JarvisGuiPracticeActivity'),1)
   self.assertIn('android:permission="android.permission.DUMP"',manifest)
   self.assertEqual(manifest.count('android.permission.ACCESS_NETWORK_STATE'),1)
   self.assertEqual(manifest.count('JarvisNotificationListener'),1)
   app=(d/'android/app/build.gradle').read_text()
   self.assertEqual(app.count('kotlin-android'),1)
   self.assertEqual(app.count('kotlin { jvmToolchain(21) }'),1)
   self.assertEqual(manifest.count('android.permission.MODIFY_AUDIO_SETTINGS'),1)
   self.assertIn('android:usesCleartextTraffic="false"',manifest)
   self.assertNotIn('MANAGE_EXTERNAL_STORAGE',manifest)
   self.assertNotIn('QUERY_ALL_PACKAGES',manifest)
   self.assertIn('android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"',manifest)
if __name__=='__main__':unittest.main()
