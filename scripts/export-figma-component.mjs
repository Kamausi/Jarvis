// Build one standalone design sample. No service connection or app storage is attached.
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const root=process.argv[2];
if(!root)throw Error('Choose a new folder for the isolated Figma sample.');
const source=await readFile(new URL('../index.html',import.meta.url),'utf8');
const block=source.split('\n').find(line=>line.startsWith('<div class="hud-stats">'));
const labels=[...block.matchAll(/<small>([A-Z ]+)<\/small>/g)].map(match=>match[1]);
if(labels.length!==3)throw Error('Review the dashboard labels before export.');
const rules=source.split('\n').filter(line=>/^(?:\.dashboard-screen )?\.hud-stats?(?: |\{)/.test(line)&&line.endsWith('}')).join('\n');
if(!rules||/url\(|@import|<|>/i.test(rules))throw Error('Review the component styles before export.');
const fields=labels.map(label=>'<div class="hud-stat"><small>'+label+'</small><strong>—</strong></div>').join('');
const sample=`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>JARVIS · Telemetry sample</title><style>
body{background:#050904;color:white;font:16px system-ui;margin:24px auto;max-width:560px;padding:12px;--hud-line:#40513a;--hud-bright:#b7fff0}
${rules}
</style><main class="dashboard-screen"><div class="hud-stats">${fields}</div></main></html>`;
await mkdir(root);
await writeFile(join(root,'index.html'),sample,{flag:'wx'});
