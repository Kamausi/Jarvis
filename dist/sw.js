// Only the public speech decoder is eligible. The authenticated app, account
// data, requests to the host, and user input never go into this cache.
const decoder=new URL('./speech/vosk-008.js',self.location.href).href;
const expected='dd1b8590e534f1f47fc504d45cdb6ad5e674de7db30c6ca6114f5906059e3039';
async function verified(response){
  if(!response?.ok||response.redirected)return false;
  const bytes=await response.clone().arrayBuffer();
  if(bytes.byteLength!==4313383)return false;
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')===expected;
}
async function load(request){
  let cache;
  try{
    cache=await caches.open('jarvis-en-worker-v1');
    const hit=await cache.match(decoder);
    if(await verified(hit))return hit;
  }catch{}
  const response=await fetch(request);
  if(cache){
    try{if(await verified(response))await cache.put(decoder,response.clone());}catch{}
  }
  return response;
}
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  if(event.request.method==='GET'&&event.request.url===decoder&&event.request.destination==='worker'){
    event.respondWith(load(event.request));
  }
});
