import {cp,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(import.meta.dirname,'..'),dist=path.resolve(root,'../../dist');
const csp=`default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'`;

// The served distribution is the sole source of UI assets, including the original dashboard and lab.
export async function compose(from,to,bootstrap) {
  await mkdir(to,{recursive:true});
  const files=[];
  async function copy(dir,relative='') {
    for(const item of await readdir(dir,{withFileTypes:true})) {
      const name=path.posix.join(relative,item.name),source=path.join(dir,item.name);
      if(item.isDirectory()) {await mkdir(path.join(to,name),{recursive:true});await copy(source,name);continue;}
      if(!item.isFile() || !/^[a-zA-Z0-9_./-]+$/.test(name) || item.name.startsWith('.')) throw Error('Unexpected distribution entry');
      files.push('/'+name);
      if(name.endsWith('.html')) {
        let html=await readFile(source,'utf8');
        if(!/<head(?:\s[^>]*)?>/i.test(html) || !/<\/head>/i.test(html)) throw Error('HTML document has no head');
        html=html.replace(/<head(?:\s[^>]*)?>/i,match=>match+'<meta http-equiv="Content-Security-Policy" content="'+csp+'">');
        if(name==='index.html') html=html.replace(/<\/head>/i,'<script defer src="./jarvis-native-entry.js"></script></head>');
        await writeFile(path.join(to,name),html);
      } else await cp(source,path.join(to,name));
    }
  }
  await copy(from);
  if(!files.includes('/index.html') || !files.includes('/browser-lab.html')) throw Error('Build the current JARVIS dashboard and Browser Lab first');
  await writeFile(path.join(to,'jarvis-native-entry.js'),bootstrap);
  await writeFile(path.join(to,'jarvis-paths.json'),JSON.stringify([...files,'/jarvis-native-entry.js'].sort()));
}

if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const bootstrap=await readFile(path.join(root,'web/native-entry.js'));
  const staging=await mkdtemp(path.join(root,'.www-build-'));
  try {
    await compose(dist,staging,bootstrap);
    await rm(path.join(root,'www'),{recursive:true,force:true});await rename(staging,path.join(root,'www'));
  } finally {await rm(staging,{recursive:true,force:true});}
}
