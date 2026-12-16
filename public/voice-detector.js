// Short-time activity detection for a user-started conversation. Expects
// echo-cancelled mono samples. A playback envelope is only a secondary check:
// level alone cannot identify the speaker or remove all acoustic feedback.
(function(root){
  'use strict';

  root.createVoiceDetector=function({sampleRate}={}){
    if(!Number.isFinite(sampleRate)||sampleRate<8000||sampleRate>192000)
      throw RangeError('Expected a microphone sample rate between 8 and 192 kHz.');
    const size=Math.round(sampleRate*.02);
    const frame=new Float32Array(size);
    const history=[];
    let used,floor,active,rise,quiet,lastPlaying,echoGuard,shape,peak,low,
      blockEnergy,blockSamples,blockOutput;

    function clearOnset(){
      rise=shape=peak=0;
      low=Infinity;
    }
    function reset(){
      frame.fill(0);
      used=quiet=echoGuard=blockSamples=blockEnergy=blockOutput=0;
      lastPlaying=active=false;
      floor=.0025;
      history.length=0;
      clearOnset();
    }
    reset();

    // Compare changes in the two RMS envelopes over a short window. Fixed
    // delays cover the usual render-to-input gap. An unvarying output meter
    // (for instance a system voice with no samples) supplies no correlation.
    function resemblesPlayback(field){
      for(let lag=0;lag<=6;lag++){
        const count=history.length-lag;
        if(count<3)break;
        let x=0,y=0,xx=0,yy=0,xy=0;
        for(let i=lag;i<history.length;i++){
          const a=history[i][field],b=history[i-lag].output;
          x+=a;y+=b;xx+=a*a;yy+=b*b;xy+=a*b;
        }
        const vx=count*xx-x*x,vy=count*yy-y*y;
        if(vx<.001*x*x||vy<.001*y*y||y<count*.015)continue;
        // Small variations are only meaningful with nearly identical envelopes.
        const minCorrelation=(vx<.015*x*x||vy<.008*y*y) ? .98 :
          count<5 ? .965 : .84;
        if(xy<(count<5?.995:.978)*Math.sqrt(xx*yy))continue;
        if(count*xy-x*y>minCorrelation*Math.sqrt(vx*vy))return true;
      }
      return false;
    }
    function playbackBlock(data,level,output){
      blockSamples+=data.length;blockEnergy+=level*level*data.length;
      blockOutput+=output*data.length;
      if(blockSamples<size)return;
      const input=Math.sqrt(blockEnergy/blockSamples);
      // Also compare the smoothed meter used by the audio player.
      const prev=history.length?history[history.length-1].smooth:0;
      history.push({input,smooth:.48*prev+.52*input,output:blockOutput/blockSamples,
        length:blockSamples});
      blockEnergy=blockOutput=blockSamples=0;
      let duration=0;
      for(let i=history.length-1;i>=0;i--){
        duration+=history[i].length;
        if(duration>=.30*sampleRate){history.splice(0,i);break;}
      }
      if(resemblesPlayback('input')||resemblesPlayback('smooth'))echoGuard=7;
    }

    function analyse(playing,output,event){
      // Reject DC, brief transients, high-frequency noise and steady tones.
      let sum=0,power=0,max=-1,min=1,crossings=0;
      for(let i=0;i<size;i++){
        const v=frame[i];
        sum+=v;power+=v*v;
        if(v>max)max=v;
        if(v<min)min=v;
      }
      const mean=sum/size;
      for(let i=1;i<size;i++)if((frame[i-1]<mean)!==(frame[i]<mean))crossings++;
      const rms=Math.sqrt(Math.max(0,power/size-mean*mean));
      const crest=Math.max(max-mean,mean-min)/(rms||1);
      const hz=crossings*sampleRate/(2*size);
      const plausible=hz>=75&&hz<Math.min(2800,sampleRate*.19)&&crest<7;
      const threshold=active?Math.max(.006,1.85*floor):
        playing?Math.max(.017+output*.015,4*floor):Math.max(.010,3*floor);
      const voiced=rms>=threshold&&plausible;
      if(!playing&&!active&&!voiced){
        // Follow quieter rooms quickly. Never learn loud transients as the floor.
        floor+=(Math.min(.025,rms)-floor)*(rms<floor ? .18 : .035);
      }
      if(active){
        if(voiced&&crest>1.57)quiet=0;
        else if(++quiet>=48){
          active=false;quiet=0;clearOnset();event.ended=true;
        }
        return;
      }
      if(echoGuard){echoGuard--;clearOnset();return;}
      if(!voiced){
        rise=Math.max(0,rise-1);
        if(!rise)clearOnset();
        return;
      }
      rise++;
      if(crest>1.57)shape++;
      low=Math.min(low,rms);peak=Math.max(peak,rms);
      const required=playing?8:5;
      if(rise>=required&&shape>=3&&peak>low*1.12){
        active=event.started=true;
        event.interrupt=playing;
        clearOnset();
      }
      // A continuous unchanging signal must not bank onset evidence.
      if(rise>=required+2)clearOnset();
    }

    function feed(data,{playing=false,outputLevel=0}={}){
      const event={level:0,started:false,ended:false,interrupt:false};
      if(!data?.length)return event;
      const output=Number.isFinite(outputLevel)?Math.min(1,Math.max(0,outputLevel)):0;
      if(lastPlaying!==playing){
        if(!active)clearOnset();
        history.length=0;
        echoGuard=blockEnergy=blockOutput=blockSamples=0;
        lastPlaying=playing;
      }
      let power=0;
      for(let i=0;i<data.length;i++)power+=data[i]*data[i];
      if(!Number.isFinite(power))return event;
      event.level=Math.min(1,Math.sqrt(power/data.length));
      if(playing&&!active)playbackBlock(data,event.level,output);
      for(let i=0;i<data.length;i++){
        frame[used++]=Math.max(-1,Math.min(1,data[i]));
        if(used===size){used=0;analyse(playing,output,event);}
      }
      return event;
    }
    return {feed,reset};
  };
})(globalThis);
