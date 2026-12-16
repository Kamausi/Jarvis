#!/usr/bin/env python3
"""Pass 32: additive UI + authenticated API seam; idempotent and strict."""
from pathlib import Path
BASE=Path(__file__).resolve().parents[1]
MARK='PASS32_INTELLIGENCE'
def patch_html(src:str)->str:
 if MARK in src:return src
 if src.count('render();probe();')!=1 or 'PASS31_NEURAL_GAME' not in src or 'JARVIS_DOWNLOADS_PASS30' not in src:raise ValueError('Unsupported frontend: requires preserved Pass 30 + Pass 31 integration markers')
 css=(BASE/'web/intelligence.css').read_text();js=(BASE/'web/intelligence.js').read_text()
 if '</head>' not in src:raise ValueError('HTML head missing')
 src=src.replace('</head>','<!-- '+MARK+' CSS --><style>\n'+css+'\n</style></head>',1)
 src=src.replace('render();probe();','// '+MARK+' JS\n'+js+'\nrender();probe();',1)
 return src
def patch_server(src:str)->str:
 if MARK in src:return src
 seam='  const user = await authenticate(req, config);'
 if src.count(seam)!=1:raise ValueError('Missing unique authentication boundary')
 src='// '+MARK+'\nimport {handleIntelligence} from "./intelligence-api.mjs";\n'+src
 src=src.replace(seam,seam+'\n  if (await handleIntelligence(req,res,url,user,config)) return;',1)
 return src
if __name__=='__main__':
 import sys
 if len(sys.argv)!=4:raise SystemExit('patch.py html|server SOURCE DESTINATION')
 kind,source,dest=sys.argv[1:];txt=Path(source).read_text();Path(dest).write_text({'html':patch_html,'server':patch_server}[kind](txt))
