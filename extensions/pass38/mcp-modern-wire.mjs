import http from 'node:http';
import https from 'node:https';
import {lookup} from 'node:dns/promises';
import {isIP} from 'node:net';
import {randomUUID} from 'node:crypto';
import {isPublicIPv4} from '../../src/download-security.mjs';

export const revision = '2026-07-28';
export const skillsId = 'io.modelcontextprotocol/skills';
export const tasksId = 'io.modelcontextprotocol/tasks';
const maxResponse = 768 * 1024;

function headerValue(value) {
  const s = String(value);
  return /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(s) && !/^=\?base64\?.*\?=$/.test(s)
    ? s : '=?base64?' + Buffer.from(s).toString('base64') + '?=';
}

async function pinnedAddress(url) {
  const host = url.hostname.replace(/^\[|\]$/g,'');
  if (host === 'localhost' || host === '127.0.0.1') return {address:'127.0.0.1',family:4};
  if (host === '::1') return {address:'::1',family:6};
  const records = isIP(host) ? [{address:host,family:isIP(host)}] : await lookup(host,{all:true});
  const publicAddress = r => r.family === 4 ? isPublicIPv4(r.address) :
    /^[23][\da-f]{3}:/i.test(r.address) && !/^(2001:(0:|db8:|2:)|2002:)/i.test(r.address);
  if (!records.length || records.some(r=>!publicAddress(r))) throw Error('Unsupported MCP endpoint address.');
  return records[0];
}

function envelope(message,id) {
  if (message?.jsonrpc !== '2.0' || message.id !== id) throw Error('MCP response identifier mismatch.');
  if (message.error) throw Error('MCP returned error ' + (Number.isInteger(message.error.code)?message.error.code:'from server') + '.');
  if (!message.result || typeof message.result!=='object' || Array.isArray(message.result)) throw Error('Invalid MCP result.');
  return message.result;
}

async function readResponse(res,id) {
  if (res.statusCode !== 200) throw Error('MCP returned HTTP ' + res.statusCode + '.');
  const type=String(res.headers['content-type']||'').split(';')[0].toLowerCase();
  if (!['application/json','text/event-stream'].includes(type)) throw Error('Unsupported MCP response media type.');
  let size=0, text='';
  const decoder=new TextDecoder('utf-8',{fatal:true});
  for await (const chunk of res) {
    size+=chunk.length;
    if (size>maxResponse) throw Error('MCP response exceeds the workbench limit.');
    text+=decoder.decode(chunk,{stream:true});
    if (type==='text/event-stream') {
      let boundary;
      while ((boundary=/\r?\n\r?\n/.exec(text))) {
        const block=text.slice(0,boundary.index);
        text=text.slice(boundary.index+boundary[0].length);
        const payload=block.split(/\r?\n/).filter(x=>x.startsWith('data:')).map(x=>x.slice(5).replace(/^ /,'')).join('\n');
        if (!payload) continue;
        const msg=JSON.parse(payload);
        if (msg.method && msg.id===undefined) continue;
        return envelope(msg,id);
      }
    }
  }
  text+=decoder.decode();
  if (type==='text/event-stream') throw Error('MCP stream ended without a response.');
  return envelope(JSON.parse(text),id);
}

export async function callMcp(connection,method,params={},caps={}) {
  const endpoint=new URL(connection.url), id=randomUUID();
  const address=await pinnedAddress(endpoint);
  const headers={'content-type':'application/json','accept':'application/json, text/event-stream','mcp-protocol-version':revision,'mcp-method':method};
  const name=method.startsWith('tasks/')?params.taskId:method==='tools/call'?params.name:method==='resources/read'?params.uri:undefined;
  if(name!==undefined)headers['mcp-name']=headerValue(name);
  if(connection.tokenEnv) {
    const secret=process.env[connection.tokenEnv];
    if(!secret)throw Error('Configured MCP service credential is unavailable.');
    headers.authorization='Bearer '+secret;
  }
  const meta={'io.modelcontextprotocol/protocolVersion':revision,'io.modelcontextprotocol/clientInfo':{name:'jarvis-os-workbench',version:'1.0'},'io.modelcontextprotocol/clientCapabilities':caps};
  const json=JSON.stringify({jsonrpc:'2.0',id,method,params:{...params,_meta:meta}});
  headers['content-length']=Buffer.byteLength(json);
  const transport=endpoint.protocol==='https:'?https:http;
  const pin=(host,options,cb)=>options?.all?cb(null,[address]):cb(null,address.address,address.family);
  return new Promise((resolve,reject)=>{
    const req=transport.request(endpoint,{method:'POST',headers,lookup:pin,agent:false,signal:AbortSignal.timeout(8500)},res=>{
      readResponse(res,id).then(resolve,reject).finally(()=>res.destroy());
    });
    req.on('error',()=>reject(Error('MCP connection failed or timed out.')));
    req.end(json);
  });
}
