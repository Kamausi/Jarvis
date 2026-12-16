// The only Android destination is the JARVIS practice activity in the selected device.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {guiError} from './gui-model.mjs';

const execute=promisify(execFile);
const app='dev.jarvis.os';
async function adb(serial,args) {
  try {return (await execute('adb',['-s',serial,'shell','am',...args],{timeout:10000,maxBuffer:350000})).stdout;}
  catch {throw guiError(503,'The selected device or Android practice activity is unavailable.');}
}
export async function openPractice(serial) {
  const result=await adb(serial,['start','-W','-n',app+'/.JarvisGuiPracticeActivity']);
  if (/Error|Exception/i.test(result)) throw guiError(503,'Install the JARVIS Android build with its practice activity on the selected Android device.');
  // am start -W can return while the activity is still acquiring window focus.
  for (let attempt=0;attempt<5;attempt++){
    try {return await inspectPractice(serial);} catch(e){if(e.status!==409||attempt===4)throw e;}
    await new Promise(resolve=>setTimeout(resolve,120));
  }
}
export async function inspectPractice(serial, approval) {
  const args=['broadcast','-a',app+'.GUI_PRACTICE','-p',app,'--es','operation',approval?'click':'observe'];
  if(approval)args.push('--es','session',approval.session,'--ei','revision',String(approval.revision),
    '--ei','x',String(approval.x),'--ei','y',String(approval.y));
  const result=await adb(serial,args);
  const match=result.match(/Broadcast completed: result=([0-9]+), data="([A-Za-z0-9+/=]+)"/);
  if(!match || match[1]!=='1')throw guiError(409,'The practice screen is inactive, changed, or the point misses its enabled control. Inspect the current screen.');
  let record;
  try{record=JSON.parse(Buffer.from(match[2],'base64').toString());}catch{throw guiError(502,'Invalid practice observation.');}
  if (!/^[a-f0-9-]{36}$/.test(record.session)||!Number.isSafeInteger(record.revision)||record.revision<0||
      !['notes','opened','pinned'].includes(record.stage)||typeof record.png!=='string'||record.png.length>180000) throw guiError(502,'Invalid practice state.');
  const png=Buffer.from(record.png,'base64');
  if(png.length<33 || png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' || png.readUInt32BE(16)!==480 || png.readUInt32BE(20)!==600) throw guiError(502,'Invalid practice frame.');
  return {session:record.session,revision:record.revision,stage:record.stage,png};
}
