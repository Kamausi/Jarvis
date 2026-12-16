import base64,json,numpy as np
from pathlib import Path
from scipy.spatial import cKDTree
root=Path(__file__).resolve().parent.parent
a=json.loads((root/'public/neural-bust-points.json').read_text())
if a.get('sampling',{}).get('normalSource') == 'original-triangle-vertex-normals':
    print('Pass 44 shading already comes from the original sculpt. Rebuild with build-face-surface.py, then build-core-html.py.')
    raise SystemExit(0)
lo=np.array(a['bounds']['min']);hi=np.array(a['bounds']['max']);p=np.frombuffer(base64.b64decode(a['base64']),dtype='<u2').reshape(-1,3)/65535*(hi-lo)+lo
# Local PCA supplies surface normals; depth selection removes the points behind the front face.
near=cKDTree(p).query(p,k=22)[1];local=p[near];local-=local.mean(1,keepdims=True)
_,vv=np.linalg.eigh(np.einsum('nki,nkj->nij',local,local));n=vv[:,:,0]
center=np.array([0,1.18,0]);n[np.sum(n*(p-center),axis=1)<0]*=-1
# Current fixed camera projects along the z axis. Neighborhood depth test avoids a double surface.
q=p[:,:2].copy();q[:,1]-=1.18;q/=6.5-p[:,2:3]
idx=cKDTree(q).query(q,k=12)[1];depth=p[idx,2].max(1)
vis=(p[:,2]>depth-.055)&(n[:,2]>-.05)
light=np.clip(.22+.68*np.maximum(0,n@np.array([-.28,.48,.83]))+.22*(1-n[:,2])**2,.1,1.)
shade=np.stack([np.rint(light*255),vis.astype(int)*255],axis=1).astype('uint8')
a['surfaceShading']=base64.b64encode(shade.tobytes()).decode()
a['shadingInfo']='Per-point surface normal lighting and front-surface visibility; positions unchanged.'
(root/'public/neural-bust-points.json').write_text(json.dumps(a,separators=(',',':')))
print(f'Prepared shading for {len(p):,} points; {vis.sum():,} visible front-surface points. Run scripts/build-core-html.py to embed.')
