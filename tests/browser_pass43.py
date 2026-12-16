from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image
import numpy as np,json,io,time
root=Path(__file__).resolve().parent.parent;out=Path(__import__('tempfile').mkdtemp(prefix='jarvis-core-qa-'));html=(root/'index.html').read_text();result=[];frames=[]
with sync_playwright() as p:
 b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox'])
 for label,w,h,dpr in [('mobile',393,852,1),('desktop',1366,900,1),('small-mobile',360,740,1),('pixel-high-dpi',412,892,2)]:
  print('BEGIN',label,flush=True);page=b.new_page(viewport={'width':w,'height':h},device_scale_factor=dpr);page.set_default_timeout(8000);errors=[];requests=[]
  page.on('pageerror',lambda e:errors.append(str(e)));page.on('request',lambda r:requests.append(r.url))
  page.set_content(html,wait_until='domcontentloaded');page.wait_for_selector('#jarvisCoreCanvas[data-core-version="43"]');page.wait_for_timeout(500)
  before=page.evaluate('jarvisNeuralCore.getDebugState()');page.wait_for_timeout(600);after=page.evaluate('jarvisNeuralCore.getDebugState()')
  assert after['frame']>before['frame']+4,(before,after)
  assert after['orbProbe']!=before['orbProbe'];assert after['ringProbe']!=before['ringProbe'];assert after['faceRotation']==[0,0]
  assert after['source']=='pass33-orb';assert after['profile']=='face-only'
  details=page.evaluate('''()=>{const h=document.querySelector('#hudCore'),t=h.querySelector('.hud-core-center').getBoundingClientRect(),r=h.getBoundingClientRect();return {title:document.title,core:r.toJSON(),titleAbove:t.bottom<r.top+r.height*.19,canvases:h.querySelectorAll('canvas').length,images:h.querySelectorAll('img,svg image').length,scrollOverflow:document.documentElement.scrollWidth>innerWidth+1,cards:document.querySelectorAll('.hud-stat').length,offline:document.getElementById('hudApi').textContent};}''')
  assert details['images']==0;assert details['canvases']==3;assert details['titleAbove'];assert not details['scrollOverflow'];assert details['cards']==3
  assert not errors,errors
  page.screenshot(path=str(out/f'pass43-{label}.png'),full_page=True)
  if label=='mobile':
   core=page.locator('#hudCore');a=Image.open(io.BytesIO(core.screenshot())).convert('RGB');page.wait_for_timeout(1100);z=Image.open(io.BytesIO(core.screenshot())).convert('RGB')
   A=np.asarray(a).astype(float);Z=np.asarray(z).astype(float);H,W=A.shape[:2];Y,X=np.mgrid[0:H,0:W];L=after['layout'];R=L['radius'];rad=((X-L['cx'])**2+(Y-L['cy'])**2)**.5
   mask=(rad>R*.68)&(rad<R*1.04);changed=np.max(np.abs(A-Z),axis=2)>12;ratio=float(changed[mask].mean());assert ratio>.06,ratio
   details['changedOrbPixelsFraction']=ratio
   # Real primary interaction: navigate from dashboard to chat and back.
   page.locator('#screen [data-action="dash-voice"]').click();page.wait_for_selector('#dashVoiceDraft');page.locator('[data-action="dash-open-chat"]').click();page.wait_for_timeout(180)
   assert page.locator('#jarvisCoreCanvas').count()==0
   header=page.locator('#header button').first;header.click();page.wait_for_timeout(80)
   home=page.locator('#drawer [data-go="dashboard"]');assert home.count()>0
   home.first.click();page.wait_for_selector('#jarvisCoreCanvas[data-core-version="43"]');page.wait_for_timeout(180)
   assert page.locator('#hudCore canvas').count()==3,'returning should not duplicate rendering layers'
   details['interaction']='Dashboard → Open Chat → Use in chat → navigation → Dashboard; core animation resumed with exactly 3 canvases'
  result.append({'viewport':label,'size':[w,h],'dpr':dpr,'details':details,'renderer':after['backend'],'framesAdvanced':after['frame']-before['frame'],'externalRequests':requests,'jsErrors':errors})
  print('PASS',label,flush=True);page.close()
 # Respect reduced-motion; does not conflate the visual animation with AI activity.
 page=b.new_page(viewport={'width':393,'height':852},reduced_motion='reduce');page.set_content(html,wait_until='domcontentloaded');page.wait_for_timeout(1200)
 a=page.evaluate('jarvisNeuralCore.getDebugState()');page.wait_for_timeout(1100);z=page.evaluate('jarvisNeuralCore.getDebugState()');assert a['orbProbe']==z['orbProbe'];result.append({'reducedMotion':'honored','time':z['time']});page.close();b.close()
(out/'browser-results.json').write_text(json.dumps(result,indent=2));print(json.dumps(result,indent=2))
