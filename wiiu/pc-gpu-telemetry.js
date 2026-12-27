function pcGpuTelemetry(device){
 const counters={buffersCreated:0,bufferBytesCreated:0,texturesCreated:0,textureBytesEstimated:0,pipelinesCreated:0,buffersDestroyed:0,bufferBytesDestroyed:0,texturesDestroyed:0,textureBytesDestroyed:0,viewsCreated:0,largestBufferBytes:0,bufferCacheBytes:0,submits:0,lastFenceMs:null};
 let last=performance.now(), pending=false, stopped=false, lastSnapshot=null, fenceStart=0;
 const liveFormats=new Map(),liveShapes=new Map();
 const topLive=map=>Object.fromEntries([...map.entries()].filter(([,v])=>v[1]>0).sort((a,b)=>b[1][1]-a[1][1]).slice(0,8));
 const memStats={pending:0,inFlight:0,peak:0,total:0,writes:0};
 let uploadFencePending=false;
 function retireUploads(){
  if(stopped||uploadFencePending||!memStats.inFlight)return;
  uploadFencePending=true;
  const bytesCovered=memStats.inFlight;
  const settled=()=>{
   memStats.inFlight-=bytesCovered;
   uploadFencePending=false;
   retireUploads();
  };
  try{device.queue.onSubmittedWorkDone().then(settled,settled);}
  catch{uploadFencePending=false;}
 }
 const addUpload=n=>{if(!(n>0))return;memStats.pending+=n;memStats.total+=n;memStats.writes++;if(memStats.pending+memStats.inFlight>memStats.peak)memStats.peak=memStats.pending+memStats.inFlight;};
 {
  const qo=device.queue;
  if(typeof qo.writeTexture==="function"){const ow=qo.writeTexture.bind(qo);qo.writeTexture=function(dest,data,layout,size){addUpload(data?.byteLength||data?.length||0);return ow(dest,data,layout,size);};}
  if(typeof qo.writeBuffer==="function"){const ow=qo.writeBuffer.bind(qo);qo.writeBuffer=function(buf,off,data,doff,size){let n=0;if(data){const e=data.BYTES_PER_ELEMENT||1;n=size!==undefined?size*e:(data.byteLength||0);}addUpload(n);return ow(buf,off,data,doff,size);};}
 }
 const memory=()=>{const m={};try{for(const key of ["Transfer","Swizzle","MipDrop"]){const f=device["pc"+key+"Diag"];if(typeof f==="function")m[key[0].toLowerCase()+key.slice(1)]=f();}}catch{}m.uploads={...memStats};try{const n=globalThis.__pcNetStat;if(n){const top=Object.entries(n.urls||{}).sort((a,b)=>b[1]-a[1]).slice(0,6);m.net={xhr:n.xhr,xhrBytes:n.xhrBytes,fetch:n.fetch,fetchBytes:n.fetchBytes,top};}}catch{}return m;};
 const snapshot=()=>({...counters,liveFormats:topLive(liveFormats),liveShapes:topLive(liveShapes),memory:memory(),queueGuard:typeof pcQueueGuard!=="undefined"&&pcQueueGuard?pcQueueGuard.stats():null,fencePending:pending,fencePendingMs:pending?Math.round(performance.now()-fenceStart):0});
 const emit=(kind,profile)=>{try{Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind,profile}));}catch{}};
 const marker=Module.pcFrameProbe?new Int32Array(Module.pcFrameProbe):null;
 function gpuFault(kind,message){
  if(marker)Atomics.store(marker,11,Date.now()|0);
  emit("runtimeFault",{kind,message:String(message||"").slice(0,500)});
 }
 device.addEventListener?.("uncapturederror",e=>{
  gpuFault(e.error?.constructor?.name||"GPUUncapturedError",e.error?.message);
 });
 const wrap=(obj,name,after,before)=>{const orig=obj[name];if(typeof orig!=="function")return;try{Object.defineProperty(obj,name,{configurable:true,writable:true,value:function(...args){let ticket;try{ticket=before?.(args[0]);}catch{}const result=orig.apply(this,args);try{ticket?.();after(result,args[0]);}catch{}return result;}})}catch{}};
 const trace=!!Module["pcShaderTrace"];
 const formats=new Map(),shapes=new Map(),small=new WeakMap();
 const textureUse={created:0,destroyed:0,copySource:0,copyDest:0,uploads:0,viewCalls:0,destroyedNoUse:0,destroyedCopyOnly:0};
 let textureStack=null;const track=(t,k)=>{const v=small.get(t);if(v){textureUse[k]++;v[k]=true;}};
 if(trace){wrap(device,"createCommandEncoder",(enc)=>{const orig=enc.copyTextureToTexture;if(typeof orig==="function")enc.copyTextureToTexture=function(src,dst,size){const result=orig.call(this,src,dst,size);track(src.texture,"copySource");track(dst.texture,"copyDest");return result;};});const upload=device.queue.writeTexture;if(typeof upload==="function")device.queue.writeTexture=function(dst,...args){const result=upload.call(this,dst,...args);track(dst.texture,"uploads");return result;};}let burstStart=performance.now(),burstTextures=0,burstBytes=0;
 const snapshotFormats=()=>Object.fromEntries([...formats.entries()].sort((a,b)=>b[1][0]-a[1][0]).slice(0,12));
 if(Module.pcBurstGuard)device.pcGpuPressure=()=>({textures:counters.texturesCreated,bytes:counters.textureBytesEstimated,submits:counters.submits});
 const burst=()=>{if(trace){const now=performance.now(),dt=now-burstStart;const n=counters.texturesCreated-burstTextures,b=counters.textureBytesEstimated-burstBytes;emit("gpuBurst",{...snapshot(),windowMs:Math.round(dt),windowTextures:n,windowBytes:b,formats:snapshotFormats(),textureUse:{...textureUse},textureStack,shapes:Object.fromEntries([...shapes].sort((a,b)=>b[1]-a[1]).slice(0,8))});if(dt>=500){burstStart=now;burstTextures=counters.texturesCreated;burstBytes=counters.textureBytesEstimated;}}};
 const bytes=d=>{
  const s=d.size, w=Number(s.width??s[0]??1),h=Number(s.height??s[1]??1),z=Number(s.depthOrArrayLayers??s[2]??1);
  const format=String(d.format||"");let block=1,bpp=4;
  if(/^bc[14]/.test(format)){block=4;bpp=8;}else if(/^bc/.test(format)){block=4;bpp=16;}
  else if(/^r8/.test(format))bpp=1;else if(/^rg8|^r16|^depth16/.test(format))bpp=2;else if(/^rgba16|^rg32/.test(format))bpp=8;else if(/^rgba32/.test(format))bpp=16;
  let total=0;for(let i=0;i<(d.mipLevelCount||1);i++)total+=Math.ceil(Math.max(1,w>>i)/block)*Math.ceil(Math.max(1,h>>i)/block)*(d.dimension==="3d"?Math.max(1,z>>i):z)*bpp*(d.sampleCount||1);
  return total;
 };
 // Record metadata only. A returned object does not prove GPU completion.
 const large = kind => d => {
   if (!trace && !marker) return;
   if(kind==="texture"){
     const size=d.size;
     const texels=(size.width??size[0]??1)*(size.height??size[1]??1)*(size.depthOrArrayLayers??size[2]??1);
     // Conservative upper bound skips the byte walk for small textures.
     if(texels*32*(d.sampleCount||1)<4194304)return;
   }
   const n = kind === "buffer" ? Number(d.size) : bytes(d);
   if (n < 4194304) return;
   if(marker){
     Atomics.store(marker,8,n|0);
     Atomics.store(marker,6,Date.now()|0);
   }
   if(!trace)return ()=>{if(marker)Atomics.store(marker,7,Date.now()|0);};
   const size = d.size;
   const info = {kind, bytes:n, usage:d.usage, submit:counters.submits};
   if (kind === "texture") Object.assign(info, {format:d.format,
     extent:[size.width??size[0],size.height??size[1]??1,size.depthOrArrayLayers??size[2]??1],
     dimension:d.dimension||"2d", mips:d.mipLevelCount||1, samples:d.sampleCount||1});
   emit("largeResource",{...info,phase:"begin"});
   return () => {
     if(marker)Atomics.store(marker,7,Date.now()|0);
     emit("largeResource",{...info,phase:"returned"});
   };
 };
 wrap(device,"createBuffer",(resource,d)=>{counters.buffersCreated++;counters.bufferBytesCreated+=Number(d.size)||0;counters.largestBufferBytes=Math.max(counters.largestBufferBytes,Number(d.size)||0);if(d.label==="bufferCache")counters.bufferCacheBytes=Number(d.size)||0;let done=false;wrap(resource,"destroy",()=>{if(!done){done=true;counters.buffersDestroyed++;counters.bufferBytesDestroyed+=Number(d.size)||0;}});burst();},large("buffer"));
 wrap(device,"createTexture",(resource,d)=>{const n=bytes(d);const k=String(d.format||"unknown");const z=d.size;const shape=[k,d.dimension||"2d",z.width??z[0],z.height??z[1]??1,z.depthOrArrayLayers??z[2]??1,d.mipLevelCount||1,d.usage].join(":");
  if(trace&&k==="rg11b10ufloat"&&(z.width??z[0])<=32&&(z.height??z[1])<=32){small.set(resource,{});textureUse.created++;if(textureStack===null){textureStack=String(new Error().stack||"").split("\n").filter(x=>x.includes("wasm-function")).slice(0,8).map(x=>x.match(/wasm-function\[\d+\](?::0x[0-9a-f]+)?/i)?.[0]).filter(Boolean);}}if(trace){shapes.set(shape,(shapes.get(shape)||0)+1);}const v=formats.get(k)||[0,0];v[0]++;v[1]+=n;formats.set(k,v);const lf=liveFormats.get(k)||[0,0];lf[0]++;lf[1]+=n;liveFormats.set(k,lf);const ls=liveShapes.get(shape)||[0,0];ls[0]++;ls[1]+=n;liveShapes.set(shape,ls);counters.texturesCreated++;counters.textureBytesEstimated+=n;let done=false;wrap(resource,"destroy",()=>{if(!done){done=true;counters.texturesDestroyed++;counters.textureBytesDestroyed+=n;lf[0]=Math.max(0,lf[0]-1);lf[1]=Math.max(0,lf[1]-n);ls[0]=Math.max(0,ls[0]-1);ls[1]=Math.max(0,ls[1]-n);const v=small.get(resource);if(v){textureUse.destroyed++;if(!v.copySource&&!v.copyDest&&!v.uploads&&!v.viewCalls)textureUse.destroyedNoUse++;if((v.copySource||v.copyDest)&&!v.uploads&&!v.viewCalls)textureUse.destroyedCopyOnly++;}}});wrap(resource,"createView",()=>{counters.viewsCreated++;track(resource,"viewCalls");});if(counters.texturesCreated%32===0)burst();},large("texture"));
 for(const name of ["createRenderPipeline","createRenderPipelineAsync","createComputePipeline","createComputePipelineAsync"])wrap(device,name,()=>{counters.pipelinesCreated++});
 wrap(device.queue,"submit",()=>{counters.submits++;if(marker)Atomics.store(marker,10,counters.submits);memStats.inFlight+=memStats.pending;memStats.pending=0;retireUploads();const now=performance.now();if(stopped||now-last<1000)return;last=now;
  device.pcCheckSmooth?.();
  lastSnapshot=snapshot();
  if(device.pcPipelineCost)lastSnapshot.lazy=device.pcPipelineCost();
  if(device.pcShaderStats)lastSnapshot.shaderCache=device.pcShaderStats();
  if(typeof pcPresenter!=="undefined")lastSnapshot.intervals=pcPresenter?.intervals?.();
  emit("gpuActivity",lastSnapshot);
  if(!pending){pending=true;const start=fenceStart=performance.now();const ft=typeof pcFreezeTrack!=="undefined"?pcFreezeTrack:null,fp=ft?.fenceBegin();device.queue.onSubmittedWorkDone().then(()=>{counters.lastFenceMs=Math.round(performance.now()-start);if(fp)ft.fenceEnd(fp,true);},()=>{if(fp)ft.fenceEnd(fp,false);}).finally(()=>{pending=false});}
 });
 device.lost.then(info=>{stopped=true;if(info.reason!=="destroyed")gpuFault("GPUDeviceLost",info.reason+" "+String(info.message||""));emit("gpuActivity",snapshot());Module["printErr"]?.("[WebGPU] device lost: "+info.reason+" "+String(info.message||"").slice(0,200));}).catch(()=>{});
}
