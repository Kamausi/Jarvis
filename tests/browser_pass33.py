from playwright.sync_api import sync_playwright
from pathlib import Path
import urllib.request,urllib.error,base64,subprocess,os,tempfile,time,atexit,shutil
BASE='http://127.0.0.1:39334'
ROOT=Path(__file__).resolve().parents[1]

def new_page(browser,width=393,height=852):
 page=browser.new_page(viewport={'width':width,'height':height},device_scale_factor=1,reduced_motion='reduce')
 page.set_default_timeout(6000)
 errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 def bridge(payload):
  url=str(payload['url'])
  if not url.startswith('/api/'):return {'status':404,'headers':{},'data':''}
  headers={**payload.get('headers',{}),'Origin':BASE}
  req=urllib.request.Request(BASE+url,data=payload.get('body','').encode() if payload.get('body') else None,headers=headers,method=payload.get('method','GET'))
  try:r=urllib.request.urlopen(req,timeout=20)
  except urllib.error.HTTPError as e:r=e
  with r:return {'status':r.status,'headers':dict(r.headers),'data':base64.b64encode(r.read()).decode()}
 page.expose_function('__qa_request',bridge)
 page.evaluate("""window.fetch=async(url,options={})=>{const r=await window.__qa_request({url:String(url),method:options.method||'GET',headers:Object.fromEntries(new Headers(options.headers||{})),body:options.body||''});return new Response(Uint8Array.from(atob(r.data),c=>c.charCodeAt(0)),{status:r.status,headers:r.headers})}""")
 page.set_content((ROOT/'index.html').read_text(),wait_until='domcontentloaded')
 page.wait_for_timeout(200)
 return page,errors

def open_apps(page):
 page.locator('[data-go="apps"]').first.evaluate('(e)=>e.click()')
 page.wait_for_timeout(450)

env={**os.environ,'JARVIS_DEV_TOKEN':'pass33-local-QA','JARVIS_DATA_DIR':tempfile.mkdtemp(prefix='jarvis-pass33-browser-'),'JARVIS_PORT':'39334','JARVIS_HOST':'127.0.0.1'}
server=subprocess.Popen(['node','src/server.js'],cwd=str(ROOT),env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
def stop():
 server.terminate()
 try:server.wait(timeout=3)
 except subprocess.TimeoutExpired:server.kill()
 shutil.rmtree(env['JARVIS_DATA_DIR'],ignore_errors=True)
atexit.register(stop)
for _ in range(60):
 try:
  with urllib.request.urlopen(BASE+'/api/health',timeout=1) as r:
   if r.status==200:break
 except Exception:time.sleep(.2)
else:raise RuntimeError('Local JARVIS HTTP fixture did not start')
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
 for width in [320,393,768]:
  page,errs=new_page(browser,width,844)
  open_apps(page)
  assert page.locator('.apps-screen').count()==1,(width,page.locator('body').inner_text()[:200])
  assert page.locator('.apps-card').count()>=6
  assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'),('apps overflow',width)
  if width==393:page.screenshot(path=str(ROOT/'docs/apps-discover-preview.png'),full_page=True)
  page.locator('[data-go="dashboard"]').first.evaluate('(e)=>e.click()');page.wait_for_timeout(350)
  assert page.locator('#jarvisCoreCanvas').count()==1
  assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth+1'),('dashboard overflow',width)
  assert not errs,errs
  print('viewport',width,'ok')
  page.close()
 page,errs=new_page(browser)
 page.on('dialog',lambda dialog:dialog.accept())
 print('flow: new page',flush=True)
 open_apps(page)
 print('flow: apps open',flush=True)
 page.locator('[data-go="settings"]').first.evaluate('(e)=>e.click()')
 page.locator('[data-action="connect"]').first.click()
 print('flow: clicked connect',flush=True)
 page.locator('#tokenInput').fill('pass33-local-QA')
 print('flow: typed token',flush=True)
 page.locator('[data-action="submit-token"]').click();page.wait_for_timeout(450)
 open_apps(page)
 print('flow: connected, reopen',flush=True)
 page.wait_for_timeout(400)
 print('connected tags',page.locator('.apps-info').all_text_contents()[:2])
 print('flow: about install',flush=True)
 page.get_by_role('button',name='Install',exact=True).first.click();page.wait_for_timeout(350)
 assert page.locator('.apps-installed-count').count()==1,'install did not move to My Apps'
 page.get_by_role('button',name='Open',exact=True).first.click();page.wait_for_timeout(400)
 assert page.locator('#appsNoteTitle').count()==1
 page.locator('#appsNoteTitle').fill('Integration note');page.locator('#appsNoteBody').fill('Saved to SQLite on the API host')
 page.get_by_role('button',name='Save note').click();page.wait_for_timeout(500)
 assert page.get_by_text('Integration note').count()>0
 page.screenshot(path=str(ROOT/'docs/apps-notes-preview.png'),full_page=True)
 # Shared workspace task flow
 page.locator('[data-app="back"]').first.click();page.locator('[data-app-tab="discover"]').click()
 page.locator('.apps-card').filter(has_text='Project Checklist').locator('[data-app="install"]').click();page.wait_for_timeout(300)
 page.locator('.apps-card').filter(has_text='Project Checklist').locator('[data-app="open"]').click();page.wait_for_timeout(350)
 page.locator('#appsTaskText').fill('Preserve JARVIS task records');page.get_by_role('button',name='Add task').click();page.wait_for_timeout(350)
 assert page.get_by_text('Preserve JARVIS task records').count()>0
 # File Vault stores a real fixture and the in-JARVIS reader previews its actual contents
 payload=b'{"name":"reader-qa.md","content":"A real File Vault reference used by JARVIS."}'
 with urllib.request.urlopen(urllib.request.Request(BASE+'/api/files/save',method='POST',data=payload,headers={'Authorization':'Bearer pass33-local-QA','Content-Type':'application/json'}),timeout=8) as r: assert r.status==201
 page.locator('[data-app="back"]').first.click();page.locator('[data-app-tab="discover"]').click()
 page.locator('.apps-card').filter(has_text='File Reader').locator('[data-app="install"]').click();page.wait_for_timeout(300)
 page.locator('.apps-card').filter(has_text='File Reader').locator('[data-app="open"]').click();page.wait_for_timeout(350)
 page.locator('#appsReaderQuery').fill('reader-qa');page.get_by_role('button',name='Search files').click();page.wait_for_timeout(250)
 assert page.get_by_text('reader-qa.md').count()>0
 page.get_by_role('button',name='Read document').first.click();page.wait_for_timeout(300)
 assert page.get_by_text('A real File Vault reference used by JARVIS.').count()>0
 page.screenshot(path=str(ROOT/'docs/apps-file-reader-preview.png'),full_page=True)
 # Timer and converter execute real app actions and persist app-owned records.
 page.locator('[data-app="back"]').first.click();page.locator('[data-app-tab="discover"]').click()
 page.locator('.apps-card').filter(has_text='Focus Timer').locator('[data-app="install"]').click();page.wait_for_timeout(250)
 page.locator('.apps-card').filter(has_text='Focus Timer').locator('[data-app="open"]').click();page.wait_for_timeout(200)
 page.locator('[data-app="timer-toggle"]').click();page.wait_for_timeout(300)
 assert page.locator('[data-app="timer-toggle"]').inner_text()=='Pause'
 page.locator('[data-app="timer-toggle"]').click();page.wait_for_timeout(250)
 assert 'Start' in page.locator('[data-app="timer-toggle"]').inner_text()
 page.locator('[data-app="back"]').first.click();page.locator('[data-app-tab="discover"]').click()
 page.locator('.apps-card').filter(has_text='Unit Converter').locator('[data-app="install"]').click();page.wait_for_timeout(250)
 page.locator('.apps-card').filter(has_text='Unit Converter').locator('[data-app="open"]').click();page.wait_for_timeout(200)
 page.locator('#appsConvertValue').fill('1')
 page.get_by_role('button',name='Convert',exact=True).click();page.wait_for_timeout(250)
 assert page.locator('.apps-conversion').inner_text().startswith('0.621371')
 page.locator('[data-app="back"]').first.click();page.locator('[data-app-tab="plugins"]').click()
 page.locator('[data-app-cost="free"]').click();page.wait_for_timeout(150)
 assert page.locator('.apps-plugin').count()>0
 assert page.locator('.apps-plugin').filter(has_text='unverified').count()==0
 page.screenshot(path=str(ROOT/'docs/apps-plugins-preview.png'),full_page=True)


 page.locator('[data-app-tab="widgets"]').click();page.wait_for_timeout(250)
 page.get_by_role('button',name='Add to dashboard').first.click();page.wait_for_timeout(400)
 page.screenshot(path=str(ROOT/'docs/apps-widgets-preview.png'),full_page=True)
 page.locator('[data-go="dashboard"]').first.evaluate('(e)=>e.click()');page.wait_for_timeout(600)
 assert page.locator('.apps-hud-widget').count()==1
 page.screenshot(path=str(ROOT/'docs/dashboard-widget-preview.png'),full_page=True)
 print('flow errors',errs[:10])
 assert not errs,errs
 browser.close()
