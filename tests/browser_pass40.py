from pathlib import Path
from playwright.sync_api import sync_playwright
import json
root=Path(__file__).resolve().parent.parent
with sync_playwright() as p:
 browser=p.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox','--no-sandbox'])
 findings=[]
 for label,w,h in [('mobile',393,852),('desktop',1366,900)]:
  page=browser.new_page(viewport={'width':w,'height':h},device_scale_factor=1)
  errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
  page.set_content((root/'index.html').read_text(),wait_until='domcontentloaded')
  page.wait_for_selector('#jarvisCoreCanvas[data-bust-active="true"]',timeout=15000)
  page.wait_for_timeout(1450)
  info=page.evaluate('''() => {
   const core=document.getElementById('hudCore'), c=document.getElementById('jarvisCoreCanvas');
   const rear=document.getElementById('jarvisOrbBack'),front=document.getElementById('jarvisOrbFront'),title=document.querySelector('#hudCore .hud-core-center');
   const a=core.getBoundingClientRect(),r=rear.getBoundingClientRect(),t=title.getBoundingClientRect();
   return {view:[innerWidth,innerHeight],core:[a.x,a.y,a.width,a.height],rear:[r.x,r.y,r.width,r.height],orbPaths:rear.querySelectorAll('path').length,orbSparks:rear.querySelectorAll('circle').length,frontPaths:front.querySelectorAll('path').length,bustMode:c.dataset.bustMode,bustLocked:c.dataset.bustLocked,titleAboveBust:t.top<a.top+a.height*.2,title:title.textContent,otherCards:document.querySelectorAll('.hud-stat').length,nav:document.querySelector('.dashboard-screen')!=null};
  }''')
  (root/'docs'/f'pass40-orb-bust-{label}.png').parent.mkdir(parents=True,exist_ok=True)
  page.screenshot(path=str(root/'docs'/f'pass40-orb-bust-{label}.png'),full_page=True)
  findings.append({'name':label,'info':info,'errors':errors})
  assert info['bustMode'] in ['bust-canvas2d','bust-webgl2']
  assert info['bustLocked']=='true'
  assert info['orbSparks']>=440
  assert info['otherCards']>=3
  assert info['titleAboveBust']
  assert info['nav']
  assert not errors,errors
  page.close()
 browser.close()
 print(json.dumps(findings,indent=2))
