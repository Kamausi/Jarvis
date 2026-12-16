from pathlib import Path
import re
root=Path(__file__).resolve().parent.parent
html=(root/'index.html').read_text()
script=(root/'public/neural-bust-core.js').read_text()
cloud=(root/'public/neural-bust-points.json').read_text()
html=re.sub(r'<script id="jarvisBustRenderer">[\s\S]*?</script>',lambda m:'<script id="jarvisBustRenderer">\n'+script+'\n</script>',html,count=1)
html=re.sub(r'(<script id="jarvisBustPointData" type="application/json">)[^<]+(</script>)',lambda m:m[1]+cloud+m[2],html,count=1)
(root/'index.html').write_text(html)
print('Updated embedded renderer and face data in index.html')
