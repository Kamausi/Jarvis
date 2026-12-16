"""Apply the scoped startup fix to the recovered Pass 51 source."""
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
page = root / 'index.html'
source = page.read_text()
assert 'id="jarvisStartup"' not in source, 'Startup fix already applied'

recovery = '''
<style id="jarvis-startup-recovery-style">
#jarvisStartup{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:24px;background:#050505;color:#effff9;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
#jarvisStartup[hidden]{display:none}
#jarvisStartup .startup-card{width:100%;max-width:360px;padding:28px;border:1px solid #174536;border-radius:24px;background:#091510}
#jarvisStartup .startup-brand{color:#3fffc0;font-size:13px;letter-spacing:3px;font-weight:700}
#jarvisStartup h1{font-size:25px;line-height:1.2;margin:18px 0 12px;letter-spacing:-.5px}
#jarvisStartup p{font-size:16px;line-height:1.55;color:#bcd2c7;margin:0 0 20px}
#jarvisStartup a,#jarvisStartup button{display:block;width:100%;padding:14px 18px;border-radius:12px;text-align:center;text-decoration:none;font-size:16px;font-weight:650;border:1px solid #41efae}
#jarvisStartup a{color:#04120d;background:#41efae}
#jarvisStartup button{margin-top:12px;color:#e4fff3;background:#10241b}
#jarvisStartup button[hidden]{display:none}
#jarvisStartup noscript p{margin-top:18px;margin-bottom:0;font-size:14px}
.jarvis-core-status{position:absolute;z-index:8;left:16px;right:16px;top:42%;padding:18px;border:1px solid #297c5d;border-radius:14px;background:#05130ff5;color:#e4fff3;text-align:center;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
.jarvis-core-status button{display:block;margin:12px auto 0;padding:10px 18px;border-radius:9px;background:#42efaf;color:#05130f;font-weight:650}
</style>
<section id="jarvisStartup" aria-label="JARVIS startup" role="status">
  <div class="startup-card">
    <div class="startup-brand">JARVIS OS</div>
    <h1 id="jarvisStartupTitle">Starting your dashboard</h1>
    <p id="jarvisStartupMessage">If this screen stays here, open the browser version in Safari.</p>
    <a href="https://jarvis-os-emerald-kamausi.kamausi.chatgpt.site" target="_blank" rel="noopener">Open browser version</a>
    <button id="jarvisStartupRetry" type="button" hidden>Reload JARVIS</button>
    <noscript><p>This view is not running JavaScript. The browser version runs the live neural core and dashboard.</p></noscript>
  </div>
</section>
<script id="jarvisStartupController">
(function () {
  'use strict';
  var panel = document.getElementById('jarvisStartup');
  var title = document.getElementById('jarvisStartupTitle');
  var message = document.getElementById('jarvisStartupMessage');
  var retry = document.getElementById('jarvisStartupRetry');
  var timer;
  var boot = window.jarvisBoot = {stage: 'starting', error: null};
  document.documentElement.setAttribute('data-jarvis-boot', 'starting');
  function detach() {
    clearTimeout(timer);
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  }
  boot.fail = function (reason) {
    if (boot.stage === 'ready') return;
    boot.stage = 'failed';
    boot.error = String(reason || 'Startup did not finish');
    document.documentElement.setAttribute('data-jarvis-boot', 'failed');
    title.textContent = 'JARVIS could not start here';
    message.textContent = 'Reload the dashboard, or open the browser version in Safari.';
    panel.hidden = false;
    panel.setAttribute('role', 'alert');
    retry.hidden = false;
    clearTimeout(timer);
  };
  boot.ready = function () {
    boot.stage = 'ready';
    boot.error = null;
    document.documentElement.setAttribute('data-jarvis-boot', 'ready');
    panel.hidden = true;
    detach();
  };
  function onError(event) { if (event.message) boot.fail(event.message); }
  function onRejection(event) { boot.fail(event.reason && event.reason.message || event.reason); }
  retry.addEventListener('click', function () { window.location.reload(); });
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  timer = setTimeout(function () { boot.fail('Startup timed out'); }, 12000);
})();
</script>
'''
source = source.replace('<body>', '<body>\n' + recovery, 1)
# Unsupported viewport units now fall back without changing modern Safari layout.
def viewport_fallback(style):
    return re.sub(r'([^;{}]*:)([^;{}]*dvh[^;{}]*)(?=[;}])',
                  lambda m: m[1] + m[2].replace('dvh', 'vh') + ';' + m[1] + m[2], style[0])

source = re.sub(r'<style\b[^>]*>[\s\S]*?</style>', viewport_fallback, source)

health = '''async function dashFetchHealth(){
 const controller=typeof AbortController==='function'?new AbortController():null;
 let timer;
 try{
  const deadline=new Promise(resolve=>{timer=setTimeout(()=>{if(controller)controller.abort();resolve({ok:false})},3000)});
  const request=Promise.resolve().then(()=>fetch('/api/health',{cache:'no-store',...(controller?{signal:controller.signal}:{})})).then(async r=>({ok:r.ok&&Boolean((await r.json().catch(()=>({}))).ok)})).catch(()=>({ok:false}));
  return await Promise.race([request,deadline]);
 }finally{clearTimeout(timer)}
}
'''
source = source.replace('async function refreshDashboardTelemetry(){', health + 'async function refreshDashboardTelemetry(){', 1)
source = source.replace('dash.busy=true;const id=++dashReqId;', 'dash.busy=true;const id=++dashReqId;\n try{', 1)
old = "const health=await fetch('/api/health',{cache:'no-store',signal:AbortSignal.timeout(3000)}).then(async r=>({ok:r.ok&&Boolean((await r.json().catch(()=>({}))).ok)})).catch(()=>({ok:false}));"
assert old in source
source = source.replace(old, 'const health=await dashFetchHealth();', 1)
old = 'dash.lastPoll=Date.now();dash.busy=false;dashUpdateValues();\n}'
new = '''dash.lastPoll=Date.now();dashUpdateValues();
 }catch(error){if(id===dashReqId){dash.api=false;dash.latency=null;dashUpdateValues()}}
 finally{dash.busy=false}
}'''
assert old in source
source = source.replace(old, new, 1)

status = '''function hudReportCoreFailure(canvas,error){
 console.warn('JARVIS neural core could not start:',error);
 const host=canvas.parentElement;if(!host||host.querySelector('.jarvis-core-status'))return;
 const status=document.createElement('div');status.className='jarvis-core-status';status.setAttribute('role','status');
 status.textContent='The neural core could not start. Your dashboard is still available.';
 const retry=document.createElement('button');retry.type='button';retry.textContent='Reload core';retry.addEventListener('click',()=>location.reload());
 status.appendChild(retry);host.appendChild(status);host.dataset.coreStatus='unavailable';
}
'''
source = source.replace('function hudInit(){', status + 'function hudInit(){', 1)
source = source.replace('const renderer=window.createJarvisBustRenderer(canvas,', 'let renderer;try{renderer=window.createJarvisBustRenderer(canvas,', 1)
old = 'hudGeometry);hudEngine={canvas,matrix,renderer,'
assert old in source
source = source.replace(old, 'hudGeometry)}catch(error){hudReportCoreFailure(canvas,error);return}hudEngine={canvas,matrix,renderer,', 1)
old = 'e.renderer.render(t,rx,ry);hudMatrixDraw(e.matrix,t);'
assert old in source
source = source.replace(old, 'try{e.renderer.render(t,rx,ry);hudMatrixDraw(e.matrix,t)}catch(error){hudReportCoreFailure(e.canvas,error);hudCleanup();return}', 1)

old = 'render();probe();\n'
assert source.count(old) == 1
source = source.replace(old, 'render();if(window.jarvisBoot)window.jarvisBoot.ready();probe();\n', 1)
page.write_text(source)
(root / 'dist' / 'index.html').write_text(source)
print('Applied startup recovery; live renderer and dashboard template unchanged.')
