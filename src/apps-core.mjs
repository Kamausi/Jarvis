/** JARVIS Apps v1 — trusted manifests, locally owned SQLite records and auditable installation state. */
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const builtin=(id,name,description,kind,widgetId,capabilities=[],ready=true)=>Object.freeze({schema:'jarvis.app.v1',id,name,description,kind,version:1,author:'JARVIS OS',capabilities,ready,widgets:widgetId?[{id:widgetId,name:name+' widget',sizes:['compact'],slot:'dashboard'}]:[]});
export const builtinApps=Object.freeze([
 builtin('local-notes','Local Notes','Private, searchable notes stored on your own JARVIS host.','notes','recent-note'),
 builtin('project-checklist','Project Checklist','Tasks synchronized with the JARVIS workspace.','checklist','open-tasks',['workspace.tasks']),
 builtin('focus-timer','Focus Timer','Pause or resume a focus session and preserve its timer state.','timer','focus-session'),
 builtin('unit-converter','Unit Converter','Convert length, mass and temperature entirely offline.','converter','last-conversion'),
 builtin('file-reader','File Reader','Read an approved document from File Vault.','reader','recent-file',['vault.read'],true),
 builtin('ask-my-documents','Ask My Documents','Ask the configured model questions with approved document context.','ask-docs',null,['vault.read','model.inference'],false)
]);
// Curated integration leads, NOT installed or reviewed MCP executables.
const candidates=[
 ['filesystem','Local filesystem MCP','https://github.com/modelcontextprotocol/servers','free','Open-source self-hosted server; OS permission still required'],
 ['git','Local Git MCP','https://github.com/modelcontextprotocol/servers','free','Open-source local deployment'],
 ['sqlite','SQLite MCP','https://github.com/modelcontextprotocol/servers','free','Local server; database remains user controlled'],
 ['postgres','PostgreSQL MCP','https://github.com/modelcontextprotocol/servers','free','Self-hosted connector; hosted DB may cost money'],
 ['playwright','Playwright MCP','https://github.com/microsoft/playwright-mcp','free','Open-source local browser automation'],
 ['blender','Blender MCP','https://github.com/ahujasid/blender-mcp','free','Open-source local add-on; optional third-party assets may cost money'],
 ['github','GitHub MCP','https://github.com/github/github-mcp-server','free-tier','GitHub offers a free plan; paid features separate'],
 ['gitlab','GitLab MCP','https://gitlab.com','not-verified','Billing depends on GitLab service/plan'],
 ['slack','Slack MCP','https://slack.com/pricing','free-tier','Slack offers a limited free plan; feature-specific costs vary'],
 ['notion','Notion MCP','https://www.notion.com/pricing','free-tier','Notion Free plan exists; feature-specific limits apply'],
 ['google-drive','Google Drive MCP','https://workspace.google.com/pricing.html','not-verified','Varies by account and Google Workspace plan'],
 ['gmail','Gmail MCP','https://developers.google.com/workspace/gmail/api','not-verified','Connector and API quotas require provider-specific review'],
 ['google-calendar','Google Calendar MCP','https://developers.google.com/workspace/calendar/api','not-verified','OAuth/quotas and business plan requirements vary'],
 ['microsoft-365','Microsoft 365 MCP','https://www.microsoft.com/microsoft-365/business','subscription','Commercial Microsoft 365 workflow may need a license'],
 ['outlook','Outlook MCP','https://learn.microsoft.com/graph','not-verified','Microsoft Graph availability differs by account and operation'],
 ['onedrive','OneDrive MCP','https://www.microsoft.com/microsoft-365/onedrive/online-cloud-storage','not-verified','Free and paid storage tiers vary'],
 ['dropbox','Dropbox MCP','https://www.dropbox.com/plans','free-tier','Limited Basic tier; paid storage tiers exist'],
 ['box','Box MCP','https://www.box.com/pricing','not-verified','Service and API permissions depend on plan'],
 ['figma','Figma MCP','https://www.figma.com/pricing/','free-tier','Starter plan exists; MCP capability requirements vary'],
 ['canva','Canva MCP','https://www.canva.com/pricing/','free-tier','Canva free/paid tiers; advanced assets may cost money'],
 ['linear','Linear MCP','https://linear.app/pricing','free-tier','Linear free tier exists; paid team capabilities vary'],
 ['jira','Jira MCP','https://www.atlassian.com/software/jira/pricing','free-tier','Atlassian free tier exists; paid seats/features differ'],
 ['confluence','Confluence MCP','https://www.atlassian.com/software/confluence/pricing','free-tier','Atlassian free tier exists; restrictions apply'],
 ['sentry','Sentry MCP','https://sentry.io/pricing/','free-tier','Free tier subject to event limits'],
 ['posthog','PostHog MCP','https://posthog.com/pricing','usage-based','Usage beyond free thresholds is metered'],
 ['supabase','Supabase MCP','https://supabase.com/pricing','free-tier','Supabase Free tier with quotas'],
 ['neon','Neon MCP','https://neon.tech/pricing','free-tier','Neon Free plan with quotas'],
 ['mongodb','MongoDB MCP','https://www.mongodb.com/pricing','free-tier','Atlas free cluster tier subject to limits'],
 ['vercel','Vercel MCP','https://vercel.com/pricing','free-tier','Hobby tier with restrictions'],
 ['cloudflare','Cloudflare MCP','https://www.cloudflare.com/plans/','free-tier','Free tier; usage/enterprise options differ'],
 ['firecrawl','Firecrawl MCP','https://www.firecrawl.dev/pricing','usage-based','Hosted scraping credits / limits'],
 ['tavily','Tavily MCP','https://www.tavily.com/pricing','usage-based','Search credits or plans apply'],
 ['exa','Exa MCP','https://exa.ai/pricing','usage-based','Hosted search API request charges'],
 ['brave','Brave Search MCP','https://brave.com/search/api/','not-verified','API plan/pricing requires current verification'],
 ['huggingface','Hugging Face MCP','https://huggingface.co/pricing','not-verified','Hosted inference and endpoints have distinct charges'],
 ['ollama','Ollama MCP adapter','https://github.com/ollama/ollama','free','Self-hosted local inference; model and compute needs vary'],
 ['n8n','n8n MCP','https://n8n.io/pricing/','not-verified','Self-host and hosted licenses differ'],
 ['bitwarden','Bitwarden MCP','https://bitwarden.com/pricing/','not-verified','Personal and business plan costs vary'],
 ['open-browser-use','Open Browser Use','https://github.com/open-browser-use/open-browser-use','free','Local source; browser/session authorization necessary'],
 ['text-to-cad','Text to CAD MCP','https://github.com/earthtojake/text-to-cad','not-verified','Model/provider costs need verification']
];
export const pluginDirectory=Object.freeze(candidates.map(([id,name,url,cost,costBasis])=>Object.freeze({id,name,url,cost,costBasis,status:'catalogue-only',verifiedAdapter:false,connected:false,category:/Git|Playwright|browser|CAD|Blender|Figma|Canva/i.test(name)?'Creative & development':'Work & data'})));

const ID=/^[a-z][a-z0-9-]{2,63}$/;const RECORD_KEY=/^[a-zA-Z0-9_-]{1,100}$/;
export class AppsFault extends Error{constructor(message,status=400,code='invalid_request'){super(message);this.status=status;this.code=code}}
const fail=(message,status=400,code='invalid_request')=>{throw new AppsFault(message,status,code)};
function must(v,rx,label){if(typeof v!=='string'||!rx.test(v))fail('Invalid '+label);return v}
function stable(o){return JSON.stringify(o)}
export class AppsDatabase {
 constructor(root){fs.mkdirSync(path.join(root,'apps'),{recursive:true,mode:0o700});const filepath=path.join(root,'apps','apps-v1.sqlite');if(fs.existsSync(filepath)&&fs.lstatSync(filepath).isSymbolicLink())fail('Unsafe database link',500);this.db=new DatabaseSync(filepath);try{fs.chmodSync(filepath,0o600)}catch{}this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
 this.db.exec(`CREATE TABLE IF NOT EXISTS installs(owner TEXT NOT NULL,app_id TEXT NOT NULL,manifest TEXT NOT NULL,status TEXT NOT NULL,approved TEXT NOT NULL,installed_at TEXT NOT NULL,PRIMARY KEY(owner,app_id));
 CREATE TABLE IF NOT EXISTS requests(owner TEXT NOT NULL,request_key TEXT NOT NULL,fingerprint TEXT NOT NULL,app_id TEXT NOT NULL,PRIMARY KEY(owner,request_key));
 CREATE TABLE IF NOT EXISTS records(owner TEXT NOT NULL,app_id TEXT NOT NULL,key TEXT NOT NULL,data TEXT NOT NULL,revision INTEGER NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(owner,app_id,key));
 CREATE TABLE IF NOT EXISTS drafts(owner TEXT NOT NULL,app_id TEXT NOT NULL,manifest TEXT NOT NULL,PRIMARY KEY(owner,app_id));
 CREATE TABLE IF NOT EXISTS placements(owner TEXT NOT NULL,slot TEXT NOT NULL,app_id TEXT NOT NULL,widget_id TEXT NOT NULL,size TEXT NOT NULL,PRIMARY KEY(owner,slot));`);
 }
 close(){this.db.close()}
 manifest(owner,id){must(id,ID,'app ID');const b=builtinApps.find(x=>x.id===id);if(b)return b;const r=this.db.prepare('SELECT manifest FROM drafts WHERE owner=? AND app_id=?').get(owner,id);if(!r)fail('App not found',404,'app_not_found');return JSON.parse(r.manifest)}
 createDraft(owner,{name,template}){if(typeof name!=='string'||name.length<3||name.length>50||! /^[\p{L}\p{N}][\p{L}\p{N} ._-]+$/u.test(name))fail('Invalid app name');const original=builtinApps.find(a=>a.id===template&&a.ready);if(!original)fail('Unsupported template');const id='personal-'+crypto.randomUUID();const manifest={...original,id,name,author:'Created in JARVIS',templateOf:original.id};this.db.prepare('INSERT INTO drafts VALUES(?,?,?)').run(owner,id,stable(manifest));return manifest}
 drafts(owner){return this.db.prepare('SELECT manifest FROM drafts WHERE owner=?').all(owner).map(r=>JSON.parse(r.manifest))}
 installation(owner,appId){const x=this.db.prepare('SELECT * FROM installs WHERE owner=? AND app_id=?').get(owner,appId);return x?{installationId:`${owner}:${appId}`,appId,status:x.status,manifest:JSON.parse(x.manifest),approvedCapabilities:JSON.parse(x.approved),installedAt:x.installed_at}:null}
 list(owner){return this.db.prepare('SELECT app_id FROM installs WHERE owner=? ORDER BY installed_at DESC').all(owner).map(r=>this.installation(owner,r.app_id))}
 install(owner,appId,requestKey,approvedCapabilities=[]){must(appId,ID,'app ID');must(requestKey,/^[a-zA-Z0-9_-]{8,100}$/,'request key');if(!Array.isArray(approvedCapabilities)||approvedCapabilities.some(x=>typeof x!=='string'))fail('Invalid approval list');const fingerprint=crypto.createHash('sha256').update(stable({appId,approved:[...new Set(approvedCapabilities)].sort()})).digest('hex');const prior=this.db.prepare('SELECT * FROM requests WHERE owner=? AND request_key=?').get(owner,requestKey);if(prior){if(prior.fingerprint!==fingerprint)fail('Request key reused for a different installation',409,'idempotency_conflict');return this.installation(owner,prior.app_id)}
 const manifest=this.manifest(owner,appId);if(!manifest.ready)fail('Missing required service adapter; install cannot continue',409,'dependency_unavailable');const wanted=manifest.capabilities||[];if(wanted.some(x=>!approvedCapabilities.includes(x)))fail('Capability approval required: '+wanted.join(', '),403,'approval_required');if(approvedCapabilities.some(x=>!wanted.includes(x)))fail('Unexpected capability approval');
 this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT OR REPLACE INTO installs VALUES(?,?,?,?,?,?)').run(owner,appId,stable(manifest),'ready',stable(wanted),new Date().toISOString());this.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(owner,requestKey,fingerprint,appId);this.db.exec('COMMIT')}catch(e){this.db.exec('ROLLBACK');throw e}return this.installation(owner,appId)}
 requireInstalled(owner,id){const r=this.installation(owner,id);if(!r)fail('Install the app first',409,'not_installed');return r}
 readRecords(owner,appId){must(appId,ID,'app ID');return this.db.prepare('SELECT key,data,revision,updated_at FROM records WHERE owner=? AND app_id=? ORDER BY updated_at DESC LIMIT 250').all(owner,appId).map(r=>({...r,data:JSON.parse(r.data)}))}
 putRecord(owner,appId,key,data,expectedRevision){this.requireInstalled(owner,appId);must(key,RECORD_KEY,'record key');if(!Number.isInteger(expectedRevision)||expectedRevision<0)fail('Expected revision required');if(!data||typeof data!=='object'||Array.isArray(data)||Buffer.byteLength(stable(data))>65536)fail('Invalid record / record exceeds 64 KiB');const current=this.db.prepare('SELECT revision FROM records WHERE owner=? AND app_id=? AND key=?').get(owner,appId,key)?.revision||0;if(current!==expectedRevision)fail('Record revision conflict',409,'revision_conflict');const bytes=this.db.prepare('SELECT COALESCE(SUM(length(data)),0) AS size FROM records WHERE owner=? AND app_id=?').get(owner,appId).size;if(bytes+Buffer.byteLength(stable(data))>10*1024*1024)fail('App storage quota exceeded',413,'quota_exceeded');const revision=current+1,now=new Date().toISOString();this.db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?) ON CONFLICT(owner,app_id,key) DO UPDATE SET data=excluded.data,revision=excluded.revision,updated_at=excluded.updated_at').run(owner,appId,key,stable(data),revision,now);return{key,revision,updatedAt:now}}
 deleteRecord(owner,appId,key,expectedRevision){this.requireInstalled(owner,appId);must(key,RECORD_KEY,'record key');const current=this.db.prepare('SELECT revision FROM records WHERE owner=? AND app_id=? AND key=?').get(owner,appId,key);if(!current)fail('Record not found',404,'record_not_found');if(current.revision!==expectedRevision)fail('Record revision conflict',409,'revision_conflict');this.db.prepare('DELETE FROM records WHERE owner=? AND app_id=? AND key=?').run(owner,appId,key);return {deleted:true}}
 remove(owner,appId,keepData=true){this.requireInstalled(owner,appId);this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('DELETE FROM installs WHERE owner=? AND app_id=?').run(owner,appId);this.db.prepare('DELETE FROM placements WHERE owner=? AND app_id=?').run(owner,appId);if(!keepData)this.db.prepare('DELETE FROM records WHERE owner=? AND app_id=?').run(owner,appId);this.db.exec('COMMIT')}catch(e){this.db.exec('ROLLBACK');throw e}return{removed:true,keptData:!!keepData}}
 placeWidget(owner,appId,widgetId,slot,size='compact'){const installed=this.requireInstalled(owner,appId);if(slot!=='dashboard')fail('Unsupported widget slot');const widget=installed.manifest.widgets?.find(w=>w.id===widgetId);if(!widget||!widget.sizes.includes(size))fail('Unsupported widget');this.db.prepare('INSERT INTO placements VALUES(?,?,?,?,?) ON CONFLICT(owner,slot) DO UPDATE SET app_id=excluded.app_id,widget_id=excluded.widget_id,size=excluded.size').run(owner,slot,appId,widgetId,size);return{slot,appId,widgetId,size}}
 widgets(owner){return this.db.prepare('SELECT slot,app_id AS appId,widget_id AS widgetId,size FROM placements WHERE owner=?').all(owner)}
 clearWidget(owner,slot){if(slot!=='dashboard')fail('Unsupported widget slot');this.db.prepare('DELETE FROM placements WHERE owner=? AND slot=?').run(owner,slot);return{removed:true}}
}
