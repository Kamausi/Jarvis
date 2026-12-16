// Local utilities inherit only the process settings needed to find their binaries and language files.
export function workerEnvironment(additional={}) {
  const child={};
  for(const key of ['PATH','LANG','LC_ALL','TZ','TMPDIR','SystemRoot','WINDIR','PATHEXT']) {
    if(process.env[key])child[key]=process.env[key];
  }
  return {...child,...additional};
}
