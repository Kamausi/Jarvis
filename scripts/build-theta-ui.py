"""Re-embed the dependency-free checkpoint lab in all portable JARVIS clients."""
import json
from pathlib import Path
import re
base=Path(__file__).resolve().parent.parent
source=(base/'index.html').read_text()
def replace(pattern, content):
    global source
    source, count = re.subn(pattern, lambda _:content, source, flags=re.S)
    if count != 1:
        raise ValueError('Missing or duplicate lab asset slot')
chat='\n'.join((base/'public'/name).read_text() for name in ('chat-conversions.js','chat-skills.js','chat-followup.js','chat-tasks.js','chat-workspace.js','voice-portable.js','voice-output.js','voice-capture.js','voice-phrases.js','voice-detector.js','voice-local-asr.js','voice-conversation.js','voice-client.js','chat-client.js'))
for filename,name,entry in [('research-planner.mjs','investigate','jarvisInvestigate'),('visual-match.mjs','visualMatch','jarvisVisualMatch')]:
    helper=(base/'src'/filename).read_text()
    assert helper.count('export function '+name)==1
    chat+='\n'+helper.replace('export function '+name,'globalThis.'+entry+' = function '+name)+';\n'
chat+=(base/'public/v15-client.js').read_text()
if '</script' in chat.lower(): raise ValueError('Unexpected chat script close')
replace(r'<script id="jarvisChatClient">.*?</script>', '<script id="jarvisChatClient">\n'+chat+'\n</script>')
replace(r'<style id="jarvisChatStyle">.*?</style>', '<style id="jarvisChatStyle">\n'+(base/'public/chat-client.css').read_text()+'</style>')
examples=base/'runtime/theta/examples'
records=[json.loads((examples/f'{key}.json').read_text()) for key in ['mlp-early','mlp-late','linear']]
scores=json.loads((examples/'scores.json').read_text())
runs=[json.loads((examples/f'evaluation-{i}.json').read_text()) for i in (0,10)]
refined=json.loads((examples/'refinement-10.json').read_text())
assert records[1]['checkpointId']==refined['checkpointId']==scores[1]['sha256']
assert refined['candidateId']==runs[1]['sha256']
experiment=dict(total=scores[1]['heldOut'],original=scores[1]['correct'],direct=runs[0]['correct'],refined=runs[1]['correct'],best=refined['bestSteps'][0])
data=json.dumps({'format':'jarvis.weight-index.v1','records':records,'experiment':experiment},separators=(',',':')).replace('<','\\u003c')
registry=json.loads((base/'runtime/theta/registry-cases.json').read_text())
payload=json.dumps(registry,separators=(',',':')).replace('<','\\u003c')
replace(r'<script id="jarvisRegistryExamples" type="application/json">.*?</script>', '<script id="jarvisRegistryExamples" type="application/json">'+payload+'</script>')
rules=(base/'src/regression-counts.mjs').read_text()
assert rules.count('export function countImprovements')==1
js=rules.replace('export function countImprovements','globalThis.jarvisRegressionCounts = function countImprovements')+';\n'
js+='\n'.join((base/'public'/name).read_text() for name in ('checkpoint-inspector.js','weight-index.js','registry-core.js','model-registry.js','theta-lab.js'))
if '</script' in js.lower(): raise ValueError('Unexpected script close')
replace(r'<script id="jarvisThetaClient">.*?</script>', '<script id="jarvisThetaClient">\n'+js+'\n</script>')
replace(r'<script id="jarvisThetaExamples" type="application/json">.*?</script>', '<script id="jarvisThetaExamples" type="application/json">'+data+'</script>')
css=(base/'public/theta-lab.css').read_text()+(base/'public/model-registry.css').read_text()
replace(r'<style id="jarvisThetaStyle">.*?</style>', '<style id="jarvisThetaStyle">\n'+css+'</style>')
for dest in ['index.html','dist/index.html','JARVIS_iPhone_Startup_Fix.html']:
    (base/dest).write_text(source)

