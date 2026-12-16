#!/usr/bin/env python3
"""Additive hook generator. Reject unknown seams rather than replacing a user's app."""
from pathlib import Path
import re
ROOT=Path(__file__).resolve().parents[1]
MARK='JARVIS_DOWNLOADS_PASS30'
def patch_server(text: str) -> str:
    if '// '+MARK in text: return text
    # Preserve the existing authentication, private state and model provider contract.
    seam='  const user = await authenticate(req, config);'
    if text.count(seam)!=1: raise ValueError('Cannot find a unique authenticated server boundary; no source was changed.')
    text='// '+MARK+'\nimport { handleDownloads } from "./download-api.mjs";\n'+text
    return text.replace(seam,seam+'\n  if (await handleDownloads(req, res, url, user, config)) return;',1)

def patch_html(text: str) -> str:
    start='<!-- '+MARK+' CSS -->'; end='<!-- /'+MARK+' CSS -->'
    text=re.sub(re.escape(start)+r'.*?'+re.escape(end)+r'\n?','',text,flags=re.S)
    js_start='// '+MARK+' BEGIN'; js_end='// '+MARK+' END'
    text=re.sub(re.escape(js_start)+r'.*?'+re.escape(js_end)+r'\n?','',text,flags=re.S)
    if '</head>' not in text: raise ValueError('No HTML head found.')
    # Insert inside the existing JARVIS closure, before the first render/probe boot.
    # This leaves all previously installed routes (including later Apps routes) intact.
    seam='render();probe();'
    if text.count(seam)!=1: raise ValueError('Cannot find a unique JARVIS render boot seam. Keep the current HTML and inspect integration manually.')
    for required in ['function render(){','function go(page)','const nav=','const titles=','function header(){','async function api(']:
        if required not in text: raise ValueError('Missing supported frontend integration boundary: '+required)
    css=(ROOT/'web/downloads.css').read_text();js=(ROOT/'web/downloads.js').read_text()
    text=text.replace('</head>',start+'\n<style>\n'+css+'\n</style>\n'+end+'\n</head>',1)
    text=text.replace(seam,js_start+'\n'+js+'\n'+js_end+'\n'+seam,1)
    return text
if __name__=='__main__':
    import sys
    if len(sys.argv)!=4: raise SystemExit('usage: patch.py html|server INPUT OUTPUT')
    kind,source,dest=sys.argv[1:]; result=(patch_html if kind=='html' else patch_server)(Path(source).read_text())
    Path(dest).write_text(result)
