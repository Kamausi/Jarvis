/*
 * Startup execution checks, not an iPhone/Safari emulator.
 * Runs the real inline app scripts in a bounded Node VM. Only the DOM, canvas,
 * network and scheduling boundaries are faked; no application functions are
 * replaced. Browser layout, shader execution and physical devices need their
 * own verification.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...source.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)];
const flush = () => new Promise(resolve => setImmediate(resolve));
const decode = s => String(s).replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, m => ({
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ',
}[m]));

function fixture({javascript = true, storageDenied = false, nativeTimeout = true, canvas = true, stalledHealth = false} = {}) {
  const ids = new Map(), timers = new Map(), frames = new Map(), events = [], requests = [];
  let nextId = 0, drawCalls = 0;
  const gradient = {addColorStop() {}};
  const context2D = () => new Proxy({
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
    measureText: () => ({width: 20}),
  }, {get: (target, key) => key in target ? target[key] : () => {drawCalls++;}});

  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase(); this.children = []; this.parentElement = null;
      this.attributes = {}; this.dataset = {}; this.hidden = false; this._html = '';
      this._text = ''; this.listeners = new Map(); this.width = 360; this.height = 430;
      this.scrollHeight = 430; this.scrollTop = 0; this._context = context2D();
      this.style = {setProperty(k, v) {this[k] = v;}, removeProperty(k) {delete this[k];}};
      this.classList = {
        contains: k => this.className.split(/\s+/).includes(k),
        add: k => {if(!this.classList.contains(k))this.className += ' ' + k;},
        remove: k => {this.className = this.className.split(/\s+/).filter(v => v !== k).join(' ');},
        toggle: (k, force) => {
          const add = force === undefined ? !this.classList.contains(k) : force;
          this.classList[add ? 'add' : 'remove'](k); return add;
        },
      };
    }
    get id() {return this.attributes.id || '';}
    set id(v) {this.setAttribute('id', v);}
    get className() {return this.attributes.class || '';}
    set className(v) {this.attributes.class = String(v);}
    get href() {return this.attributes.href || '';}
    get offsetParent() {return this.parentElement;}
    get innerHTML() {return this._html;}
    set innerHTML(v) {
      for(const child of [...this.children])child.remove();
      this._html = String(v); this._text = ''; parse(this._html, this);
    }
    get textContent() {return decode(this._text + this.children.map(c => c.textContent).join(' '));}
    set textContent(v) {
      for(const child of [...this.children])child.remove();
      this._text = String(v); this._html = String(v);
    }
    getAttribute(k) {return this.attributes[k] ?? null;}
    hasAttribute(k) {return k in this.attributes;}
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if(k === 'id')ids.set(String(v), this);
      if(k === 'hidden')this.hidden = true;
      if(k.startsWith('data-'))this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
    }
    removeAttribute(k) {delete this.attributes[k]; if(k === 'hidden')this.hidden = false;}
    appendChild(child) {child.parentElement = this; this.children.push(child); if(child.id)ids.set(child.id, child); return child;}
    insertBefore(child) {return this.appendChild(child);}
    remove() {
      for(const child of [...this.children])child.remove();
      if(ids.get(this.id) === this)ids.delete(this.id);
      if(this.parentElement)this.parentElement.children = this.parentElement.children.filter(c => c !== this);
      this.parentElement = null;
    }
    addEventListener(type, fn) {const list = this.listeners.get(type) || []; list.push(fn); this.listeners.set(type, list);}
    dispatchEvent(e) {for(const fn of this.listeners.get(e.type) || [])fn(e); return true;}
    querySelectorAll(selector) {
      const result = [], choices = selector.split(',').map(s => s.trim());
      const matches = el => choices.some(s => {
        if(/^#[\w-]+$/.test(s))return el.id === s.slice(1);
        if(/^\.[\w-]+$/.test(s))return el.classList.contains(s.slice(1));
        if(/^[\w-]+$/.test(s))return el.tagName.toLowerCase() === s.toLowerCase();
        const attr = s.match(/^\[([\w-]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
        return attr ? el.hasAttribute(attr[1]) && (attr[2] === undefined || el.getAttribute(attr[1]) === attr[2]) : false;
      });
      const visit = parent => {for(const child of parent.children){if(matches(child))result.push(child);visit(child);}};
      visit(this); return result;
    }
    querySelector(selector) {return this.querySelectorAll(selector)[0] || null;}
    closest() {return null;}
    focus() {}
    getBoundingClientRect() {return {width: 360, height: 430, left: 0, top: 0, right: 360, bottom: 430};}
    getContext(kind) {return canvas && kind === '2d' ? this._context : null;}
  }

  function parse(markup, root) {
    const stack = [root], voids = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
    const token = /<!--[\s\S]*?-->|<\/?([a-z][\w-]*)(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*\/?>/gi;
    let last = 0, m;
    while((m = token.exec(markup))) {
      stack[stack.length - 1]._text += markup.slice(last, m.index); last = token.lastIndex;
      if(m[0].startsWith('<!--'))continue;
      const tag = m[1].toLowerCase();
      if(m[0].startsWith('</')) {
        for(let i=stack.length-1;i>0;i--)if(stack[i].tagName.toLowerCase() === tag){stack.length=i;break;}
        continue;
      }
      const el = new Element(tag);
      const attrs = m[0].slice(m[0].indexOf(tag) + tag.length).replace(/\/?>$/, '');
      for(const a of attrs.matchAll(/([^\s=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g))el.setAttribute(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ''));
      stack[stack.length - 1].appendChild(el);
      if(!voids.has(tag) && !m[0].endsWith('/>'))stack.push(el);
    }
    stack[stack.length - 1]._text += markup.slice(last);
  }

  const body = new Element('body');
  const shell = source.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
  parse(shell.slice(shell.indexOf('<body>') + 6, shell.lastIndexOf('</body>')), body);
  for(const script of scripts)if(/\btype=["']application\/json["']/.test(script[1])) {
    const id = script[1].match(/\bid=["']([^"']+)["']/)?.[1];
    if(id){const el = new Element('script');el.id=id;el.textContent=script[2];body.appendChild(el);}
  }
  const windowEvents = new Map();
  const document = {
    body, hidden: false, readyState: 'complete', documentElement: new Element('html'),
    getElementById: id => ids.get(id) || null,
    querySelector: selector => body.querySelector(selector),
    querySelectorAll: selector => body.querySelectorAll(selector),
    createElement: tag => new Element(tag),
    addEventListener() {},
  };
  const scope = {
    document, navigator: {userAgent: 'Node startup boundary fixture', language: 'en-US'},
    location: {protocol: 'https:', hostname: 'jarvis.test', href: 'https://jarvis.test/', reload() {}},
    performance: {now: () => 100}, devicePixelRatio: 3,
    console: {log() {}, warn(...v) {events.push({kind: 'warn', message: v.join(' ')});}, error(...v) {events.push({kind: 'console-error', message: v.join(' ')});}},
    URL, Blob, TextEncoder, TextDecoder, AbortController,
    AbortSignal: nativeTimeout ? AbortSignal : {},
    fetch: async(url, options = {}) => {
      requests.push({url, options});
      if(stalledHealth && url === '/api/health')return new Promise(() => {});
      throw new Error('Offline fixture');
    },
    matchMedia: () => ({matches: false, addEventListener() {}}),
    requestAnimationFrame(fn) {const id=++nextId;frames.set(id,fn);return id;},
    cancelAnimationFrame(id) {frames.delete(id);},
    setTimeout(fn, delay) {const id=++nextId;timers.set(id,{fn,delay,interval:false});return id;},
    clearTimeout(id) {timers.delete(id);},
    setInterval(fn, delay) {const id=++nextId;timers.set(id,{fn,delay,interval:true});return id;},
    clearInterval(id) {timers.delete(id);},
    addEventListener(type, fn) {const list=windowEvents.get(type)||[];list.push(fn);windowEvents.set(type,list);},
    removeEventListener() {},
    crypto: require('node:crypto').webcrypto,
    localStorage: {getItem() {if(storageDenied)throw new Error('Storage denied');return null;}, setItem() {if(storageDenied)throw new Error('Storage denied');}},
    atob: s => Buffer.from(s, 'base64').toString('binary'),
  };
  scope.window = scope; scope.self = scope;
  const sandbox = vm.createContext(scope);
  function failure(error, kind) {
    events.push({kind, message: error.message});
    for(const fn of windowEvents.get('error') || [])fn({type:'error',error,message:error.message,preventDefault(){}});
  }
  if(javascript)for(const script of scripts) {
    if(/\btype=["']application\/json["']/.test(script[1]))continue;
    try{vm.runInContext(script[2],sandbox,{timeout:10000,filename:script[1].match(/\bid=["']([^"']+)["']/)?.[1] || 'jarvis-main.js'});}
    catch(e){failure(e,'script-error');}
  }
  return {
    scope, document, requests, events, timers,
    get drawCalls() {return drawCalls;},
    frame(time=1200) {
      const entry=frames.entries().next().value;assert.ok(entry,'App must schedule an animation frame');
      frames.delete(entry[0]);try{entry[1](time);}catch(e){failure(e,'frame-error');}
    },
    poll() {
      const timer=[...timers.values()].find(t=>t.interval&&t.delay===5000);
      assert.ok(timer,'Dashboard must schedule its telemetry poll');timer.fn();
    },
    timeout(delay) {
      const entry=[...timers.entries()].find(([,t])=>!t.interval&&t.delay===delay);
      assert.ok(entry,'Expected a bounded deadline timer');timers.delete(entry[0]);entry[1].fn();
    },
  };
}

function checkReady(f) {
  assert.ok(f.document.getElementById('header').innerHTML.includes('Command Center'));
  assert.ok(f.document.getElementById('screen').innerHTML.includes('hudCore'));
  assert.equal(f.document.getElementById('jarvisStartup').hidden,true,'Successful startup must dismiss its status overlay');
  f.frame();
  assert.equal(f.scope.jarvisNeuralCore.getDebugState().frame,1);
  assert.equal(f.scope.jarvisNeuralCore.getDebugState().backend,'bust-canvas2d');
  assert.deepEqual(Array.from(f.scope.jarvisNeuralCore.getDebugState().faceRotation),[0,0]);
  assert.ok(f.drawCalls>0);
  assert.deepEqual(f.events.filter(e=>e.kind!=='warn'),[]);
}

test('without JavaScript, the document retains a readable launch message and HTTPS app link',()=>{
  const f=fixture({javascript:false}),fallback=f.document.getElementById('jarvisStartup');
  assert.ok(fallback,'A script-free opening must not be an empty black document');
  assert.equal(fallback.hidden,false);
  assert.ok(fallback.textContent.trim().length>50);
  assert.match(fallback.textContent,/Safari|browser|preview/i);
  const link=fallback.querySelectorAll('a').find(a=>a.href.startsWith('https://'));
  assert.ok(link,'Launch message must include the real hosted HTTPS app link');
  const url=new URL(link.href);
  assert.equal(url.protocol,'https:');
  assert.ok(!/example\.|localhost|\.invalid$|\.test$/.test(url.hostname),'No placeholder launch address');
  assert.ok(link.textContent.trim());
  assert.equal(f.document.getElementById('screen').innerHTML,'');
});

test('offline startup boots the original dashboard and live Canvas2D fallback',async()=>{
  const f=fixture();await flush();checkReady(f);
});

test('denied persistent storage does not block dashboard startup',async()=>{
  const f=fixture({storageDenied:true});await flush();checkReady(f);
});

test('legacy AbortSignal without timeout still boots and retries failed telemetry',async()=>{
  const f=fixture({nativeTimeout:false});await flush();checkReady(f);
  const first=f.requests.filter(r=>r.url==='/api/health');
  assert.equal(first.length,1);
  assert.ok(first[0].options.signal,'Fallback timeout must retain cancellation');
  f.poll();await flush();
  assert.equal(f.requests.filter(r=>r.url==='/api/health').length,2,'Failed telemetry must release its busy flag so polling can retry');
  assert.deepEqual(f.events.filter(e=>e.kind!=='warn'),[]);
});

test('a stalled health request times out, aborts, and releases telemetry for the next poll',async()=>{
  const f=fixture({nativeTimeout:false,stalledHealth:true});await flush();checkReady(f);
  const first=f.requests.find(r=>r.url==='/api/health');
  assert.ok(first);assert.equal(first.options.signal.aborted,false);
  f.timeout(3000);await flush();
  assert.equal(first.options.signal.aborted,true);
  f.poll();await flush();
  assert.equal(f.requests.filter(r=>r.url==='/api/health').length,2,'Timeout must release the busy flag even when the network promise never settles');
  assert.deepEqual(f.events.filter(e=>e.kind!=='warn'),[]);
});

test('unavailable graphics leaves the dashboard visible with a core recovery control',async()=>{
  const f=fixture({canvas:false});await flush();
  assert.equal(f.document.getElementById('jarvisStartup').hidden,true);
  assert.ok(f.document.getElementById('header').innerHTML.includes('Command Center'));
  assert.ok(f.document.getElementById('screen').innerHTML.includes('hudCore'));
  const status=f.document.getElementById('hudCore').querySelector('.jarvis-core-status');
  assert.ok(status,'Missing graphics must produce an explicit message inside the existing core');
  assert.equal(status.hidden,false);assert.match(status.textContent,/could not start/i);
  const retry=status.querySelector('button');assert.ok(retry);assert.match(retry.textContent,/reload/i);
  assert.deepEqual(f.events.filter(e=>e.kind!=='warn'),[]);
});
