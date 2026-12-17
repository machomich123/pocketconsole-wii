// PocketConsole: cross-origin isolation for static hosting.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
const pcFiles=new Map();
self.addEventListener('message',e=>{
 const d=e.data;
 if(d?.type!=='pc-local-v1'||!e.ports[0])return;
 const token=String(d.token||'');
 if(!/^[a-f0-9]{32}$/.test(token)||!(d.file instanceof Blob)||!d.file.size){
  e.ports[0].postMessage({ok:false});return;
 }
 pcFiles.set(token,d.file);
 e.ports[0].postMessage({ok:true});
});
function pcLocalResponse(req,url){
 const m=url.pathname.match(/\/wiiu\/pc-local\/([a-f0-9]{32})\/(game\.wua)?$/);
 if(!m||url.origin!==self.location.origin)return null;
 const file=pcFiles.get(m[1]);
 const headers=new Headers({'Cache-Control':'no-store','Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'});
 if(!file)return new Response('Local file unavailable; select it again',{status:410,headers});
 if(!m[2]&&url.searchParams.has('list')){
  headers.set('Content-Type','application/json');return new Response(JSON.stringify({files:[{path:'game.wua',size:file.size}]}),{headers});
 }
 const bounds=req.headers.get('Range')?.match(/^bytes=(\d+)-(\d+)$/);
 if(!bounds)return new Response('Range required',{status:416,headers});
 const start=Number(bounds[1]),end=Math.min(Number(bounds[2]),file.size-1);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>end||end-start+1>64*1024*1024)return new Response('Invalid range',{status:416,headers});
 headers.set('Content-Type','application/octet-stream');headers.set('Accept-Ranges','bytes');
 headers.set('Content-Range','bytes '+start+'-'+end+'/'+file.size);
 headers.set('Content-Length',String(end-start+1));
 return new Response(file.slice(start,end+1),{status:206,headers});
}
self.addEventListener('fetch',e=>{
 const local=pcLocalResponse(e.request,new URL(e.request.url));
 if(local){e.respondWith(local);return;}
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
