// PocketConsole: cross-origin isolation for static hosting.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
 const req=e.request;
 if(req.cache==='only-if-cached'&&req.mode!=='same-origin')return;
 if(new URL(req.url).origin!==self.location.origin)return;
 e.respondWith((async()=>{
  const r=await fetch(req);
  if(r.type==='opaque'||r.type==='opaqueredirect'||r.status===0)return r;
  const h=new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy','same-origin');
  h.set('Cross-Origin-Embedder-Policy','require-corp');
  h.set('Cross-Origin-Resource-Policy','same-origin');
  return new Response(r.body,{status:r.status,statusText:r.statusText,headers:h});
 })());
});
