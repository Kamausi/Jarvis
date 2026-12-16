"""Resample the user's original sculpt as visible, shaded 3D facial particles.

Build-time only. No reference artwork, textures or rendered images enter the app.
Usage: python scripts/build-face-surface.py /path/to/original.obj [--count 39000]
Dependencies: numpy, numba, scipy, opencv-python-headless.
"""
from __future__ import annotations
import argparse,array,base64,hashlib,io,json,zipfile
from pathlib import Path
import numpy as np
import cv2
from numba import njit

CAMERA=6.5
CENTER_Y=1.18

def obj_bytes(path: Path) -> bytes:
    data=path.read_bytes()
    for _ in range(3):
        if not zipfile.is_zipfile(io.BytesIO(data)): return data
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names=archive.namelist()
            name=next((x for x in names if x.lower().endswith('.obj')),None)
            if name is None: name=next((x for x in names if x.lower().endswith('.zip')),None)
            if name is None: raise ValueError('Archive contains neither OBJ nor nested ZIP')
            info=archive.getinfo(name)
            if info.file_size>180_000_000: raise ValueError('OBJ exceeds build-time limit')
            data=archive.read(name)
    raise ValueError('Archive nesting is too deep')

def read_mesh(raw: bytes):
    vertices=array.array('f');triangles=array.array('i');obj=b''
    for line in io.BytesIO(raw):
        if line.startswith(b'o '): obj=line[2:].strip()
        elif line.startswith(b'v '): vertices.extend(map(float,line.split()[1:4]))
        elif line.startswith(b'f ') and obj.lower()!=b'eyes':
            vc=len(vertices)//3
            ids=[int(s.split(b'/')[0]) for s in line.split()[1:]]
            ids=[v-1 if v>0 else vc+v for v in ids]
            for i in range(1,len(ids)-1):triangles.extend((ids[0],ids[i],ids[i+1]))
    p=np.asarray(vertices,dtype=np.float32).reshape(-1,3)
    f=np.asarray(triangles,dtype=np.int32).reshape(-1,3)
    if not len(f) or f.min()<0 or f.max()>=len(p):raise ValueError('Invalid OBJ surface')
    bounds=p[np.unique(f)];lo,hi=bounds[:,1].min(),bounds[:,1].max()
    scale=3.85/(hi-lo);p[:,0]*=scale;p[:,1]=(p[:,1]-lo)*scale-1.6;p[:,2]*=scale
    cross=np.cross(p[f[:,1]]-p[f[:,0]],p[f[:,2]]-p[f[:,0]])
    n=np.zeros_like(p)
    for k in range(3):np.add.at(n,f[:,k],cross)
    n/=np.maximum(np.linalg.norm(n,axis=1,keepdims=True),1e-8)
    c=p[f].mean(1)
    keep=(c[:,1]>.12+.56*np.minimum(abs(c[:,0])/.78,1)**1.7)&(c[:,2]>-.5)&(abs(c[:,0])<.79)
    return p,n,f[keep]

@njit(cache=True)
def visible_surface(p,n,faces,W=720,H=900,S=300.):
    uv=np.zeros((len(p),2),np.float32);inv=1/(CAMERA-p[:,2])
    for i in range(len(p)):
        uv[i,0]=(p[i,0]*CAMERA*inv[i]+1.2)*S
        uv[i,1]=(1.55-(p[i,1]-CENTER_Y)*CAMERA*inv[i])*S
    pos=np.zeros((H,W,3),np.float32);normal=np.zeros_like(pos);depth=np.full((H,W),-100.,np.float32)
    for tr in faces:
        a,b,c=tr;u0,v0=uv[a];u1,v1=uv[b];u2,v2=uv[c]
        det=(v1-v2)*(u0-u2)+(u2-u1)*(v0-v2)
        if abs(det)<1e-9:continue
        x0=max(0,int(np.floor(min(u0,u1,u2))));x1=min(W-1,int(np.ceil(max(u0,u1,u2))))
        y0=max(0,int(np.floor(min(v0,v1,v2))));y1=min(H-1,int(np.ceil(max(v0,v1,v2))))
        for y in range(y0,y1+1):
            for x in range(x0,x1+1):
                alpha=((v1-v2)*(x+.5-u2)+(u2-u1)*(y+.5-v2))/det
                beta=((v2-v0)*(x+.5-u2)+(u0-u2)*(y+.5-v2))/det;gamma=1-alpha-beta
                if min(alpha,beta,gamma)<-1e-6:continue
                den=alpha*inv[a]+beta*inv[b]+gamma*inv[c]
                A=alpha*inv[a]/den;B=beta*inv[b]/den;C=gamma*inv[c]/den
                z=A*p[a,2]+B*p[b,2]+C*p[c,2]
                if z<depth[y,x]:continue
                depth[y,x]=z
                for k in range(3):
                    pos[y,x,k]=A*p[a,k]+B*p[b,k]+C*p[c,k]
                    normal[y,x,k]=A*n[a,k]+B*n[b,k]+C*n[c,k]
    return pos,normal,depth

def build(path:Path,count:int=39000) -> dict:
    if not 6000<=count<=80000:raise ValueError('Particle count must be 6,000–80,000')
    raw=obj_bytes(path);p,n,f=read_mesh(raw);pos,norm,depth=visible_surface(p,n,f)
    norm/=np.maximum(np.linalg.norm(norm,axis=2,keepdims=True),1e-8)
    mask=(depth>-99)&(norm[:,:,2]>.025)
    x,y,z=pos[:,:,0],pos[:,:,1],pos[:,:,2]
    # Ears are part of the sculpt, not separate objects. Exclude their side lobes.
    ears=(abs(x)>.695)&(y>.71)&(y<1.34)&(z<.44)
    mask &= ~ears
    mask &= (y>=.12+.56*np.minimum(abs(x)/.78,1)**1.7)&(z>-.50)
    key=np.array([-.40,.58,.70]);key/=np.linalg.norm(key)
    fill=np.array([.8,.1,.5]);fill/=np.linalg.norm(fill)
    lit=np.clip(.035+.85*np.maximum(0,norm@key)+.09*np.maximum(0,norm@fill),0,1)**1.60
    # Prefer enough samples at small features without changing surface positions.
    lips=np.exp(-((x/.36)**2+((y-.48)/.18)**2))
    nose=np.exp(-((x/.22)**2+((y-.90)/.39)**2))
    brows=np.exp(-(((abs(x)-.33)/.24)**2+((y-1.20)/.22)**2))
    weight=(.78+1.55*lips+1.15*nose+.60*brows)[mask].astype(np.float64)
    ids=np.flatnonzero(mask);rng=np.random.default_rng(44)
    if len(ids)<count:raise ValueError('Not enough visible source surface')
    chosen=ids[rng.choice(len(ids),size=count,replace=False,p=weight/weight.sum())]
    points=pos.reshape(-1,3)[chosen];normals=norm.reshape(-1,3)[chosen]
    light=lit.ravel()[chosen]
    lo,hi=points.min(0).astype('float64'),points.max(0).astype('float64')
    quant=np.clip(np.rint((points-lo)*65535/np.maximum(hi-lo,1e-9)),0,65535).astype('<u2')
    shading=np.column_stack([np.rint(light*255),np.full(count,255)]).astype('uint8')
    contours,_=cv2.findContours(mask.astype('uint8'),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
    outline=cv2.approxPolyDP(max(contours,key=cv2.contourArea),1.4,True).reshape(-1,2).astype(float)
    outline[:,0]=(outline[:,0]+.5)/300-1.2;outline[:,1]=1.55-(outline[:,1]+.5)/300
    out={'count':count,'bounds':{'min':lo.round(7).tolist(),'max':hi.round(7).tolist()},'base64':base64.b64encode(quant.tobytes()).decode(),
         'profile':'face-only','source':'user-provided-sculpt-head-no-eyes-no-ears-shoulders',
         'surfaceShading':base64.b64encode(shading.tobytes()).decode(),
         'surfaceNormals':base64.b64encode(np.rint(normals*127).clip(-127,127).astype('int8').tobytes()).decode(),
         'faceContour':outline.round(5).tolist(),
         'shadingInfo':'Original smooth triangle normals, directional lighting, visible-surface sampling; no image-based face.',
         'sampling':{'normalSource':'original-triangle-vertex-normals','referenceArtworkUsed':False,'sourceObjSHA256':hashlib.sha256(raw).hexdigest(),'camera':CAMERA,'centerY':CENTER_Y,'seed':44}}
    return out

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('source',type=Path);parser.add_argument('--count',type=int,default=39000)
    args=parser.parse_args();data=build(args.source,args.count)
    target=Path(__file__).resolve().parents[1]/'public/neural-bust-points.json'
    target.write_text(json.dumps(data,separators=(',',':')))
    print(f'Wrote {data["count"]:,} visible source-mesh face particles to {target}')
