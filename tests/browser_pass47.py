from pathlib import Path
from playwright.sync_api import sync_playwright
from PIL import Image
import json,numpy as np,io,sys
root=Path(__file__).resolve().parent.parent
out=Path(__import__('tempfile').mkdtemp(prefix='jarvis-pass47-qa-'));html=(root/'index.html').read_text();results=[]
selection=sys.argv[1] if len(sys.argv)>1 else 'mobile'
init='''(()=>{window.rafids=[];const raf=requestAnimationFrame.bind(window);window.requestAnimationFrame=f=>{const id=raf(f);rafids.push(id);return id;};})()'''
with sync_playwright() as p:
 b=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox'])
 for label,w,h,dpr in [('mobile',393,852,2),('desktop',1366,900,1),('small-mobile',360,740,1),('pixel',412,892,2)]:
  if label!=selection: continue
  print('START',label,flush=True);page=b.new_page(viewport={'width':w,'height':h},device_scale_factor=dpr);page.set_default_timeout(12000)
  errors=[];warnings=[]
  page.on('pageerror',lambda e:errors.append(str(e)))
  page.on('console',lambda m:warnings.append(m.text) if m.type in ['warning','error'] else None)
  page.evaluate(init);page.set_content(html,wait_until='domcontentloaded');page.wait_for_selector('#jarvisCoreCanvas[data-core-version="47"]')
  page.wait_for_timeout(550);before=page.evaluate('jarvisNeuralCore.getDebugState()');page.wait_for_timeout(850);after=page.evaluate('jarvisNeuralCore.getDebugState()')
  assert after['frame']>=before['frame']+2,(before,after)
  assert before['orbProbe']!=after['orbProbe'] and before['ringProbe']!=after['ringProbe']
  assert after['faceRotation']==[0,0] and after['faceAspectWarp']==1
  assert after['visibleFacePoints']==39000 and after['latticeVertexCount']==642 and after['latticeEdgeCount']==1920
  details=page.evaluate('''()=>{const h=document.querySelector('#hudCore'),t=h.querySelector('.hud-core-center').getBoundingClientRect(),r=h.getBoundingClientRect();return {title:document.title,core:r.toJSON(),titleAbove:t.bottom<r.top+r.height*.19,canvases:h.querySelectorAll('canvas').length,images:h.querySelectorAll('img,svg image').length,overflow:document.documentElement.scrollWidth>innerWidth+1,cards:document.querySelectorAll('.hud-stat').length,offline:document.querySelector('#hudApi').textContent};}''')
  assert 'Pass 47' in details['title'];assert details['images']==0 and details['canvases']==3 and details['titleAbove'];assert not details['overflow'];assert details['cards']==3
  page.evaluate('rafids.forEach(cancelAnimationFrame);jarvisNeuralCore.render(2.75)')
  page.screenshot(path=str(out/(label+'.png')),full_page=True);core=page.locator('#hudCore');core.screenshot(path=str(out/(label+'-core.png')))
  if label=='mobile':
   a=Image.open(io.BytesIO(core.screenshot())).convert('RGB');page.evaluate('jarvisNeuralCore.render(3.75)');z=Image.open(io.BytesIO(core.screenshot())).convert('RGB')
   A=np.asarray(a).astype(float);Z=np.asarray(z).astype(float);H,W=A.shape[:2];Y,X=np.mgrid[0:H,0:W];L=after['layout'];factor=dpr/L['dpr'];R=L['radius']*factor
   rad=np.hypot(X-L['cx']*factor,Y-L['cy']*factor);mask=(rad>R*.70)&(rad<R*1.03)
   ratio=float((np.max(np.abs(A-Z),axis=2)>12)[mask].mean());assert ratio>.06,ratio;details['changedOrbPixelFraction']=ratio
   page.locator('#screen [data-action="dash-voice"]').click();page.wait_for_selector('#dashVoiceDraft');page.locator('[data-action="dash-open-chat"]').click();page.wait_for_timeout(200)
   assert page.locator('#jarvisCoreCanvas').count()==0
   page.locator('#header button').first.click();page.locator('#drawer [data-go="dashboard"]').first.click();page.wait_for_selector('#jarvisCoreCanvas[data-core-version="47"]');page.wait_for_timeout(500)
   assert page.locator('#hudCore canvas').count()==3
   state=page.evaluate('jarvisNeuralCore.getDebugState()');assert state['frame']>0
   details['interaction']='Dashboard > Open Chat > Use in chat > menu > Dashboard: three live canvases, animation resumed'
  assert not errors,errors
  results.append({'viewport':label,'size':[w,h],'dpr':dpr,'details':details,'backend':after['backend'],'framesAdvanced':after['frame']-before['frame'],'pageErrors':errors,'consoleWarnings':warnings})
  (out/(label+'-browser.json')).write_text(json.dumps(results[-1],indent=2));print('PASS',label,after['backend'],flush=True);page.close()
 if selection=='reduce':
  page=b.new_page(viewport={'width':393,'height':852},reduced_motion='reduce');page.set_content(html,wait_until='domcontentloaded');page.wait_for_timeout(1300)
  a=page.evaluate('jarvisNeuralCore.getDebugState()');page.wait_for_timeout(1100);z=page.evaluate('jarvisNeuralCore.getDebugState()');assert a['orbProbe']==z['orbProbe'];results.append({'reducedMotion':'honored','renderTime':z['time']});page.close()
 if selection=='animation':
  page=b.new_page(viewport={'width':393,'height':852},device_scale_factor=2);page.evaluate(init);page.set_content(html,wait_until='domcontentloaded');page.wait_for_selector('#jarvisCoreCanvas[data-core-version="47"]');page.wait_for_timeout(180)
  page.evaluate('rafids.forEach(cancelAnimationFrame)');core=page.locator('#hudCore');frames=[]
  for i in range(16):
   page.evaluate('(t)=>jarvisNeuralCore.render(t)',2.75+i*.16)
   im=Image.open(io.BytesIO(core.screenshot())).convert('RGB');im.thumbnail((600,630),Image.Resampling.LANCZOS);frames.append(im)
  palette=frames[10].quantize(colors=128);indexed=[f.quantize(palette=palette,dither=Image.Dither.NONE) for f in frames]
  indexed[0].save(out/'live-core.gif',save_all=True,append_images=indexed[1:],duration=160,loop=0,disposal=2,optimize=False)
  page.close()
 b.close()

(out/(selection+'-results.json')).write_text(json.dumps(results,indent=2));print('CHECK COMPLETE',selection,flush=True)

print('Artifacts:',out)
