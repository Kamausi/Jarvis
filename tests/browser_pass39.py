import os, subprocess, time, urllib.request, pathlib, json
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parent.parent
port=33399
logs=[]
env={**os.environ,'JARVIS_DEV_TOKEN':'pass39-test-token','JARVIS_PORT':str(port),'JARVIS_HOST':'127.0.0.1', 'JARVIS_DATA_DIR':'/tmp/jarvis-pass39-browser'}
process=subprocess.Popen(['node','src/server.js'],cwd=root,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
try:
 for _ in range(100):
  try:
   with urllib.request.urlopen(f'http://127.0.0.1:{port}/',timeout=.2) as r:
    if r.status==200:break
  except Exception:time.sleep(.1)
 else:raise RuntimeError('Could not launch JARVIS local server')
 with sync_playwright() as p:
  browser=p.chromium.launch(headless=True, executable_path='/usr/bin/chromium',args=['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox','--no-sandbox'])
  out=[]
  for name,w,h in [('mobile',393,852),('desktop',1366,900)]:
   page=browser.new_page(viewport={'width':w,'height':h},device_scale_factor=1)
   errors=[];page.on('pageerror',lambda e: errors.append(str(e)))
   page.set_content((root/'index.html').read_text(),wait_until='domcontentloaded')
   page.wait_for_selector('#jarvisCoreCanvas',timeout=14000)
   page.wait_for_timeout(1800)
   canvas=page.locator('#jarvisCoreCanvas')
   result=page.evaluate('''() => {
    const c=document.getElementById('jarvisCoreCanvas'),d=document.getElementById('hudCore');
    return {bustActive:c?.dataset.bustActive||null, mode:c?.dataset.bustMode||null, canvasWidth:c?.width, canvasHeight:c?.height, region:d?.getBoundingClientRect().toJSON(), activePage:document.querySelector('.dashboard-screen')!==null,
    chars:document.querySelector('.hud-core-center')?.textContent, moduleFn:typeof window.createJarvisBustRenderer,
    mic:document.querySelectorAll('[data-action="dash-mic"]').length,
    statLabels:[...document.querySelectorAll('.hud-stat small')].map(n=>n.textContent)};
   }''')
   page.screenshot(path=str(root/'docs'/f'pass39-bust-dashboard-{name}.png'))
   out.append((name,result,errors))
   page.close()
  browser.close()
 print(json.dumps(out,indent=2))
 for name,info,errors in out:
  assert info['bustActive']=='true',f'{name} bust inactive'
  assert info['mode'] in ('bust-webgl2','bust-canvas2d'),f'{name} bust renderer unavailable: {info}'
  assert info['activePage'],f'{name} original dashboard absent'
  assert info['mic']==1
  assert not errors,f'{name} errors: {errors}'
finally:
 process.terminate()
 try:process.wait(timeout=4)
 except subprocess.TimeoutExpired:process.kill()
