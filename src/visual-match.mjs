// Compare coarse colour and horizontal gradients. Local similarity is not identity.
export function visualMatch(pixels,reference){
  if(reference===undefined){
    if(!(Array.isArray(pixels)||ArrayBuffer.isView(pixels))||pixels?.length!==9*8*4||Array.from(pixels).some(n=>!Number.isInteger(n)||n<0||n>255))throw Error('Expected a 9 by 8 raster.');
    const color=[],edges=[];
    const luma=i=>pixels[i]*.21+pixels[i+1]*.72+pixels[i+2]*.07;
    for(let i=0;i<pixels.length;i+=4){
      if(i%36===32)continue;
      const d=luma(i)-luma(i+4);
      edges.push(Math.abs(d)<6?0:Math.sign(d));
      for(let j=0;j<3;j++)color.push(Math.round(pixels[i+j]/17));
    }
    return {color,edges};
  }
  const vector=(a,n,lo,hi)=>Array.isArray(a)&&a.length===n&&Array.from(a).every(k=>Number.isInteger(k)&&k>=lo&&k<=hi);
  if(![pixels,reference].every(x=>vector(x?.color,192,0,15)&&vector(x?.edges,64,-1,1)))return 0;
  const hue=pixels.color.reduce((n,v,i)=>n+Math.abs(v-reference.color[i]),0)/2880;
  const edge=pixels.edges.reduce((n,v,i)=>n+Number(v!==reference.edges[i]),0)/64;
  return Math.max(0,Math.round(100*(1-.64*hue-.36*edge)));
}
