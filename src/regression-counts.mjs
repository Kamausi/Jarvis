// Compare corresponding cases only. Callers must first check the frozen suite identity.
export function countImprovements(oldBits,newBits) {
  if(typeof oldBits!=='string'||typeof newBits!=='string'||!oldBits.length||
      oldBits.length!==newBits.length||/[^01]/.test(oldBits)||/[^01]/.test(newBits))
    throw Error('Two aligned pass/fail results are required.');
  let beforeCorrect=0,afterCorrect=0,regressions=0,gains=0;
  for(let i=0;i<oldBits.length;i++){
    const before=oldBits[i]==='1', after=newBits[i]==='1';
    beforeCorrect+=Number(before);afterCorrect+=Number(after);
    regressions+=Number(before&&!after);gains+=Number(after&&!before);
  }
  return {cases:oldBits.length,beforeCorrect,afterCorrect,regressions,gains};
}
