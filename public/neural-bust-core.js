/* JARVIS / 51 — one live, face-only + original neural-orb composition.
 * The face pose is fixed. Its material shimmers while the cage, filaments,
 * orbital tracers and data nodes move independently. No reference artwork.
 * The host owns requestAnimationFrame; dispose() releases every added layer.
 */
(function(root){
'use strict';
const VERSION='51', TAU=Math.PI*2, BUST_ID='jarvisBustPointData';
const clip=(v,a,b)=>Math.max(a,Math.min(b,v));
// The crown has a local, continuous taper. Facial landmarks below it are rigid.
const FACE_SCALE=.5865, FACE_CENTER=.98, CAMERA=6.5;
// A uniform 0.85 projected scale; the approved sculpt/pose is never resquashed.
const FACE_DOT_SCALE=.85;
const FACE_PITCH=-.060, PIVOT_Y=1.115, PIVOT_Z=1.20;
const smooth=(a,b,v)=>{const u=clip((v-a)/(b-a),0,1);return u*u*(3-2*u);};
function crownSlope(y){const u=clip((y-1.52)/.90,0,1);return 1-(.20/.90)*6*u*(1-u);}
function sculptFace(x,y,z){
 const Y=y-.20*smooth(1.52,2.42,y),dy=Y-PIVOT_Y,dz=z-PIVOT_Z;
 const c=Math.cos(FACE_PITCH),s=Math.sin(FACE_PITCH);
 return [x,PIVOT_Y+c*dy-s*dz,PIVOT_Z+s*dy+c*dz];
}
function faceOutline(p){
 // Recompute occlusion from the SAME posed 3D points used by both renderers.
 const rows=128,lo=new Float32Array(rows).fill(Infinity),hi=new Float32Array(rows).fill(-Infinity);
 for(let i=0;i<p.length;i+=3){const f=CAMERA/(CAMERA-p[i+2]),x=p[i]*f,y=(p[i+1]-FACE_CENTER)*f,k=clip(Math.floor((y+1.55)/3.0*rows),0,rows-1);lo[k]=Math.min(lo[k],x);hi[k]=Math.max(hi[k],x);}
 const left=[],right=[];
 for(let k=0;k<rows;k++)if(Number.isFinite(lo[k])){const y=(k+.5)/rows*3.0-1.55;left.push([lo[k],y]);right.push([hi[k],y]);}
 return left.concat(right.reverse());
}
let cached=null;
function bytes(s){const b=atob(s),a=new Uint8Array(b.length);for(let i=0;i<b.length;i++)a[i]=b.charCodeAt(i);return a;}
function unpack(){
 if(cached)return cached;
 const tag=document.getElementById(BUST_ID);if(!tag)throw Error('Face geometry is missing');
 const data=JSON.parse(tag.textContent),raw=bytes(data.base64);
 if(data.profile!=='face-only'||data.count!==39000||raw.length!==data.count*6)throw Error('Invalid face-only geometry');
 const p=new Float32Array(data.count*3),v=new DataView(raw.buffer);
 for(let i=0;i<data.count;i++)for(let j=0;j<3;j++)p[i*3+j]=data.bounds.min[j]+v.getUint16(i*6+j*2,true)/65535*(data.bounds.max[j]-data.bounds.min[j]);
 const shade=data.surfaceShading?bytes(data.surfaceShading):null;
 if(shade&&shade.length!==data.count*2)throw Error('Invalid face surface shading');
 const source=new Float32Array(p),lip=new Float32Array(data.count);
 const rawNormals=data.surfaceNormals?bytes(data.surfaceNormals):null;
 const normals=rawNormals?new Int8Array(rawNormals.buffer):null;
 const visible=[],c=Math.cos(FACE_PITCH),sn=Math.sin(FACE_PITCH);
 for(let i=0;i<data.count;i++){
  const x=source[i*3],y=source[i*3+1],z=source[i*3+2],q=sculptFace(x,y,z);
  p.set(q,i*3);lip[i]=Math.exp(-(x*x+(y-.50)**2+(z-1.02)**2)/.09);
  if(shade){
   if(normals){
    let nx=normals[i*3]/127,ny=normals[i*3+1]/127/crownSlope(y),nz=normals[i*3+2]/127;
    const Y=ny*c-nz*sn,Z=ny*sn+nz*c,n=Math.hypot(nx,Y,Z)||1;
    nx/=n;ny=Y/n;nz=Z/n;
    const key=Math.max(0,nx*-.402+ny*.584+nz*.705),fill=Math.max(0,nx*.843+ny*.105+nz*.527);
    shade[i*2]=Math.round(255*clip(Math.pow(.035+.85*key+.09*fill,1.60),0,1));
   }
   // Conserve particle brightness as the crown shortens; softly dissolve the cap.
   shade[i*2+1]=Math.round(shade[i*2+1]*crownSlope(y)*(1-.93*smooth(1.62,2.22,y)));
  }
  if(!shade||shade[i*2+1]>0)visible.push(i);
 }
 const grain=new Float32Array(data.count);for(let i=0;i<data.count;i++){const r=Math.sin((i+1)*12.9898)*43758.5453;grain[i]=r-Math.floor(r);}
 const accent=new Float32Array(data.count);
 for(let i=0;i<data.count;i++)accent[i]=surfaceAccent(p[i*3],p[i*3+1],p[i*3+2],grain[i]);
 const material=new Float32Array(data.count*3);
 for(let i=0;i<data.count;i++)material.set(particleMaterial(p[i*3],p[i*3+1],p[i*3+2],grain[i],shade?shade[i*2]/255:.6),i*3);
 const radiance=new Float32Array(data.count*2);
 // Lighting parameters are static: avoid tens of thousands of pow calls and
 // temporary arrays in the Canvas2D animation loop on phones.
 for(let i=0;i<data.count;i++)radiance.set(faceTone(shade?shade[i*2]/255:.6,material[i*3],material[i*3+1],grain[i]),i*2);
 return cached={p,source,shade,visible,grain,lip,accent,material,radiance,contour:faceOutline(p),count:data.count};
}
function values(v){v=v||{};return {mind:clip(Number(v.mind)||0,0,5),language:clip(Number(v.language)||0,0,5),body:clip(Number(v.body)||0,0,5),wave:clip(Number(v.wave)||0,0,2)};}
function energy(s){return clip((s.mind+s.language+s.body)/12,0,1);}
function frameLayout(canvas){
 const r=canvas.getBoundingClientRect(),dpr=Math.min(root.devicePixelRatio||1,1.65);
 const w=Math.max(1,Math.round(r.width*dpr)),h=Math.max(1,Math.round(r.height*dpr));
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
 // Largest round globe inside the existing panel, with narrow HUD clearance.
 // Never stretch the sphere or the face when the panel changes aspect ratio.
 const radius=Math.max(1,Math.min(w*.462,(h-60*dpr)*.5));
 return {w,h,dpr,cx:w*.5,cy:(h-7*dpr)*.5,radius};
}
function projectPrepared(x,y,z,t,wave,L){
 const ripple=(.0024+wave*.006)*Math.sin(y*12-x*5+t*2.3)*Math.cos(z*5.5-t*1.1);
 const scale=L.radius*FACE_SCALE*CAMERA/(CAMERA-z);
 return [L.cx+(x+ripple*.15)*scale,L.cy-(y-FACE_CENTER+ripple)*scale,z];
}
// Registered to the sphere, not the dimensions of a particular screenshot.
function titleLayout(L){return {x:L.cx,y:L.cy-L.radius*.78,mainSize:L.radius*.123,subtitleSize:L.radius*.061,tracking:L.radius*.046,subtitleTracking:L.radius*.0283,gap:L.radius*.029};}
function particleMaterial(x,y,z,grain,light){
 // Three spatial scales: broad vacancies, medium luminous islands, fine flecks.
 const broad=.50+.28*Math.sin(x*4.1+y*3.7+z*1.7)+.22*Math.sin(y*6.5-x*3.4)*Math.cos(z*4.2+x*3.5);
 const meso=.5+.5*Math.sin(x*15.7+y*12.9+z*7.4)*Math.cos(y*19.1-x*8.3+z*3.8);
 const island=smooth(.25,.75,broad*.72+meso*.28);
 const coverage=.16+.84*island;
 const emission=clip(Math.pow(island,2.25)*(.40+1.36*meso)*(.32+.68*Math.sqrt(light)),0,1.80);
 const size=.62+.44*grain+(.20+.28*meso)*smooth(.91,.995,grain);
 return [coverage,emission,size];
}
// Feature-specific protection replaces the old blanket elliptical exclusion zone.
function featureVisibility(q,L){
 const x=(q[0]-L.cx)/L.radius,y=(L.cy-q[1])/L.radius;
 const gaussian=(X,Y,sx,sy)=>Math.exp(-(((x-X)/sx)**2+((y-Y)/sy)**2));
 const eyeX=.335*FACE_SCALE*CAMERA/(CAMERA-PIVOT_Z),eyeY=(PIVOT_Y-FACE_CENTER)*FACE_SCALE*CAMERA/(CAMERA-PIVOT_Z);
 const protectedFeature=Math.max(gaussian(-eyeX,eyeY,.12,.052),gaussian(eyeX,eyeY,.12,.052),gaussian(0,-.095,.09,.22),gaussian(0,-.352,.145,.065));
 const boundary=smooth(.24,.78,Math.sqrt(x*x/.48+y*y/.86));
 return clip((.56+.40*boundary)*(1-.87*protectedFeature),.055,.96);
}
function projectFace(x,y,z,t,wave,L){return projectPrepared(...sculptFace(x,y,z),t,wave,L);}
// Material-only contrast: anchored to the existing model coordinates, not a new shape.
function surfaceAccent(x,y,z,grain){
 const field=.5+.5*Math.sin(x*8.3+y*9.1+z*6.4)*Math.cos(x*12.7-y*5.3+z*8.8);
 return (.65+.48*field+.10*grain)*(1-.24*smooth(.48,.82,Math.abs(x)));
}
function energyCluster(v,t){
 // Patch centers lie ON the visible unit hemisphere. Previous centers were
 // inside the sphere, so they barely illuminated nodes beside the face.
 const anchors=[[-.62,.45],[.62,.45],[-.64,-.30],[.64,-.30],[-.30,.68],[.30,.68]];
 let front=0;
 for(const [x,y] of anchors){const z=Math.sqrt(1-x*x-y*y),d=(v[0]-x)**2+(v[1]-y)**2+(v[2]-z)**2;front=Math.max(front,Math.exp(-d/.068));}
 const rimA=Math.exp(-((v[0]-.70)**2+(v[1]-.714)**2+v[2]*v[2])/.070);
 const rimB=Math.exp(-((v[0]+.70)**2+(v[1]+.714)**2+v[2]*v[2])/.070);
 const wave=.5+.5*Math.sin(v[0]*5.8+v[1]*4.2-v[2]*2.7-t*.20);
 return clip(.93*Math.max(front,rimA,rimB)+.12*Math.pow(wave,8),0,1);
}
function filamentStyle(depth,cluster,activity){
 const fresnel=Math.pow(1-Math.min(.99,Math.abs(depth)),1.8);
 return clip((depth>0?.105:.042)+fresnel*.18+cluster*.73+activity*.07,0,1);
}
function eyeProfile(radius){return {width:radius*.194*FACE_DOT_SCALE,height:radius*.036*FACE_DOT_SCALE};}
// Exposure affects emission, never the stored normals or vertex positions.
function faceTone(light,coverage,emission,grain){
 const lit=Math.pow(clip(light,0,1),1.28);
 const alpha=clip(((.008+lit*1.12)*(.54+.46*coverage)+emission*.34*coverage)*(.54+grain*.70)*1.22,0,1);
 const white=clip(Math.pow(clip(light,0,1),.78)*.62+emission*.22+smooth(.91,.998,grain)*.16,0,1);
 return [alpha,white];
}
function eyeFlareProfile(L){
 return {length:L.radius*.70,coreHeight:.70*L.dpr,bloomHeight:5.4*L.dpr};
}
function makeFace2D(canvas,data){
 const ctx=canvas.getContext('2d',{alpha:true});if(!ctx)return null;
 const {p,shade,visible,grain,lip,accent,material,radiance}=data;
 const tones=Array.from({length:48},(_,i)=>`rgb(${Math.round(8+i*4.43)},255,${Math.round(160+i*2.0)})`);
 return {kind:'bust-canvas2d',render(t,_rx,_ry,s,L){
  ctx.clearRect(0,0,L.w,L.h);ctx.globalCompositeOperation='lighter';
  const act=energy(s),dot=clip(L.radius*.0074,.72*L.dpr,1.85*L.dpr)*FACE_DOT_SCALE;
  for(let k=0;k<visible.length;k++){
   const i=visible[k],x=p[i*3],y=p[i*3+1],z=p[i*3+2],g=grain[i];
   const q=projectPrepared(x,y,z,t,s.wave,L),light=shade?shade[i*2]/255:.6;
   const shimmer=.84+.16*Math.sin(t*3.0+y*9.8+x*17.0+z*11.0);
   const band=Math.pow(Math.max(0,Math.sin(y*3.1-t*1.25)),12);
   const language=lip[i];
   // Low ambient floor preserves the real brow, nose and lip recesses.
   // Dense visible-surface sampling supplies detail, not a brighter skull rim.
   const alpha=radiance[i*2],white=radiance[i*2+1];
   ctx.globalAlpha=clip(alpha*shimmer*(1+band*.18+language*s.language*.13+act*.13),0,.98)*(shade?shade[i*2+1]/255:1);
   ctx.fillStyle=tones[Math.min(47,Math.floor(clip(white+band*.04,0,1)*47))];
   const size=dot*material[i*3+2]*(1+band*.10);
   ctx.fillRect(q[0]-size*.5,q[1]-size*.5,size,size);
  }
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
 },dispose(){}};
}
function makeFaceGPU(canvas,data){
 let gl;try{gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:false,stencil:false,premultipliedAlpha:true,powerPreference:'low-power'});}catch{return null;}
 if(!gl)return null;
 const vertex=`#version 300 es
 precision highp float;
 in vec3 aPosition;in vec2 aShade;in float aGrain;in float aLip;in vec3 aMaterial;
 uniform float uTime,uWave,uRadius,uDpr;uniform vec2 uViewport,uCenter;uniform vec3 uAct;
 out float vAlpha;out vec3 vColor;
 void main(){
  vec3 p=aPosition;
  float ripple=(.0024+uWave*.006)*sin(p.y*12.-p.x*5.+uTime*2.3)*cos(p.z*5.5-uTime*1.1);
  float scale=uRadius*${FACE_SCALE}*${CAMERA.toFixed(1)}/(${CAMERA.toFixed(1)}-p.z);
  vec2 screen=uCenter+vec2((p.x+ripple*.15)*scale,-(p.y-${FACE_CENTER}+ripple)*scale);
  gl_Position=vec4(screen.x/uViewport.x*2.-1.,1.-screen.y/uViewport.y*2.,0.,1.);
  float shimmer=.84+.16*sin(uTime*3.+p.y*9.8+p.x*17.+p.z*11.);
  float band=pow(max(0.,sin(p.y*3.1-uTime*1.25)),12.);
  float lang=aLip;
  float act=clamp((uAct.x+uAct.y+uAct.z)/12.,0.,1.);
  float lit=pow(clamp(aShade.x,0.,1.),1.28);
  float exposure=clamp(((.008+lit*1.12)*(.54+.46*aMaterial.x)+aMaterial.y*.34*aMaterial.x)*(.54+aGrain*.70)*1.22,0.,1.);
  vAlpha=clamp(exposure*shimmer*(1.+band*.18+lang*uAct.y*.13+act*.13),0.,.98)*aShade.y;
  float color=clamp(pow(clamp(aShade.x,0.,1.),.78)*.62+aMaterial.y*.22+smoothstep(.91,.998,aGrain)*.16+band*.04,0.,1.);
  vColor=mix(vec3(.0314,1.,.6275),vec3(.8478,1.,.9961),color);
  gl_PointSize=clamp(uRadius*.0074,.72*uDpr,1.85*uDpr)*${FACE_DOT_SCALE}*aMaterial.z*(1.+band*.10)*1.37;
 }`;
 const fragment=`#version 300 es
 precision mediump float;in float vAlpha;in vec3 vColor;out vec4 fragColor;
 void main(){float d=length(gl_PointCoord-.5);if(d>.5||vAlpha<.005)discard;float a=vAlpha*(1.-smoothstep(.24,.5,d));fragColor=vec4(vColor*a,a);}`;
 let program,vao;const buffers=[];
 try{
  function compile(type,src){const sh=gl.createShader(type);gl.shaderSource(sh,src);gl.compileShader(sh);if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)){const e=gl.getShaderInfoLog(sh);gl.deleteShader(sh);throw Error(e);}return sh;}
  const vs=compile(gl.VERTEX_SHADER,vertex),fs=compile(gl.FRAGMENT_SHADER,fragment);program=gl.createProgram();gl.attachShader(program,vs);gl.attachShader(program,fs);gl.linkProgram(program);gl.deleteShader(vs);gl.deleteShader(fs);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
  vao=gl.createVertexArray();gl.bindVertexArray(vao);
  function attribute(name,array,size){const b=gl.createBuffer();buffers.push(b);gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,array,gl.STATIC_DRAW);const i=gl.getAttribLocation(program,name);gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,size,gl.FLOAT,false,0,0);}
  attribute('aPosition',data.p,3);
  const sh=new Float32Array(data.count*2);for(let i=0;i<data.count;i++){sh[i*2]=data.shade?data.shade[i*2]/255:.6;sh[i*2+1]=data.shade?data.shade[i*2+1]/255:1;}
  attribute('aShade',sh,2);attribute('aGrain',data.grain,1);attribute('aLip',data.lip,1);attribute('aMaterial',data.material,3);gl.bindVertexArray(null);
  const u=Object.fromEntries(['uTime','uWave','uRadius','uDpr','uViewport','uCenter','uAct'].map(n=>[n,gl.getUniformLocation(program,n)]));
  gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.ONE,gl.ONE,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.disable(gl.DEPTH_TEST);
  return {kind:'bust-webgl2',render(t,_rx,_ry,s,L){
   gl.viewport(0,0,L.w,L.h);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.useProgram(program);gl.bindVertexArray(vao);
   gl.uniform1f(u.uTime,t);gl.uniform1f(u.uWave,s.wave);gl.uniform1f(u.uRadius,L.radius);gl.uniform1f(u.uDpr,L.dpr);gl.uniform2f(u.uViewport,L.w,L.h);gl.uniform2f(u.uCenter,L.cx,L.cy);gl.uniform3f(u.uAct,s.mind,s.language,s.body);
   gl.drawArrays(gl.POINTS,0,data.count);gl.bindVertexArray(null);
  },dispose(){buffers.forEach(b=>gl.deleteBuffer(b));gl.deleteVertexArray(vao);gl.deleteProgram(program);}};
 }catch(e){buffers.forEach(b=>gl.deleteBuffer(b));if(vao)gl.deleteVertexArray(vao);if(program)gl.deleteProgram(program);console.warn('Neural core: GPU unavailable, switching to live Canvas2D.',String(e));return {failed:true};}
}
// Fallback uses the exact Pass 33 orb generator. The dashboard passes its own
// existing hudGeometry, so both original cores really feed this composition.
function originalOrb(){
 const points=[],lines=[];let seed=1445;const rnd=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;};
 for(let i=0;i<3000;i++){const theta=rnd()*TAU,v=rnd()*2-1,phi=Math.acos(v),ring=Math.sqrt(1-v*v),band=Math.sin(theta*8+phi*3)*.08+Math.cos(theta*13-phi*5)*.035,shell=i%7===0?.48:i%5===0?.75:1,r=(1.25+rnd()*.49+band)*shell;let x=r*ring*Math.cos(theta),y=r*v,z=r*ring*Math.sin(theta);const twist=.13*Math.sin(3*phi+theta*5);x+=twist*z;z-=twist*x;points.push(x,y,z,rnd()>.87?3.6:1.5+rnd()*1.3,rnd()*6.28,.25+rnd()*.75);}
 for(let k=0;k<48;k++){const az=rnd()*TAU,elevation=(rnd()-.5)*1.5,turns=.55+rnd()*1.5,r0=.67+rnd()*.75,speed=rnd()*TAU;let prev=null;for(let j=0;j<=80;j++){const t=j/80,a=az+t*turns*TAU,r=r0+Math.sin(t*16+speed)*.09+Math.cos(t*21+k)*.055,x=Math.cos(a)*r*Math.cos(elevation+.35*Math.sin(t*7+speed)),z=Math.sin(a)*r*Math.cos(elevation+.35*Math.sin(t*7+speed)),y=r*Math.sin(elevation+.35*Math.sin(t*7+speed)),cur=[x,y,z,1,0,.3+Math.sin(t*Math.PI)*.45];if(prev)lines.push(...prev,...cur);prev=cur;if(j%4===0)points.push(x,y,z,2.4+rnd()*1.5,rnd()*6.28,.5+rnd()*.5);}}
 return {points:new Float32Array(points),lines:new Float32Array(lines)};
}
function makeSphericalGrid(){
 // Subdivided icosahedron: shared vertices, local edges, no screen-space fake circles.
 const t=(1+Math.sqrt(5))/2,unit=v=>{const n=Math.hypot(...v);return v.map(x=>x/n);};
 const vertices=[[-1,t,0],[1,t,0],[-1,-t,0],[1,-t,0],[0,-1,t],[0,1,t],[0,-1,-t],[0,1,-t],[t,0,-1],[t,0,1],[-t,0,-1],[-t,0,1]].map(unit);
 let faces=[[0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],[1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],[3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],[4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]];
 for(let level=0;level<3;level++){
  const cache=new Map(),next=[];
  const mid=(a,b)=>{const k=Math.min(a,b)+':'+Math.max(a,b);if(cache.has(k))return cache.get(k);const i=vertices.length;vertices.push(unit(vertices[a].map((v,j)=>(v+vertices[b][j])*.5)));cache.set(k,i);return i;};
  for(const [a,b,c] of faces){const A=mid(a,b),B=mid(b,c),C=mid(c,a);next.push([a,A,C],[b,B,A],[c,C,B],[A,B,C]);}faces=next;
 }
 const seen=new Set(),edges=[];
 for(const [a,b,c] of faces)for(const [u,v] of [[a,b],[b,c],[c,a]]){const k=Math.min(u,v)+':'+Math.max(u,v);if(!seen.has(k)){seen.add(k);edges.push([u,v]);}}
 return {vertices,edges};
}
function spherePose(x,y,z,t,L,radius=1){
 const spin=t*.105+.36,tilt=.32,roll=.10;
 const c=Math.cos(spin),s=Math.sin(spin),C=Math.cos(tilt),S=Math.sin(tilt),cr=Math.cos(roll),sr=Math.sin(roll);
 const a=x*c+z*s,b=-x*s+z*c,Y=y*C-b*S,Z=y*S+b*C,X=a*cr-Y*sr,V=a*sr+Y*cr;
 const perspective=4.8/(4.8-Z*radius),scale=.97805*radius*perspective;
 return [L.cx+X*scale*L.radius,L.cy-V*scale*L.radius,Z,X,V];
}
function shellPoint(x,y,z,t,L,phase=0){const n=Math.hypot(x,y,z)||1;return spherePose(x/n,y/n,z/n,t,L,.976+.014*Math.sin(phase+t*.83));}
function ringPoint(a,t,L,band=0){
 const angle=a+t*(band?-.10:.12),x=Math.cos(angle),z=Math.sin(angle);
 const tilt=[.100,.157,-.093][band]+.014*Math.sin(t*.32+band),roll=[0,.032,-.026][band]+.006*Math.sin(t*.23+band);
 // The globe now fills the frame. Fit ring extremities without cropping or shifting its equator.
 const r=Math.min(L.radius*[1.15,1.112,1.064][band],L.w*.485-(band*.75*L.dpr));
 const y=z*Math.sin(tilt)+x*roll;
 // Center the orbital rings on the sphere equator instead of floating high.
 return [L.cx+x*r,L.cy+y*r+L.radius*.003,z];
}
function rimAttenuation(q,L){
 const X=(q[0]-L.cx)/L.radius,Y=(q[1]-L.cy)/L.radius;
 // Preserve readable facial features instead of putting an opaque web over them.
 return clip((X*X/.40+Y*Y/.79-.50)*1.30,.025,1);
}
function glow(ctx,x,y,size,amount,L,spark=true){
 const r=Math.max(1,size*L.dpr),g=ctx.createRadialGradient(x,y,0,x,y,r*6);
 amount=clip(amount,0,1);
 g.addColorStop(0,`rgba(231,255,251,${amount})`);g.addColorStop(.10,`rgba(83,255,206,${amount*.98})`);g.addColorStop(.32,`rgba(0,255,148,${amount*.32})`);g.addColorStop(1,'rgba(0,220,135,0)');
 ctx.fillStyle=g;ctx.fillRect(x-r*6,y-r*6,r*12,r*12);
 if(spark){ctx.strokeStyle=`rgba(156,255,233,${amount*.80})`;ctx.lineWidth=.65*L.dpr;ctx.beginPath();ctx.moveTo(x-r*4,y);ctx.lineTo(x+r*4,y);ctx.moveTo(x,y-r*2);ctx.lineTo(x,y+r*2);ctx.stroke();}
}
// A thin, seeded 3D particle veil bridges the existing face and sphere.
// These are extra shell points, not replacements or deformations of the face.
function makeBoundaryClusters(){
 // Unequal populations and widths bridge face -> interior volume -> shell.
 const centers=[[-.52,.43,220,.115,.110],[.56,.39,152,.080,.135],[-.53,-.20,184,.110,.145],[.55,-.27,120,.085,.100],[-.14,.58,190,.180,.095],[.30,.60,90,.110,.075],[-.34,-.54,106,.130,.100],[.38,-.55,90,.110,.075]];
 let seed=5050;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
 for(const c of centers)c[2]*=2;
 const clusterCounts=centers.map(c=>c[2]),count=clusterCounts.reduce((a,b)=>a+b,0),points=new Float32Array(count*6),edges=[];
 const unit=v=>{const n=Math.hypot(...v)||1;return v.map(x=>x/n);};
 let start=0;
 for(const [x,y,population,sx,sy] of centers){
  const C=[x,y,Math.sqrt(1-x*x-y*y)],U=unit([C[2],0,-C[0]]),V=[C[1]*U[2],C[2]*U[0]-C[0]*U[2],-C[1]*U[0]];
  for(let k=0;k<population;k++){
   const i=start+k,u=Math.sqrt(-2*Math.log(Math.max(.001,random()))),a=random()*TAU;
   const gx=clip(u*Math.cos(a),-2.3,2.3),gy=clip(u*Math.sin(a),-2.3,2.3);
   const q=unit(C.map((v,j)=>v+U[j]*gx*sx+V[j]*gy*sy));
   const r=.69+random()*.295,phase=random()*TAU,central=Math.exp(-(gx*gx+gy*gy)/3);
   points.set([q[0]*r,q[1]*r,q[2]*r,.32+Math.pow(random(),2)*1.40,phase,.20+.78*central],i*6);
   const neighbors=[];
   for(let j=Math.max(start,i-24);j<i;j++){
    const d=Math.hypot(points[j*6]-points[i*6],points[j*6+1]-points[i*6+1],points[j*6+2]-points[i*6+2]);
    if(d<.078)neighbors.push([j,d]);
   }
   neighbors.sort((a,b)=>a[1]-b[1]);for(const [j] of neighbors.slice(0,2))edges.push([j,i]);
  }
  start+=population;
 }
 return {count,clusterCounts,points,edges,projected:new Array(count)};
}
function clusterPoint(p,t,L){
 const phase=p[4],breathe=.008*Math.sin(t*.72+phase);
 const x=p[0]*(1+breathe)+.004*Math.sin(t*.67+phase*2);
 const y=p[1]*(1+breathe)+.006*Math.cos(t*.58+phase);
 const z=p[2]+.006*Math.sin(t*.63+phase*1.3);
 const scale=.97805*4.8/(4.8-z);
 return [L.cx+x*scale*L.radius,L.cy-y*scale*L.radius,z];
}
function clusterVeilWeight(q,L){
 const x=(q[0]-L.cx)/L.radius,y=(q[1]-L.cy)/L.radius;
 return featureVisibility(q,L)*(1-smooth(.97,1.06,Math.hypot(x,y)));
}

function drawBoundaryClusters(ctx,cloud,t,s,L){
 const previousComposite=ctx.globalCompositeOperation,previousAlpha=ctx.globalAlpha;
 const p=cloud.points,q=cloud.projected,E=energy(s);
 for(let i=0;i<cloud.count;i++)q[i]=clusterPoint(p.subarray(i*6,i*6+6),t,L);
 ctx.globalCompositeOperation='lighter';ctx.globalAlpha=1;
 // Short conductive wisps between concentrated points, with a subdued web.
 ctx.beginPath();
 for(const [a,b] of cloud.edges){
  if(clusterVeilWeight(q[a],L)<.32)continue;
  ctx.moveTo(q[a][0],q[a][1]);ctx.lineTo(q[b][0],q[b][1]);
 }
 ctx.lineWidth=.38*L.dpr;ctx.strokeStyle=`rgba(36,255,146,${.055+.020*E})`;ctx.stroke();
 for(let i=0;i<cloud.count;i++){
  const k=i*6,phase=p[k+4],weight=p[k+5];
  const flicker=.68+.32*Math.sin(t*1.45+phase+q[i][0]*.007)**2;
  const alpha=clip((.35+.68*weight)*flicker*clusterVeilWeight(q[i],L)*(1+.15*E),0,1);
  const size=p[k+3]*L.dpr*(.88+.20*flicker);
  ctx.fillStyle=`rgba(${Math.round(35+weight*140)},255,${Math.round(129+weight*72)},${alpha})`;
  ctx.fillRect(q[i][0]-size*.5,q[i][1]-size*.5,size,size);
  // Limited localized bloom, never a uniform bright coating over the face.
  if(i%13===0&&alpha>.30)glow(ctx,q[i][0],q[i][1],1.05+weight*.65,alpha*.84,L,false);
 }
 ctx.globalAlpha=previousAlpha;ctx.globalCompositeOperation=previousComposite;
}
// Deterministic, tiny live specks. The face samples remain anchored to the
// original geometry; shell specks are genuine 3D points, split at its equator.
function makeMicroField(faceData){
 const faceCount=6000,shellCount=4000,count=faceCount+shellCount;
 const points=new Float32Array(count*8),sourceIndices=new Int32Array(count).fill(-1);
 let seed=51019;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
 const eligible=faceData.visible?.length?faceData.visible:Array.from({length:faceData.count},(_,i)=>i);
 if(!eligible.length)throw Error('Micro-field requires original face samples');
 for(let i=0;i<faceCount;i++){
  const n=eligible[Math.floor(random()*eligible.length)],j=n*3;
  const light=faceData.shade?faceData.shade[n*2]/255:.6,mask=faceData.shade?faceData.shade[n*2+1]/255:1;
  sourceIndices[i]=n;
  points.set([faceData.p[j]+(random()-.5)*.005,faceData.p[j+1]+(random()-.5)*.005,faceData.p[j+2]+(random()-.5)*.003,.22+random()*.36,random()*TAU,(.08+.88*Math.pow(light,.84))*mask,1,light],i*8);
 }
 for(let i=faceCount;i<count;i++){
  const y=random()*2-1,a=random()*TAU,r=.946+random()*.054,h=Math.sqrt(1-y*y);
  points.set([h*Math.cos(a)*r,y*r,h*Math.sin(a)*r,.20+random()*.37,random()*TAU,.40+random()*.56,0,.6+random()*.4],i*8);
 }
 // Batching avoids allocating color strings or paths for every new speck.
 return {count,faceCount,shellCount,points,sourceIndices,buckets:Array.from({length:24},()=>[])};
}
function microPoint(p,t,L,k=0){
 if(p[k+6]===1)return projectPrepared(p[k],p[k+1],p[k+2],t,.35,L);
 const r=Math.hypot(p[k],p[k+1],p[k+2])||1;
 return spherePose(p[k]/r,p[k+1]/r,p[k+2]/r,t,L,r);
}
function drawMicroField(back,front,field,t,s,L){
 const {points:p,buckets}=field,E=energy(s);
 for(const b of buckets)b.length=0;
 for(let i=0;i<field.count;i++){
  const k=i*8,q=microPoint(p,t,L,k),onFace=p[k+6]===1,near=onFace||q[2]>0;
  const twinkle=Math.pow(.5+.5*Math.sin(t*2.20+p[k+4]),8),fade=onFace?1:(near?featureVisibility(q,L):.42);
  const alpha=clip(p[k+5]*(.24+.76*twinkle)*fade*(1+E*.18),0,.97);
  if(alpha<.027)continue;
  const size=(p[k+3]+twinkle*.12)*L.dpr,level=Math.min(11,Math.floor(alpha*12));
  buckets[(near?12:0)+level].push(q[0]-size*.5,q[1]-size*.5,size);
 }
 for(let k=0;k<24;k++){
  const ctx=k<12?back:front,bin=buckets[k],alpha=(k%12+.65)/12,white=k%12>=6;
  ctx.fillStyle=white?`rgba(223,255,253,${alpha})`:`rgba(20,255,185,${alpha})`;
  for(let j=0;j<bin.length;j+=3)ctx.fillRect(bin[j],bin[j+1],bin[j+2],bin[j+2]);
 }
}
function drawRimDashes(ctx,t,L,activity){
 const R=L.radius;ctx.save();ctx.lineWidth=.72*L.dpr;
 for(const start of [.24,1.92,3.39,5.05]){
  ctx.strokeStyle=`rgba(34,255,204,${.30+activity*.10})`;
  ctx.beginPath();ctx.arc(L.cx,L.cy,R*1.035,start,start+.44);ctx.stroke();
  for(let k=0;k<10;k++){
   const a=start+k*.030+.008*Math.sin(t*.23),r=R*1.044,extent=(k%3===0?2.4:1.3)*L.dpr;
   ctx.beginPath();ctx.moveTo(L.cx+Math.cos(a)*r,L.cy+Math.sin(a)*r);ctx.lineTo(L.cx+Math.cos(a)*(r+extent),L.cy+Math.sin(a)*(r+extent));ctx.stroke();
  }
 }
 ctx.restore();
}
function drawEyeFlare(ctx,q,L,pulse,activity){
 const f=eyeFlareProfile(L),span=f.length*.5;
 ctx.save();ctx.globalCompositeOperation='lighter';
 // Horizontal anisotropic bloom, not a full-frame bright wash.
 ctx.translate(q[0],q[1]);ctx.save();ctx.scale(span,f.bloomHeight);
 const haze=ctx.createRadialGradient(0,0,0,0,0,1);
 haze.addColorStop(0,`rgba(47,255,220,${.23+.07*activity})`);haze.addColorStop(.35,'rgba(0,246,190,.075)');haze.addColorStop(1,'rgba(0,230,176,0)');
 ctx.fillStyle=haze;ctx.fillRect(-1,-1,2,2);ctx.restore();
 const line=ctx.createLinearGradient(-span,0,span,0);
 line.addColorStop(0,'rgba(0,245,189,0)');line.addColorStop(.24,'rgba(10,255,218,.09)');line.addColorStop(.44,`rgba(181,255,249,${.51+.1*pulse})`);line.addColorStop(.5,'rgba(247,255,255,.95)');line.addColorStop(.56,`rgba(181,255,249,${.51+.1*pulse})`);line.addColorStop(.76,'rgba(10,255,218,.09)');line.addColorStop(1,'rgba(0,245,189,0)');
 ctx.fillStyle=line;ctx.fillRect(-span,-f.coreHeight*.5,span*2,f.coreHeight);ctx.restore();
}

function makeOrb(back,front,geometry,faceData){
 const rear=back?.getContext('2d',{alpha:true}),fore=front?.getContext('2d',{alpha:true});
 const geom=geometry?.points?.length?geometry:originalOrb(),nodes=geom.points,filaments=geom.lines;
 const grid=makeSphericalGrid(),boundary=makeBoundaryClusters(),micro=makeMicroField(faceData),buckets=Array.from({length:32},()=>[]);
 const nn=new Float32Array(nodes),radial=new Float32Array(nodes.length/6);
 for(let i=0;i<nn.length;i+=6){const n=Math.hypot(nn[i],nn[i+1],nn[i+2])||1;radial[i/6]=i%18===0?clip(n/1.78,.54,.96):.97;nn[i]/=n;nn[i+1]/=n;nn[i+2]/=n;}
 const projected=new Array(grid.vertices.length);
 const cut=featureVisibility;
 return {microPointCount:micro.count,microFaceCount:micro.faceCount,microShellCount:micro.shellCount,nodeCount:nodes.length/6+grid.vertices.length+boundary.count+micro.count,lineCount:filaments.length/12+grid.edges.length+boundary.edges.length,boundaryPointCount:boundary.count,latticeVertexCount:grid.vertices.length,latticeEdgeCount:grid.edges.length,source:geometry?.points?.length?'pass33-orb':'pass33-orb-fallback',
 render(t,s,L){
  if(!rear||!fore)return;
  for(const [canvas,ctx] of [[back,rear],[front,fore]]){if(canvas.width!==L.w||canvas.height!==L.h){canvas.width=L.w;canvas.height=L.h;}ctx.clearRect(0,0,L.w,L.h);ctx.globalCompositeOperation='lighter';ctx.globalAlpha=1;}
  const E=energy(s),pulse=.90+.10*Math.sin(t*1.18),R=L.radius,cx=L.cx,cy=L.cy;
  const haze=rear.createRadialGradient(cx,cy,R*.72,cx,cy,R*1.13);
  haze.addColorStop(0,'rgba(0,140,109,0)');haze.addColorStop(.58,`rgba(0,213,153,${.050*pulse})`);haze.addColorStop(.74,`rgba(0,255,184,${(.12+.05*E)*pulse})`);haze.addColorStop(1,'rgba(0,165,120,0)');
  rear.fillStyle=haze;rear.fillRect(cx-R*1.14,cy-R*1.14,R*2.28,R*2.28);
  for(let i=0;i<projected.length;i++)projected[i]=spherePose(...grid.vertices[i],t,L,.989+.004*Math.sin(t*.7));
  for(const bucket of buckets)bucket.length=0;
  // Shared edge endpoints and perspective produce a coherent volumetric cage.
  for(let i=0;i<grid.edges.length;i++){
   const [ai,bi]=grid.edges[i],a=projected[ai],b=projected[bi],near=(a[2]+b[2])*.5>0;
   const depth=(a[2]+b[2])*.5;
   const cluster=energyCluster([(a[3]+b[3])*.5,(a[4]+b[4])*.5,depth],t);
   const brightness=filamentStyle(depth,cluster,E);
   const protect=near?cut([(a[0]+b[0])*.5,(a[1]+b[1])*.5],L):1;
   const route=.28+.72*smooth(.28,.80,.5+.5*Math.sin(ai*.732+bi*1.13));
   const alpha=brightness*protect*route*.92,level=Math.min(15,Math.floor(alpha*20));
   buckets[(near?16:0)+level].push(a[0],a[1],b[0],b[1]);
  }
  for(let k=0;k<32;k++){
   const ctx=k<16?rear:fore,path=buckets[k],a=(k%16+.6)/20;
   ctx.beginPath();for(let j=0;j<path.length;j+=4){ctx.moveTo(path[j],path[j+1]);ctx.lineTo(path[j+2],path[j+3]);}
   ctx.lineWidth=2.4*L.dpr;ctx.strokeStyle=`rgba(0,255,154,${a*.16})`;ctx.stroke();
   ctx.lineWidth=.60*L.dpr;ctx.strokeStyle=`rgba(57,255,199,${Math.min(1,a*1.15)})`;ctx.stroke();
  }
  // Retain the original core's wandering filaments underneath the ordered lattice.
  for(let i=0;i<filaments.length;i+=48){
   const a=shellPoint(filaments[i],filaments[i+1],filaments[i+2],t,L),b=shellPoint(filaments[i+6],filaments[i+7],filaments[i+8],t,L),near=(a[2]+b[2])>0,ctx=near?fore:rear;
   ctx.strokeStyle=`rgba(29,255,149,${(near?.085:.07)*(near?cut(a,L):1)})`;ctx.lineWidth=.42*L.dpr;ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.stroke();
  }
  for(let i=0;i<nn.length;i+=6){
   const q=spherePose(nn[i],nn[i+1],nn[i+2],t,L,radial[i/6]+.016*Math.sin(nodes[i+4]+t*.83)),near=q[2]>0,ctx=near?fore:rear;
   const fade=near?cut(q,L):.60,blink=.30+.70*Math.pow(.5+.5*Math.sin(t*2.4+nodes[i+4]+i*.037),3);
   const alpha=clip((.32+blink*.76+.08*E)*fade,0,1),size=clip(nodes[i+3]*.39,.56,1.45)*L.dpr*(.70+.44*blink);
   ctx.fillStyle=`rgba(${Math.round(26+blink*87)},255,${Math.round(111+blink*51)},${alpha})`;ctx.fillRect(q[0]-size*.5,q[1]-size*.5,size,size);
  }
  // Luminous connected nodes, concentrated in visible clusters rather than flat noise.
  for(let i=0;i<projected.length;i++){
   const q=projected[i],near=q[2]>0,ctx=near?fore:rear,fade=near?cut(q,L):.56;
   const cluster=energyCluster([q[3],q[4],q[2]],t);
   const strength=(.17+1.02*cluster+.14*E)*fade,sz=(.57+1.80*cluster)*L.dpr;
   if((i%19===0||cluster>.70)&&fade>.26)glow(ctx,q[0],q[1],sz/L.dpr*.98,strength*.92,L,i%37===0);
   ctx.fillStyle=`rgba(218,255,248,${clip(strength,0,1)})`;ctx.beginPath();ctx.arc(q[0],q[1],sz*.54,0,TAU);ctx.fill();
  }
  // Photons move along the actual geodesic edge network; interpolation stays on-shell.
  for(let i=0;i<72;i++){
   const step=t*(.24+(i%7)*.024)+i*17.371,whole=Math.floor(step),u=step-whole;
   const [ai,bi]=grid.edges[(whole+i*29)%grid.edges.length],a=grid.vertices[ai],b=grid.vertices[bi];
   const xyz=a.map((v,k)=>v+(b[k]-v)*u),n=Math.hypot(...xyz),q=spherePose(xyz[0]/n,xyz[1]/n,xyz[2]/n,t,L,.997),near=q[2]>0,ctx=near?fore:rear;
   const opacity=(near?cut(q,L):.43)*(.65+.25*Math.sin(Math.PI*u));
   if(opacity>.20){
    if(i%2===0)glow(ctx,q[0],q[1],1.12,opacity,L);
    else {ctx.fillStyle=`rgba(219,255,249,${opacity})`;ctx.beginPath();ctx.arc(q[0],q[1],.64*L.dpr,0,TAU);ctx.fill();}
   }
  }
  // Thin globe outline. The mesh supplies the volume, not stacked outline circles.
  for(let layer=0;layer<2;layer++){
   fore.strokeStyle=`rgba(95,255,208,${layer===0?.44:.16})`;fore.lineWidth=(layer===0?.78:.42)*L.dpr;fore.beginPath();fore.arc(cx,cy,R*(1+layer*.018),0,TAU);fore.stroke();
  }
  for(let i=0;i<100;i++){
   const a=i*TAU/100+t*.022,len=i%10===0?4.8:1.4,r=R*1.052;
   fore.strokeStyle=`rgba(101,255,216,${i%10===0?.74:.26})`;fore.lineWidth=(i%10===0?1.55:.65)*L.dpr;fore.beginPath();fore.moveTo(cx+Math.cos(a)*r,cy+Math.sin(a)*r);fore.lineTo(cx+Math.cos(a)*(r+len*L.dpr),cy+Math.sin(a)*(r+len*L.dpr));fore.stroke();
  }
  drawRimDashes(fore,t,L,E);
  for(let band=0;band<3;band++){
   let prev=ringPoint(0,t,L,band);
   for(let j=1;j<=180;j++){
    const q=ringPoint(j*TAU/180,t,L,band),near=q[2]>0,ctx=near?fore:rear;
    ctx.strokeStyle=`rgba(177,255,246,${(band===0?.98:.47)*(near?(.38+.62*cut(q,L)):.56)})`;ctx.lineWidth=(band===0?1.10:.60)*L.dpr;ctx.beginPath();ctx.moveTo(prev[0],prev[1]);ctx.lineTo(q[0],q[1]);ctx.stroke();prev=q;
   }
   for(let j=0;j<3;j++){const q=ringPoint(t*(.66+band*.11)+j*TAU/3+band,t,L,band),ctx=q[2]>0?fore:rear;glow(ctx,q[0],q[1],1.65,.78*cut(q,L),L);}
  }
  for(let i=0;i<4;i++){
   const a=[-.81,-2.36,.97,2.34][i]+.075*Math.sin(t*.24+i),r=R*(.996+.003*Math.sin(t+i));
   glow(fore,cx+Math.cos(a)*r,cy+Math.sin(a)*r,2.8+.5*E,.96,L);
  }
  // Reference hierarchy: dominant lower junction, side crossings, quiet background.
  glow(fore,cx,cy+R*.997,3.65+.25*E,.98,L);
  for(const side of [-1,1])glow(fore,cx+side*Math.min(R*1.145,L.w*.485),cy+R*.003,2.5,.94,L);
  // New subpixel samples inherit facial pose / shell depth. No bitmap compositing.
  drawMicroField(rear,fore,micro,t,s,L);
  // Occlude the rear hemisphere with the newly projected, tapered head contour.
  // destination-out removes rear photons instead of painting an obsolete black dome.
  if(faceData?.contour?.length){
   rear.globalCompositeOperation='destination-out';
   const occlusion=rear.createRadialGradient(cx,cy+R*.08,0,cx,cy+R*.08,R*.71);
   occlusion.addColorStop(0,'rgba(0,0,0,.78)');occlusion.addColorStop(.58,'rgba(0,0,0,.64)');occlusion.addColorStop(1,'rgba(0,0,0,.10)');
   rear.fillStyle=occlusion;rear.beginPath();
   for(let i=0;i<faceData.contour.length;i++){const p=faceData.contour[i],x=cx+p[0]*R*FACE_SCALE,y=cy-p[1]*R*FACE_SCALE;i?rear.lineTo(x,y):rear.moveTo(x,y);}
   rear.closePath();rear.fill();rear.globalCompositeOperation='lighter';
  }
  drawBoundaryClusters(fore,boundary,t,s,L);
  for(const side of [-1,1]){
   drawEyeFlare(fore,projectFace(side*.335,1.115,1.20,t,0,L),L,pulse,E);
   const q=projectFace(side*.335,1.115,1.20,t,0,L),eye=eyeProfile(R),length=eye.width,half=eye.height/1.1;
   fore.save();fore.translate(q[0],q[1]);fore.rotate(-side*.030);
   // Elliptical bloom leaves an aperture, rather than a thin rectangular bar.
   fore.save();fore.scale(length*.84,half*4.2);const halo=fore.createRadialGradient(0,0,0,0,0,1);
   halo.addColorStop(0,'rgba(36,255,194,.57)');halo.addColorStop(.38,'rgba(0,235,180,.23)');halo.addColorStop(1,'rgba(0,225,170,0)');
   fore.fillStyle=halo;fore.fillRect(-1,-1,2,2);fore.restore();
   fore.shadowColor='#00ffb7';fore.shadowBlur=11*L.dpr;
   fore.fillStyle=`rgba(156,255,229,${.86+.10*pulse+.04*E})`;fore.beginPath();fore.moveTo(-length*.5,0);fore.quadraticCurveTo(0,-half*1.2,length*.5,0);fore.quadraticCurveTo(0,half,-length*.5,0);fore.fill();
   fore.shadowBlur=3*L.dpr;fore.fillStyle='#f1fffe';fore.beginPath();
   fore.moveTo(-length*.34,0);fore.quadraticCurveTo(0,-half*.67,length*.34,0);fore.quadraticCurveTo(0,half*.55,-length*.34,0);fore.fill();fore.restore();
  }
  rear.globalCompositeOperation=fore.globalCompositeOperation='source-over';
 },probe(t,L){const a=grid.vertices[17],b=grid.vertices[23];return {boundaryProbe:clusterPoint(boundary.points.subarray(0,6),t,L),orbProbe:shellPoint(nodes[0],nodes[1],nodes[2],t,L,nodes[4]),ringProbe:ringPoint(t*.66,t,L,0),gridFrontProbe:spherePose(...a,t,L),gridBackProbe:spherePose(...b,t,L)};}};
}
root.createJarvisBustRenderer=function(canvas,getSignals,orbGeometry){
 const data=unpack(),orbLayers=[];let disposed=false,frame=0,last=null,titleKey='';
 const title=canvas.parentElement?.querySelector?.('.hud-core-center');
 let faceCanvas=canvas,face=makeFaceGPU(canvas,data);
 // A failed shader has claimed the original context: create a local replacement
 // only inside the core, never an error poster or another dashboard.
 if(face?.failed&&canvas.parentElement){
  faceCanvas=document.createElement('canvas');faceCanvas.className='jarvis-core-fallback';faceCanvas.setAttribute('aria-hidden','true');canvas.parentElement.appendChild(faceCanvas);canvas.style.visibility='hidden';face=null;
 }
 face=face||makeFace2D(faceCanvas,data);if(!face)throw Error('No live canvas context available');
 let back=null,front=null;
 if(canvas.parentElement&&typeof document.createElement==='function'){
  back=document.createElement('canvas');front=document.createElement('canvas');
  back.id='jarvisOrbBack';front.id='jarvisOrbFront';back.className='jarvis-orb-back';front.className='jarvis-orb-front';
  for(const c of [back,front]){c.setAttribute('aria-hidden','true');canvas.parentElement.insertBefore(c,canvas.nextSibling);}
  orbLayers.push(back,front);
 }
 const orb=makeOrb(back,front,orbGeometry,data);
 canvas.dataset.bustActive='true';canvas.dataset.bustMode=face.kind;canvas.dataset.bustLocked='true';canvas.dataset.coreVersion=VERSION;
 const controller={kind:face.kind,render(t){
  if(disposed)return;
  const L=frameLayout(canvas);if(faceCanvas!==canvas){faceCanvas.width=L.w;faceCanvas.height=L.h;}
  const key=L.w+':'+L.h+':'+L.dpr;
  if(title&&key!==titleKey){
   titleKey=key;const T=titleLayout(L),d=L.dpr;
   // The title belongs to an inset HUD overlay, not directly to the canvas.
   const frame=canvas.getBoundingClientRect(),parent=title.offsetParent?.getBoundingClientRect?.()||frame;
   title.style.left=(T.x/d+frame.left-parent.left)+'px';
   title.style.top=(T.y/d+frame.top-parent.top)+'px';title.style.transform='translate(-50%,-50%)';title.style.padding='0';title.style.borderRadius='4px';title.style.background='none';
   const main=title.querySelector('b'),sub=title.querySelector('small');
   if(main){main.style.fontSize=(T.mainSize/d)+'px';main.style.lineHeight='1.05';main.style.letterSpacing=(T.tracking/d)+'px';main.style.fontWeight='700';}
   if(sub){sub.style.display='block';sub.style.fontSize=(T.subtitleSize/d)+'px';sub.style.lineHeight='1.05';sub.style.letterSpacing=(T.subtitleTracking/d)+'px';sub.style.marginTop=(T.gap/d)+'px';}
  }
  let s;try{s=values(getSignals?.());}catch{s=values(null);}
  face.render(t,0,0,s,L);orb.render(t,s,L);frame++;
  const p=data.p;last={version:VERSION,frame,time:t,profile:'face-only',faceRotation:[0,0],faceProbe:projectPrepared(p[0],p[1],p[2],t,s.wave,L),shimmerProbe:Math.sin(t*3+p[1]*9.8),energy:energy(s),source:orb.source,boundaryPointCount:orb.boundaryPointCount,microPointCount:orb.microPointCount,microFaceCount:orb.microFaceCount,microShellCount:orb.microShellCount,nodeCount:orb.nodeCount,lineCount:orb.lineCount,backend:face.kind,visibleFacePoints:data.visible.length,faceScale:FACE_SCALE,faceAspectWarp:1,fixedPitchDegrees:FACE_PITCH*180/Math.PI,crownReductionMax:.20,titleLayout:titleLayout(L),faceDiameterRatio:2*.335*FACE_SCALE*CAMERA/(CAMERA-PIVOT_Z)/2,materialProfile:'emerald-high-contrast',latticeVertexCount:orb.latticeVertexCount,latticeEdgeCount:orb.latticeEdgeCount,layout:L,...orb.probe(t,L)};
 },getDebugState(){return last?JSON.parse(JSON.stringify(last)):{version:VERSION,frame,profile:'face-only'};},dispose(){
  if(disposed)return;disposed=true;for(const orb of orbLayers)orb.remove();face.dispose();
  if(faceCanvas!==canvas){faceCanvas.remove();canvas.style.visibility='';}
  if(root.jarvisNeuralCore===controller)delete root.jarvisNeuralCore;
 }};
 root.jarvisNeuralCore=controller;return controller;
};
})(window);
