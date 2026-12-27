/* pc-net-tap.js */
// Lightweight network tap: counts XHR/fetch calls and byte volume by URL shape.
// Used only for diagnostics (see pc-gpu-telemetry memory().net).
(function(){
 if(globalThis.__pcNetTap)return;
 globalThis.__pcNetTap=true;
 const st=globalThis.__pcNetStat={xhr:0,xhrBytes:0,fetch:0,fetchBytes:0,urls:{}};
 const shape=u=>String(u||"").replace(/[a-f0-9]{12,}/gi,"#").replace(/\?.*$/,"?").slice(-80);
 try{
  const open=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(m,u){try{this.__pcU=u;}catch{}return open.apply(this,arguments);};
  const send=XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send=function(){
   st.xhr++;
   try{const k="X "+shape(this.__pcU);st.urls[k]=(st.urls[k]||0)+1;}catch{}
   try{this.addEventListener("loadend",()=>{try{const r=this.response;st.xhrBytes+=(r&&(r.byteLength||r.length))||0;}catch{}});}catch{}
   return send.apply(this,arguments);
  };
 }catch{}
 const f=globalThis.fetch;
 if(typeof f==="function"){
  globalThis.fetch=function(input,init){
   st.fetch++;
   try{const u=typeof input==="string"?input:(input&&input.url)||"";const k="F "+shape(u);st.urls[k]=(st.urls[k]||0)+1;}catch{}
   const p=f.apply(this,arguments);
   try{p&&p.then&&p.then(r=>{try{const c=r.headers&&r.headers.get("content-length");if(c)st.fetchBytes+=(+c||0);}catch{}},()=>{});}catch{}
   return p;
  };
 }
})();
/* end pc-net-tap */
var CemuModule=(()=>{var _scriptName=globalThis.document?.currentScript?.src;return async function(moduleArg={}){var Module=moduleArg;
var pcPresenter=null,pcRetire=null,pcQueueGuard=null,pcFreezeTrack=null;
function pcEffectiveLimit(key, val, replay, mobile) {
  let out = val;
  if (replay && replay.limits && typeof replay.limits[key] === "number") {
    out = /Alignment$/.test(key) ? Math.max(out, replay.limits[key]) : Math.min(out, replay.limits[key]);
  }
  if (mobile) {
    if (key === "maxDynamicUniformBuffersPerPipelineLayout") out = Math.min(out, 10);
    if (key === "maxDynamicStorageBuffersPerPipelineLayout") out = Math.min(out, 8);
  }
  if (key === "minUniformBufferOffsetAlignment" || key === "minStorageBufferOffsetAlignment") {
    out = Math.max(256, out || 256);
  }
  return out;
}

/* pc-shader-store.js */
// Per-title OPFS records: 5 little-endian u32 fields, exact GLSL bytes, WGSL.
// A warm start reads only headers. Source comparison protects against hash
// collisions; a checksum catches torn payloads. Never persist GPU objects.
let pcShaderStore=null;
async function pcOpenShaderStore(device,title){
 if(!/^[0-9a-f]{16}$/i.test(title||""))return;
 const stats={state:"opening",entries:0,hits:0,misses:0,writes:0,bytes:0,errors:0,ioMs:0,maxIoMs:0};
 device.pcShaderStats=()=>({...stats,ioMs:Math.round(stats.ioMs)});
 let file;
 function close(state){
  pcShaderStore=null;
  try{file?.close()}catch{}
  file=null;stats.state=state;
 }
 function fail(){stats.errors++;close("fallback");}
 try{
  let dir=await navigator.storage.getDirectory();
  for(const sub of ["cemu","cache"])dir=await dir.getDirectoryHandle(sub,{create:true});
  const name="pc-race1-e1d9e13433a73920-"+title.toLowerCase()+".bin";
  file=await (await dir.getFileHandle(name,{create:true})).createSyncAccessHandle();
  const limit=4*1024*1024,maxRecord=128*1024,index=new Map();
  const hash=(bytes,h)=>{for(let i=0;i<bytes.length;i++)h=Math.imul(h^bytes[i],16777619);return h>>>0};
  const header=new Uint32Array(5),head=new Uint8Array(header.buffer);
  let pos=0,size=file.getSize();
  while(pos+20<=size && pos<limit && index.size<512){
   if(file.read(head,{at:pos})!==20)break;
   const [id,stage,a,b,sum]=header;
   if(!a||!b||a+b>maxRecord||pos+20+a+b>Math.min(size,limit))break;
   index.set(id,{stage,a,b,sum,at:pos+20});pos+=20+a+b;
  }
  if(pos!==size)file.truncate(pos);
  stats.bytes=pos;stats.entries=index.size;stats.state="ready";
  function elapsed(t){
   const ms=performance.now()-t;
   stats.ioMs+=ms;stats.maxIoMs=Math.max(stats.maxIoMs,Math.ceil(ms));
  }
  pcShaderStore={
   find(src,stage){
    const t=performance.now();
    try{
     const id=hash(src,2166136261^stage),entry=index.get(id);
     if(entry && entry.stage===stage && entry.a===src.length){
      const data=new Uint8Array(entry.a+entry.b);
      if(file.read(data,{at:entry.at})!==data.length||hash(data,id)!==entry.sum){file.truncate(0);fail();return null;}
      for(let i=0;i<src.length;i++)if(data[i]!==src[i]){stats.misses++;return null;}
      stats.hits++;return data.subarray(src.length);
     }
     stats.misses++;return null;
    }catch{fail();return null;}finally{elapsed(t);}
   },
   save(src,stage,out){
    if(!src.length||!out.length||src.length+out.length>maxRecord||index.size>=512||pos+20+src.length+out.length>limit)return;
    const t=performance.now();
    try{
     const id=hash(src,2166136261^stage);
     if(index.has(id))return;
     const a=src.length,b=out.length,sum=hash(out,hash(src,id));
     const data=new Uint8Array(20+a+b);
     header.set([id,stage,a,b,sum]);data.set(head);data.set(src,20);data.set(out,20+a);
     if(file.write(data,{at:pos})!==data.length){fail();return;}
     index.set(id,{stage,a,b,sum,at:pos+20});
     pos+=data.length;stats.writes++;stats.bytes=pos;stats.entries=index.size;
    }catch{fail();}finally{elapsed(t);}
   }
  };
  device.lost?.then(()=>close("closed"),fail);
 }catch{fail();}
}

// Same ABI as the Emscripten import. Cache misses always use the upstream
// translator. Copy bytes before the next Naga call can reuse its result.
function pcTranslateShader(src,len,stage,isError){
 if(!pcShaderStore || len<=0 || len>131072)return pcTranslateUncached(src,len,stage,isError);
 const input=HEAPU8.subarray(src,src+len);
 const hit=pcShaderStore.find(input,stage);
 if(hit){
  const p=_malloc(hit.length+1);
  if(!p)return pcTranslateUncached(src,len,stage,isError);
  HEAPU8.set(hit,p);HEAPU8[p+hit.length]=0;HEAP32[isError>>2]=0;
  return p;
 }
 const result=pcTranslateUncached(src,len,stage,isError);
 if(result && !HEAP32[isError>>2] && pcShaderStore){
  const n=self.cemuNaga.shim_result_len();
  pcShaderStore.save(input,stage,HEAPU8.subarray(result,result+n));
 }
 return result;
}

/* pc-presenter.js */
// Keep the render target valid across JSPI suspension. Cemu releases the
// frame handle in SwapBuffers after submitting the final rendering commands.
function pcCreatePresenter(device, {maxFps=0,probe=null}={}) {
  const shared = probe ? new Int32Array(probe) : null;
  const contexts = new WeakMap(), frames = new Map();
  const stats = { acquired:0, presented:0, resized:0, stale:0, errors:0, displayed:0, displaySkipped:0 };
  // Fixed-size histogram of submission intervals. GPU completion is sampled separately.
  const bins=new Uint32Array(1101);
  let previous=0, count=0, stalls=0, worst=0;
  const canvasBins=new Uint32Array(bins.length);
  let canvasCount=0, canvasStalls=0, canvasWorst=0, coalesced=0;
  const recentSubmissions=new Uint32Array(512), recentCanvas=new Uint32Array(512);
  function recentSummary(history, total) {
    const length=Math.min(history.length,total);
    if(!length)return null;
    const samples=history.slice(0,length).sort();
    let elapsed=0,stalls100=0;
    for(const gap of samples){elapsed+=gap;if(gap>=100)stalls100++;}
    return {count:length,avgFps:elapsed?Math.round(length*10000/elapsed)/10:null,
      p95:samples[Math.ceil(length*.95)-1],p99:samples[Math.ceil(length*.99)-1],
      stalls100,maxGapMs:samples[length-1]};
  }
  function addGap(histogram, gap) {
    histogram[gap<=1000?gap:Math.min(1100,1000+Math.ceil((gap-1000)/100))]++;
  }
  function percentiles(histogram, samples) {
    let n=0,p95=null,p99=null;
    for(let i=0;samples && i<histogram.length;i++){
      n+=histogram[i];
      const ms=i<=1000?i:1000+(i-1000)*100;
      if(n>=samples*.95 && p95===null)p95=ms;
      if(n>=samples*.99){p99=ms;break;}
    }
    return {p95,p99};
  }
  const slow=[];
  const phaseCounts=new Uint32Array(64);
  let phaseSamples=0;
  let raceCheck=null;
  const raceTarget=512;
  function raceSummary(){
    if(!raceCheck)return null;
    const {id,firstFrame,frames,totalMs,maxMs,longGaps,phases,p95Ms,p99Ms}=raceCheck;
    return {id,firstFrame,frames,target:raceTarget,totalMs,maxMs,longGaps,p95Ms,p99Ms,
      done:frames>=raceTarget,phaseCounts:Array.from(phases)};
  }
  function phaseSummary(){
    let peakPhase=0;
    for(let i=1;i<phaseCounts.length;i++){
      if(phaseCounts[i]>phaseCounts[peakPhase])peakPhase=i;
    }
    return {minGapMs:100,maxGapMs:250,phaseSamples,
      peakPhase:phaseSamples?peakPhase:null,peakCount:phaseCounts[peakPhase],
      counts:Array.from(phaseCounts)};
  }
  const wait = {queueMs:0, browserMs:0};
  function addWait(queueMs, browserMs) {
    wait.queueMs += queueMs;
    wait.browserMs += browserMs;
  }
  let lastLazy=0,lastPace=0;
  function intervals(){
    return {count,...percentiles(bins,count),stalls,maxStallMs:worst,recent:recentSummary(recentSubmissions,count),
      canvas:{count:canvasCount,...percentiles(canvasBins,canvasCount),
        stalls100:canvasStalls,maxGapMs:canvasWorst,coalesced,recent:recentSummary(recentCanvas,canvasCount)},period64:phaseSummary(),raceCheck:raceSummary(),
      slowColumns:"presented gapMs lazyDelta paceMs queueMs browserMs canvasMs gpuCallsMs longestCallMs longestCall",slow:slow.slice()};
  }
  function configure(ctx, cfg) {
    ctx.configure({...cfg, usage:(cfg.usage || 16) | 2}); // COPY_DST
    const old = contexts.get(ctx);
    if (old) old.current = false;
    contexts.set(ctx, {cfg, current:true});
  }
  function acquire(ctx, ptr) {
    const state = contexts.get(ctx);
    if (!state) return ctx.getCurrentTexture();
    const {width, height} = ctx.canvas;
    const {cfg} = state;
    if (!state.tex || state.tex.width !== width || state.tex.height !== height) {
      if (state.tex) stats.resized++;
      state.tex = device.createTexture({label:'PC frame', size:{width,height},
        format:cfg.format, usage:(cfg.usage || 16) | 1, viewFormats:cfg.viewFormats || []});
    }
    frames.set(ptr, {ctx,state,tex:state.tex});
    stats.acquired++;
    return state.tex;
  }
  function release(ptr) {
    const frame = frames.get(ptr);
    if (!frame) return;
    frames.delete(ptr);
    const {ctx,state,tex} = frame;
    if (!state.current || state.tex !== tex || ctx.canvas.width !== tex.width ||
        ctx.canvas.height !== tex.height) { stats.stale++; return; }
    try {
      const now=globalThis.performance?.now()??0;
      // Keep all game rendering and guest timing. Only omit the final canvas copy.
      const display = !maxFps || state.nextDisplay === undefined || now >= state.nextDisplay;
      if (display) {
        const enc = device.createCommandEncoder();
        const target = ctx.getCurrentTexture();
        enc.copyTextureToTexture({texture:tex},{texture:target},
          {width:tex.width,height:tex.height,depthOrArrayLayers:1});
        device.queue.submit([enc.finish()]);
        if (maxFps) state.nextDisplay = now + 1000 / maxFps;
        stats.displayed++;
        // Repeated copies into the same swap texture can collapse into one update.
        // A new texture is a canvas update opportunity, not compositor feedback.
        if (state.lastTarget === target) {
          coalesced++;
        } else {
          if (state.lastCanvasAt !== undefined) {
            const gap = Math.round(now - state.lastCanvasAt);
            addGap(canvasBins, gap);
            recentCanvas[canvasCount++ % recentCanvas.length]=gap;
            canvasWorst = Math.max(canvasWorst, gap);
            if (gap >= 100) canvasStalls++;
          }
          state.lastCanvasAt = now;
          state.lastTarget = target;
        }
      } else {
        stats.displaySkipped++;
      }
      stats.presented++;
      if(shared){
        Atomics.store(shared,1,Date.now()|0);
        Atomics.store(shared,0,stats.presented);
      }
      const canvasMs=Math.round((globalThis.performance?.now()??now)-now);
      const gpuCalls=typeof pcFreezeTrack==="undefined"?null:pcFreezeTrack?.takeFrame();
      const raceId=shared?.length>=13?Atomics.load(shared,12):0;
      if(raceId>0&&raceId!==raceCheck?.id){
        raceCheck={id:raceId,firstFrame:stats.presented,frames:0,totalMs:0,maxMs:0,
          longGaps:0,phases:new Uint16Array(64),gaps:new Uint32Array(raceTarget)};
      }
      const measuring=raceCheck&&raceCheck.frames<raceTarget&&stats.presented>raceCheck.firstFrame;
      if(previous){
        const gap=Math.round(now-previous);
        if(measuring){
          raceCheck.gaps[raceCheck.frames++]=gap;
          raceCheck.totalMs+=gap;
          raceCheck.maxMs=Math.max(raceCheck.maxMs,gap);
          if(gap>=100)raceCheck.longGaps++;
          if(raceCheck.frames===raceTarget){
            raceCheck.gaps.sort();
            raceCheck.p95Ms=raceCheck.gaps[Math.ceil(raceTarget*.95)-1];
            raceCheck.p99Ms=raceCheck.gaps[Math.ceil(raceTarget*.99)-1];
          }
        }
        addGap(bins,gap);
        recentSubmissions[count++ % recentSubmissions.length]=gap;
        if(gap>=250){stalls++;worst=Math.max(worst,gap);}
        if(gap>=100){
          const cost=device.pcPipelineCost?.();
          const compiles=(cost?.count||0)-lastLazy;
          const pace=(cost?.paceMs||0)-lastPace;
          if(gap<=250 && compiles===0 && pace===0 && wait.queueMs+wait.browserMs+canvasMs<=10){
            phaseCounts[stats.presented%64]++;
            phaseSamples++;
            if(measuring)raceCheck.phases[stats.presented%64]++;
          }
          slow.push([stats.presented,gap,compiles,pace,Math.round(wait.queueMs),Math.round(wait.browserMs),canvasMs,...(gpuCalls||[null,null,null])]);
          if(slow.length>12)slow.shift();
        }
      }
      if(device.pcPipelineCounters){
        lastLazy=device.pcPipelineCounters.count;lastPace=Math.round(device.pcPipelineCounters.paceMs);
      }
      previous=now;
      wait.queueMs=wait.browserMs=0;
    } catch (error) { stats.errors++; throw error; }
  }
  function close(ctx) {
    const state = contexts.get(ctx);
    if (state) state.current = false;
    contexts.delete(ctx);
  }
  return {configure,acquire,release,close,stats,intervals,addWait,lastFrameAt:()=>previous};
}

/* pc-retirement-queue.js */
// Only retire textures already released by the renderer after submission.
// Bound queue retention and revert to standard WebGPU destroy on failure.
function pcCreateRetirementQueue(queue, {limit=128,maxBytes=8388608,timeoutMs=750}={}) {
  let pending=[], active=null, bytes=0, peak=0, retired=0, fallback=0;
  let failed=false, timeouts=0, errors=0;
  const seen=new WeakSet();
  function release(entry, immediate) {
    try { entry.destroy(); retired++; } catch { errors++; }
    if (immediate) fallback++;
  }
  function flush() {
    if (active || !pending.length) return active;
    const batch=pending;
    pending=[];
    let finish;
    active=new Promise(resolve=>{finish=resolve;});
    const result=active;
    let done=false;
    function settle(ok) {
      if (done) return;
      done=true;
      clearTimeout(timer);
      if (!ok) { failed=true; batch.push(...pending); pending=[]; }
      for (const entry of batch) { bytes-=entry.size; release(entry,!ok); }
      batch.length=0;
      active=null;
      finish();
      if (pending.length) flush();
    }
    const timer=setTimeout(()=>{timeouts++;settle(false);},timeoutMs);
    try { queue.onSubmittedWorkDone().then(()=>settle(true),()=>settle(false)); }
    catch { settle(false); }
    return result;
  }
  function retire(resource,size,destroy) {
    if (seen.has(resource)) return;
    seen.add(resource);
    const entry={size,destroy};
    if (failed || !(size>0) || bytes+size>maxBytes || pending.length>=limit) {
      release(entry,true);
      return;
    }
    bytes+=size;
    peak=Math.max(peak,bytes);
    pending.push(entry);
    flush();
  }
  return {retire,flush,stats:()=>({bytes,peak,retired,fallback,failed,timeouts,errors})};
}

/* pc-gpu-telemetry.js */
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

/* pc-3d-copy-fix.js */
// Universal workaround for iOS WebKit/Metal WebGPU bug (verified on iPhone OS 27_3_0):
// GPUCommandEncoder.copyTextureToTexture(2D -> 3D) silently drops writes when dst.origin.z > 0
// (corrupting 3D color-grading LUTs such as MK8's 8x8x8 rg11b10ufloat LUT -> yellow-green 3D
// world + black asphalt/blue/white speckles, while z=0 stays intact).
//
// Fix:
// - Path A (renderable float/unorm/snorm 3D dst + sampleable 2D src): bit-exact textureLoad
//   render-pass blit into dst with depthSlice = dstZ + k (zero staging buffers, verified PASS
//   on iPhone OS 27_3_0 in color-check v7 tests 21a/21b).
// - Path B (non-renderable 3D dst fallback): copyTextureToBuffer -> copyBufferToTexture per slice
//   (verified PASS on iPhone OS 27_3_0 in color-check v7 tests 18a/18b).
function pcInstall3DCopyFix(device, report = null) {
  const rawCreateMod = device.createShaderModule.bind(device);
  const rawCreatePipe = device.createRenderPipeline.bind(device);
  const rawCreateBg = device.createBindGroup.bind(device);
  const rawCreateBuf = device.createBuffer.bind(device);
  const rawCreateEnc = device.createCommandEncoder.bind(device);
  const rawCreateView = GPUTexture.prototype.createView;

  let vsMod = null;
  let fsZeroMod = null;
  let fsOffMod = null;
  const zeroPipes = new Map();
  const offPipes = new Map();
  const stats = { blits: 0, bufCopies: 0, c3d3d: 0, b2t3d: 0, wt3d: 0, raw3d: 0, slices: 0, recent: [] };
  function logOp(op) {
    stats.recent.push(op);
    if (stats.recent.length > 36) stats.recent.shift();
  }

  function ensureModules() {
    if (vsMod) return;
    vsMod = rawCreateMod({
      code: `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
        var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
        return vec4f(p[i], 0.0, 1.0);
      }`
    });
    fsZeroMod = rawCreateMod({
      code: `@group(0) @binding(0) var t: texture_2d<f32>;
      @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
        return textureLoad(t, vec2i(i32(p.x), i32(p.y)), 0);
      }`
    });
    fsOffMod = rawCreateMod({
      code: `struct Off { d: vec4i }
      @group(0) @binding(0) var t: texture_2d<f32>;
      @group(0) @binding(1) var<uniform> u: Off;
      @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
        return textureLoad(t, vec2i(i32(p.x) + u.d.x, i32(p.y) + u.d.y), 0);
      }`
    });
  }

  function getPipe(fmt, withOffset) {
    const cache = withOffset ? offPipes : zeroPipes;
    let pipe = cache.get(fmt);
    if (pipe) return pipe;
    ensureModules();
    pipe = rawCreatePipe({
      layout: "auto",
      vertex: { module: vsMod, entryPoint: "vs" },
      fragment: { module: withOffset ? fsOffMod : fsZeroMod, entryPoint: "fs", targets: [{ format: fmt }] }
    });
    cache.set(fmt, pipe);
    return pipe;
  }

  function isFloatOrNormRenderable(fmt) {
    return !/depth|stencil|uint|sint|^bc|^etc2|^eac|^astc/.test(fmt);
  }

  function bytesPerBlockFor(fmt) {
    if (/^r8/.test(fmt)) return [1, 1];
    if (/^rg8|^r16/.test(fmt)) return [1, 2];
    if (/^rgba8|^bgra8|^rgb10a2|^rg11b10|^rgb9e5|^r32|^rg16/.test(fmt)) return [1, 4];
    if (/^rgba16|^rg32/.test(fmt)) return [1, 8];
    if (/^rgba32/.test(fmt)) return [1, 16];
    if (/^bc[14]/.test(fmt)) return [4, 8];
    if (/^bc[23567]/.test(fmt)) return [4, 16];
    return [0, 0];
  }

  function readOrigin(o) {
    if (!o) return [0, 0, 0];
    if (Array.isArray(o)) return [o[0] || 0, o[1] || 0, o[2] || 0];
    return [o.x || 0, o.y || 0, o.z || 0];
  }

  function readSize(s) {
    if (!s) return [1, 1, 1];
    if (Array.isArray(s)) return [s[0] || 1, s[1] || 1, s[2] ?? 1];
    return [s.width || 1, s.height || 1, s.depthOrArrayLayers ?? 1];
  }

  const q = device.queue;
  const rawSubmit = q.submit.bind(q);
  const rawWriteTexture = q.writeTexture.bind(q);
  q.writeTexture = function(dst, data, layout, size) {
    const dTex = dst?.texture;
    if (dTex && dTex.dimension === "3d") {
      const [dx, dy, dz] = readOrigin(dst.origin);
      const [w, h, d] = readSize(size);
      if (d > 1 && layout?.bytesPerRow && layout?.rowsPerImage) {
        const sliceBytes = layout.bytesPerRow * layout.rowsPerImage;
        const baseOff = layout.offset || 0;
        for (let k = 0; k < d; k++) {
          rawWriteTexture(
            { ...dst, origin: [dx, dy, dz + k] },
            data,
            { ...layout, offset: baseOff + k * sliceBytes },
            [w, h, 1]
          );
        }
        stats.wt3d++;
        stats.slices += d;
        if (report) report({ ...stats });
        return;
      }
    }
    return rawWriteTexture(dst, data, layout, size);
  };
  const cbDeferred = new WeakMap();
  q.submit = function(cbs) {
    const res = rawSubmit(cbs);
    if (Array.isArray(cbs)) {
      for (const cb of cbs) {
        const list = cb && cbDeferred.get(cb);
        if (list) {
          cbDeferred.delete(cb);
          for (const b of list) { try { b.destroy(); } catch {} }
        }
      }
    }
    return res;
  };

  device.createCommandEncoder = function(...args) {
    const enc = rawCreateEnc(...args);
    const rawT2T = enc.copyTextureToTexture.bind(enc);
    const rawT2B = enc.copyTextureToBuffer.bind(enc);
    const rawB2T = enc.copyBufferToTexture.bind(enc);
    const rawRP = enc.beginRenderPass.bind(enc);
    const rawFinish = enc.finish.bind(enc);
    let pending = null;
    const defer = b => { if (!pending) pending = []; pending.push(b); };

    enc.finish = function(...fArgs) {
      const cb = rawFinish(...fArgs);
      if (pending && cb) { cbDeferred.set(cb, pending); pending = null; }
      return cb;
    };

    enc.copyBufferToTexture = function(src, dst, copySize) {
      const dTex = dst?.texture;
      if (dTex && dTex.dimension === "3d") {
        const [dx, dy, dz] = readOrigin(dst.origin);
        const [w, h, d] = readSize(copySize);
        if (d > 1 && src?.bytesPerRow && src?.rowsPerImage) {
          const sliceBytes = src.bytesPerRow * src.rowsPerImage;
          const baseOff = src.offset || 0;
          for (let k = 0; k < d; k++) {
            rawB2T(
              { ...src, offset: baseOff + k * sliceBytes },
              { ...dst, origin: [dx, dy, dz + k] },
              [w, h, 1]
            );
          }
          stats.b2t3d++;
          stats.slices += d;
          if (report) report({ ...stats });
          return;
        }
      }
      return rawB2T(src, dst, copySize);
    };

    enc.copyTextureToTexture = function(src, dst, copySize) {
      const sTex = src?.texture;
      const dTex = dst?.texture;
      if (sTex && dTex && (sTex.dimension === "2d" || sTex.dimension === "3d") && dTex.dimension === "3d") {
        const [sx, sy, sz] = readOrigin(src.origin);
        const [dx, dy, dz] = readOrigin(dst.origin);
        const [w, h, d] = readSize(copySize);
        const sMip = src.mipLevel || 0;
        const dMip = dst.mipLevel || 0;
        const fmt = String(dTex.format || "");

        // Path A: Render-pass textureLoad blit into 3D depthSlice (2D -> 3D, zero staging buffers, bit-exact)
        if (sTex.dimension === "2d" && (dTex.usage & 16) && (sTex.usage & 4) && (sTex.sampleCount || 1) === 1 &&
            sTex.format === dTex.format && isFloatOrNormRenderable(fmt)) {
          const ox = sx - dx, oy = sy - dy;
          const withOffset = ox !== 0 || oy !== 0;
          const pipe = getPipe(fmt, withOffset);
          let uBuf = null;
          if (withOffset) {
            uBuf = rawCreateBuf({ size: 16, usage: 64, mappedAtCreation: true }); // UNIFORM
            new Int32Array(uBuf.getMappedRange()).set([ox, oy, 0, 0]);
            uBuf.unmap();
            defer(uBuf);
          }
          const dView = rawCreateView.call(dTex, {
            dimension: "3d", baseMipLevel: dMip, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1
          });
          const fullSlice = dx === 0 && dy === 0 && w === dTex.width && h === dTex.height;
          for (let k = 0; k < d; k++) {
            const sView = rawCreateView.call(sTex, {
              dimension: "2d", baseMipLevel: sMip, mipLevelCount: 1, baseArrayLayer: sz + k, arrayLayerCount: 1
            });
            const entries = withOffset
              ? [{ binding: 0, resource: sView }, { binding: 1, resource: { buffer: uBuf } }]
              : [{ binding: 0, resource: sView }];
            const bg = rawCreateBg({ layout: pipe.getBindGroupLayout(0), entries });
            const rp = rawRP({
              colorAttachments: [{ view: dView, depthSlice: dz + k, loadOp: fullSlice ? "clear" : "load", storeOp: "store" }]
            });
            rp.setViewport(dx, dy, w, h, 0, 1);
            rp.setScissorRect(dx, dy, w, h);
            rp.setPipeline(pipe);
            rp.setBindGroup(0, bg);
            rp.draw(3);
            rp.end();
          }
          stats.blits++;
          stats.slices += d;
          logOp(`A:${fmt}:${w}x${h}x${d}@s${sx},${sy},${sz}(${sTex.width}x${sTex.height})->z${dz}/${dTex.depthOrArrayLayers}`);
          if (report) report({ ...stats });
          return;
        }

        // Path B: Fallback for non-renderable 3D textures (copyTextureToBuffer -> copyBufferToTexture per slice)
        const [bs, bpb] = bytesPerBlockFor(fmt);
        if (bs > 0 && (sTex.usage & 1) && (dTex.usage & 2)) {
          const bw = Math.ceil(w / bs), bh = Math.ceil(h / bs);
          const rowPitch = ((bw * bpb) + 255) & ~255;
          const sliceBytes = rowPitch * bh;
          const tmp = rawCreateBuf({ size: Math.max(256, sliceBytes * d), usage: 12 }); // COPY_SRC | COPY_DST
          defer(tmp);
          for (let k = 0; k < d; k++) {
            const off = k * sliceBytes;
            rawT2B(
              { texture: sTex, mipLevel: sMip, origin: [sx, sy, sz + k], aspect: src.aspect || "all" },
              { buffer: tmp, offset: off, bytesPerRow: rowPitch, rowsPerImage: bh },
              [w, h, 1]
            );
            rawB2T(
              { buffer: tmp, offset: off, bytesPerRow: rowPitch, rowsPerImage: bh },
              { texture: dTex, mipLevel: dMip, origin: [dx, dy, dz + k], aspect: dst.aspect || "all" },
              [w, h, 1]
            );
          }
          if (sTex.dimension === "3d") stats.c3d3d++;
          else stats.bufCopies++;
          stats.slices += d;
          logOp(`B:${sTex.dimension}:${fmt}:${w}x${h}x${d}@z${dz}/${dTex.depthOrArrayLayers}`);
          if (report) report({ ...stats });
          return;
        }
        stats.raw3d++;
        logOp(`R:${sTex.dimension}:${fmt}:${w}x${h}x${d}@z${dz}/u${sTex.usage},${dTex.usage}`);
        if (report) report({ ...stats });
      } else if (dTex && dTex.dimension !== "3d" && ((dTex.depthOrArrayLayers || 1) > 1 || readOrigin(dst?.origin)[2] > 0)) {
        stats.raw2d = (stats.raw2d || 0) + 1;
        logOp(`N:${sTex?.dimension}:${sTex?.format}->${dTex.dimension}:${dTex.format}:${readSize(copySize).join("x")}@s${readOrigin(src?.origin)}->d${readOrigin(dst?.origin)}/${dTex.depthOrArrayLayers}`);
        if (report) report({ ...stats });
      }
      return rawT2T(src, dst, copySize);
    };

    return enc;
  };

  return { stats: () => ({ ...stats }) };
}

/* pc-freeze-inspector.js */
// Freeze diagnostics only: no timeout changes, fake completions or GPU resource substitution.
// Shared status is readable by the UI even if the renderer cannot run another callback.
function pcMakeFreezeTracker(shared,emit,clock=()=>Date.now(),schedule=setInterval){
 const a=new Int32Array(shared),pending=new Map(),recent=[];let wait=null,active=null,seq=0,submits=0,completed=0,fence=null,counts={},batch=[],part=0;
 const codes={texture:1,view:2,bindGroup:3,pipelineSync:4,pipelineAsync:5,submit:6,copy:7,pass:8,finish:9,map:10,upload:11,shader:12,buffer:13,drawBatch:14};
 const put=(i,v)=>Atomics.store(a,i,v|0),stamp=()=>clock()>>>0,age=t=>Math.max(0,clock()-t);
 function mark(op,start){put(1,start);put(0,op);}
 function enter(name,detail){const old=active;active={name,at:clock(),detail};mark(codes[name]||0,stamp());counts[name]=(counts[name]||0)+1;return old;}
 function leave(old,name){put(2,codes[name]||0);put(3,stamp());active=old;mark(old?codes[old.name]||0:0,old?old.at:0);}
 let frameTotal=0, frameMax=0, frameOp=null;
 function op(name,detail,fn){
  const outer=active;
  const start=clock();
  const old=enter(name,detail);
  try{return fn()}finally{
   leave(old,name);
   if(!outer){
    const ms=age(start);
    frameTotal+=ms;
    if(ms>frameMax){frameMax=ms;frameOp=name;}
   }
  }
 }
 function takeFrame(){
  const stats=[frameTotal,frameMax,frameOp];
  frameTotal=frameMax=0;
  frameOp=null;
  return stats;
 }
 function remember(v){recent.push(v);if(recent.length>8)recent.shift();}
 function startFuture(id,kind,detail){const f={id,kind,detail,at:clock(),phase:'native-pending'};pending.set(id,f);}
 function nativeDone(id,status){const f=pending.get(id);if(f){f.phase='callback';f.status=status;f.nativeMs=age(f.at);}}
 let lastSlow=null;
 function finishFuture(id){
  const f=pending.get(id);if(!f)return;
  const result={id,kind:f.kind,ms:age(f.at),status:f.status||'settled',nativeMs:f.nativeMs};
  remember(result);pending.delete(id);
  if(f.kind==='renderPipeline' && result.ms>=250){
   lastSlow={...result,detail:f.detail};
   heartbeat();
  }
 }
 function waitBegin(ids,timeout){if(timeout!==null&&timeout<100)return null;const prev=wait;wait={ids:ids.slice(0,8),at:clock(),timeout};put(6,stamp());put(5,ids[0]||0);return {prev};}
 function waitEnd(token){if(!token)return;wait=token.prev;put(5,wait?.ids[0]||0);put(6,wait?.at||0);}
 function submitted(){put(7,++submits);}
 function fenceBegin(){fence={serial:submits,at:clock()};put(9,stamp());put(10,submits);return fence;}
 function fenceEnd(f,ok){if(ok){completed=Math.max(completed,f.serial);put(8,completed);}if(fence===f){fence=null;put(9,0);put(10,0);}remember({kind:'queue-probe',serial:f.serial,ms:age(f.at),status:ok?'ok':'rejected'});}
 function snapshot(){return {seq:++seq,lastSlow,active:active?{...active,ms:age(active.at)}:null,wait:wait?{ids:wait.ids,ms:age(wait.at),timeout:wait.timeout}:null,pending:[...pending.values()].sort((x,y)=>x.at-y.at).slice(0,8).map(x=>({...x,ms:age(x.at)})),pendingCount:pending.size,recent:recent.slice(),submits,completed,fence:fence?{serial:fence.serial,ms:age(fence.at)}:null,counts:{...counts}};}
 function heartbeat(){put(4,stamp());emit('freezeWorker',snapshot());}
 // Stream bounded chunks before submission. A partial tail is never a completed submit.
 function capture(item){
   batch.push(item);
   if(batch.length===256) {
     emit('gpuOps',{submit:submits+1,part:part++,final:false,ops:batch,dropped:0});
     batch=[];
   }
 }
 function flushCapture(){
   if(batch.length||part) emit('gpuOps',{submit:submits,part,final:true,ops:batch,dropped:0});
   batch=[];part=0;
 }
 put(11,1);put(4,stamp());schedule(heartbeat,1000);
 return {op,takeFrame,startFuture,nativeDone,finishFuture,waitBegin,waitEnd,submitted,fenceBegin,fenceEnd,snapshot,heartbeat,capture,flushCapture};
}
function pcInstallFreezeTracker(device,track,capture){
 const wrapped=new WeakMap(),ids=new WeakMap();let next=0;
 const id=o=>{if(!capture)return null;if(!o||typeof o!=='object')return null;if(!ids.has(o))ids.set(o,++next);return ids.get(o);};
 const shape=s=>s?{w:s.width??s[0],h:s.height??s[1]??1,z:s.depthOrArrayLayers??s[2]??1}:null;
 const texDesc=d=>({size:shape(d.size),format:d.format,dimension:d.dimension,usage:d.usage,mips:d.mipLevelCount??1,samples:d.sampleCount??1});
 function wrap(o,key,name,after,detail){if(!o||typeof o[key]!=='function')return;let set=wrapped.get(o);if(!set){set=new Set();wrapped.set(o,set);}if(set.has(key))return;set.add(key);const original=o[key];try{Object.defineProperty(o,key,{configurable:true,writable:true,value:function(...args){const d=detail?.(args);return track.op(name,d,()=>{const r=original.apply(this,args);after?.(r,args);return r;});}})}catch{}}
 function record(x){if(capture)track.capture(JSON.parse(JSON.stringify(x)));}
 function texture(t,d){record(['texture',id(t),texDesc(d)]);wrap(t,'createView','view',(v,args)=>{record(['view',id(v),id(t),args[0]||{}]);});wrap(t,'destroy','texture',()=>record(['destroy',id(t)]));}
 function encoder(e){wrap(e,'copyTextureToTexture','copy',(_,args)=>record(['copy',id(args[0].texture),id(args[1].texture),args[0].mipLevel||0,args[1].mipLevel||0,args[0].origin||null,args[1].origin||null,shape(args[2])]),args=>({size:shape(args[2])}));wrap(e,'copyTextureToBuffer','copy',(_,args)=>record(['readback',id(args[0].texture),id(args[1].buffer),shape(args[2])]));wrap(e,'copyBufferToTexture','copy',(_,args)=>record(['bufferToTexture',id(args[0].buffer),id(args[1].texture),shape(args[2])]));wrap(e,'beginRenderPass','pass',(_,args)=>record(['pass',Array.from(args[0].colorAttachments||[],a=>a?[id(a.view),a.loadOp,a.storeOp]:null)]));wrap(e,'finish','finish',()=>record(['finish']));}
 wrap(device,'createTexture','texture',(t,args)=>texture(t,args[0]),args=>texDesc(args[0]));wrap(device,'createBuffer','buffer',(b,args)=>record(['buffer',id(b),args[0].size,args[0].usage]));wrap(device,'createCommandEncoder','finish',encoder);wrap(device,'createBindGroup','bindGroup',()=>record(['bindGroup']));wrap(device,'createRenderPipeline','pipelineSync',()=>record(['pipelineSync']));wrap(device,'createRenderPipelineAsync','pipelineAsync',()=>record(['pipelineAsync']));wrap(device,'createShaderModule','shader',(_,args)=>record(['shader',String(args[0].code||'').length]));
 wrap(device.queue,'writeTexture','upload',(_,args)=>record(['writeTexture',id(args[0].texture),shape(args[3]),args[1].byteLength]));wrap(device.queue,'writeBuffer','upload',(_,args)=>record(['writeBuffer',id(args[0]),args[1],args[4]??args[2].byteLength??null]));wrap(device.queue,'submit','submit',()=>{track.submitted();track.flushCapture();});
}

/* pc-color-probe.js */
// Opt-in (&colorprobe) read-only live WebGPU pipeline X-ray for diagnosing iOS Metal
// color/texture bugs directly on the real device with <16 KiB overhead and 0 FPS impact.
// Captures sampled pixels from live 3D LUTs and 1280x720 render targets (rg11b10ufloat,
// rgb10a2unorm, rgba8unorm, rgba16float, bgra8unorm) + unique swizzle strings into PCLOG 1.
function pcInstallColorProbe(device, report) {
  const rawCreateTex = device.createTexture.bind(device);
  const rawCreateEnc = device.createCommandEncoder.bind(device);
  const rawCreatePipe = device.createRenderPipeline.bind(device);
  const rawCreateMod = device.createShaderModule.bind(device);
  const rawCreateBg = device.createBindGroup.bind(device);
  const rawCreateBuf = device.createBuffer.bind(device);
  const rawCreateSamp = device.createSampler.bind(device);
  const q = device.queue;
  const rawSubmit = q.submit.bind(q);

  const tracked = new Map(); // tex -> meta
  const viewToTex = new WeakMap();
  const swizzleByFmt = new Map(); // fmt -> Set of swizzles
  let submits = 0, running = false, snapshots = 0;

  function recordSwz(fmt, sw) {
    if (!sw) return;
    let s = swizzleByFmt.get(fmt);
    if (!s) { s = new Set(); swizzleByFmt.set(fmt, s); }
    if (s.size < 12) s.add(sw);
  }

  function isInteresting(d) {
    if (!d || !d.size) return false;
    const dim = d.dimension || "2d";
    const w = d.size.width ?? d.size[0] ?? 0;
    const h = d.size.height ?? d.size[1] ?? 0;
    const z = d.size.depthOrArrayLayers ?? d.size[2] ?? 1;
    const fmt = String(d.format || "");
    const u = d.usage || 0;
    if (dim === "3d" && (u & 4) && w >= 4 && h >= 4 && z >= 4) return true;
    if (dim === "2d" && (u & 16) && (u & 4) && w >= 640 && h >= 360 && !/depth|stencil|uint|sint/.test(fmt)) return true;
    if (dim === "2d" && /snorm/.test(fmt) && (u & 16) && (u & 4) && w >= 64) return true;
    return false;
  }

  const origCreateTex = device.createTexture.bind(device);
  device.createTexture = function(d) {
    const t = origCreateTex(d);
    const fmt = String(d?.format || "");
    const interesting = isInteresting(d);
    if (interesting) {
      const w = d.size.width ?? d.size[0] ?? 0;
      const h = d.size.height ?? d.size[1] ?? 0;
      const z = d.size.depthOrArrayLayers ?? d.size[2] ?? 1;
      tracked.set(t, {
        dim: d.dimension || "2d", fmt, w, h, z, mips: d.mipLevelCount || 1, usage: d.usage || 0,
        rp: 0, lastSubmit: 0, slices: new Set(), b2t: 0, t2t: 0, wt: 0, swz: new Set(), destroyed: false
      });
    }
    const origView = t.createView.bind(t);
    t.createView = function(vd) {
      if (vd?.swizzle) {
        recordSwz(fmt, vd.swizzle);
        const m = tracked.get(t);
        if (m && m.swz.size < 8) m.swz.add(vd.swizzle);
      }
      const v = origView(vd);
      if (interesting && v && typeof v === "object") viewToTex.set(v, t);
      return v;
    };
    const origDestroy = t.destroy.bind(t);
    t.destroy = function() {
      const m = tracked.get(t);
      if (m) { m.destroyed = true; tracked.delete(t); }
      return origDestroy();
    };
    return t;
  };

  const origWriteTex = q.writeTexture.bind(q);
  q.writeTexture = function(dst, ...rest) {
    const m = dst && tracked.get(dst.texture);
    if (m) m.wt++;
    return origWriteTex(dst, ...rest);
  };

  const origCreateEnc = device.createCommandEncoder.bind(device);
  device.createCommandEncoder = function(...args) {
    const enc = origCreateEnc(...args);
    const origRP = enc.beginRenderPass.bind(enc);
    enc.beginRenderPass = function(desc) {
      if (desc?.colorAttachments) {
        for (const ca of desc.colorAttachments) {
          if (!ca?.view) continue;
          const tex = tracked.has(ca.view) ? ca.view : viewToTex.get(ca.view);
          const m = tex && tracked.get(tex);
          if (m) {
            m.rp++;
            m.lastSubmit = submits;
            if (ca.depthSlice !== undefined && m.slices.size < 64) m.slices.add(ca.depthSlice);
          }
        }
      }
      return origRP(desc);
    };
    const origB2T = enc.copyBufferToTexture.bind(enc);
    enc.copyBufferToTexture = function(src, dst, size) {
      const m = dst && tracked.get(dst.texture);
      if (m) m.b2t++;
      return origB2T(src, dst, size);
    };
    const origT2T = enc.copyTextureToTexture.bind(enc);
    enc.copyTextureToTexture = function(src, dst, size) {
      const m = dst && tracked.get(dst.texture);
      if (m) m.t2t++;
      return origT2T(src, dst, size);
    };
    return enc;
  };

  let vsMod = null, sampNear = null, sampLin = null;
  const pipeCache = new Map();
  function getPipe(kind) {
    if (pipeCache.has(kind)) return pipeCache.get(kind);
    if (!vsMod) {
      vsMod = rawCreateMod({ code: `
        @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
          var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
          return vec4f(p[i], 0.0, 1.0);
        }` });
      sampNear = rawCreateSamp({ magFilter: "nearest", minFilter: "nearest" });
      sampLin = rawCreateSamp({ magFilter: "linear", minFilter: "linear" });
    }
    let fsCode;
    if (kind === "3d") {
      // Output 5 pixels horizontally: x=0:(0,0,0), x=1:(1,0,0), x=2:(0,1,0), x=3:(0,0,1), x=4:(1,1,1)
      fsCode = `
        @group(0) @binding(0) var s: sampler;
        @group(0) @binding(1) var t: texture_3d<f32>;
        @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
          let idx = u32(p.x);
          var uv = vec3f(0.03, 0.03, 0.03);
          if (idx == 1u) { uv = vec3f(0.97, 0.03, 0.03); }
          else if (idx == 2u) { uv = vec3f(0.03, 0.97, 0.03); }
          else if (idx == 3u) { uv = vec3f(0.03, 0.03, 0.97); }
          else if (idx == 4u) { uv = vec3f(0.97, 0.97, 0.97); }
          else if (idx == 5u) { uv = vec3f(0.50, 0.50, 0.97); }
          let c = textureSampleLevel(t, s, uv, 0.0);
          return vec4f(clamp(c.rgb, vec3f(0.0), vec3f(1.0)), 1.0);
        }`;
    } else if (kind === "2d-array") {
      // Sample sky(0.5,0.12), mid(0.5,0.45), road(0.5,0.85) on layer 0 (x=0..2) and layer 1 (x=3..5)
      fsCode = `
        @group(0) @binding(0) var s: sampler;
        @group(0) @binding(1) var t: texture_2d_array<f32>;
        @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
          let idx = u32(p.x);
          let layer = select(0i, 1i, idx >= 3u);
          let k = idx % 3u;
          var uv = vec2f(0.5, 0.12);
          if (k == 1u) { uv = vec2f(0.5, 0.45); }
          else if (k == 2u) { uv = vec2f(0.5, 0.85); }
          let c = textureSampleLevel(t, s, uv, layer, 0.0);
          return vec4f(clamp(c.rgb, vec3f(0.0), vec3f(1.0)), 1.0);
        }`;
    } else {
      // 2D RT: x=0:sky(0.5,0.12), x=1:leftSky(0.2,0.15), x=2:mid(0.5,0.45), x=3:road(0.5,0.85), x=4:roadL(0.35,0.88), x=5:roadR(0.65,0.88)
      fsCode = `
        @group(0) @binding(0) var s: sampler;
        @group(0) @binding(1) var t: texture_2d<f32>;
        @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
          let idx = u32(p.x);
          var uv = vec2f(0.5, 0.12);
          if (idx == 1u) { uv = vec2f(0.2, 0.15); }
          else if (idx == 2u) { uv = vec2f(0.5, 0.45); }
          else if (idx == 3u) { uv = vec2f(0.5, 0.85); }
          else if (idx == 4u) { uv = vec2f(0.35, 0.88); }
          else if (idx == 5u) { uv = vec2f(0.65, 0.88); }
          let c = textureSampleLevel(t, s, uv, 0.0);
          return vec4f(clamp(c.rgb, vec3f(0.0), vec3f(1.0)), 1.0);
        }`;
    }
    const fsMod = rawCreateMod({ code: fsCode });
    const pipe = rawCreatePipe({
      layout: "auto",
      vertex: { module: vsMod, entryPoint: "vs" },
      fragment: { module: fsMod, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }
    });
    pipeCache.set(kind, pipe);
    return pipe;
  }

  async function sampleTex(tex, m) {
    if (m.destroyed) return null;
    const kind = m.dim === "3d" ? "3d" : (m.z > 1 ? "2d-array" : "2d");
    const outTex = rawCreateTex({ size: [8, 1, 1], format: "rgba8unorm", usage: 16 | 1 });
    const readBuf = rawCreateBuf({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      device.pushErrorScope("validation");
      const pipe = getPipe(kind);
      const viewDesc = kind === "3d" ? { dimension: "3d" }
        : kind === "2d-array" ? { dimension: "2d-array", baseMipLevel: 0, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: m.z }
        : { dimension: "2d", baseMipLevel: 0, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1 };
      // Bypass wrapped createView to sample true underlying texture without swizzle side effects
      const view = GPUTexture.prototype.createView.call(tex, viewDesc);
      const bg = rawCreateBg({
        layout: pipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: kind === "3d" ? sampLin : sampNear }, { binding: 1, resource: view }]
      });
      const enc = rawCreateEnc();
      const rp = enc.beginRenderPass({ colorAttachments: [{ view: GPUTexture.prototype.createView.call(outTex), loadOp: "clear", storeOp: "store", clearValue: [0,0,0,1] }] });
      rp.setPipeline(pipe); rp.setBindGroup(0, bg); rp.draw(3); rp.end();
      enc.copyTextureToBuffer({ texture: outTex }, { buffer: readBuf, bytesPerRow: 256 }, [6, 1, 1]);
      rawSubmit([enc.finish()]);
      const err = await device.popErrorScope();
      if (err) return { err: err.message.slice(0, 120) };
      await readBuf.mapAsync(GPUMapMode.READ);
      const raw = new Uint8Array(readBuf.getMappedRange()).slice(0, 24);
      readBuf.unmap();
      const px = [];
      for (let i = 0; i < 6; i++) px.push([raw[i*4], raw[i*4+1], raw[i*4+2]]);
      return px;
    } catch (e) {
      return { err: String(e?.message || e).slice(0, 120) };
    } finally {
      try { outTex.destroy(); } catch {}
      try { readBuf.destroy(); } catch {}
    }
  }

  async function capture(tag) {
    if (running) return;
    running = true;
    try {
      const luts = [], rts = [];
      const entries = [...tracked.entries()].filter(([, m]) => !m.destroyed);
      // Sample all 3D LUTs first (up to 6)
      for (const [tex, m] of entries) {
        if (m.dim === "3d" && luts.length < 6) {
          const px = await sampleTex(tex, m);
          luts.push({
            s: `${m.fmt}:${m.w}x${m.h}x${m.z}`,
            rp: m.rp, sl: m.slices.size, b2t: m.b2t, t2t: m.t2t, wt: m.wt,
            swz: [...m.swz],
            px // [000, R, G, B, W, midB]
          });
        }
      }
      // Sort 2D RTs by most recently rendered so active in-race RTs always appear ahead of menu RTs
      const rts2d = entries
        .filter(([, m]) => m.dim === "2d" && m.rp > 0)
        .sort((a, b) => (b[1].lastSubmit - a[1].lastSubmit) || (b[1].rp - a[1].rp));
      for (const [tex, m] of rts2d) {
        if (rts.length >= 10) break;
        const px = await sampleTex(tex, m);
        const nonZero = Array.isArray(px) && px.some(c => c[0] > 2 || c[1] > 2 || c[2] > 2);
        if (nonZero || /snorm|rg11/.test(m.fmt)) {
          rts.push({
            s: `${m.fmt}:${m.w}x${m.h}x${m.z}`,
            rp: m.rp, swz: [...m.swz], px
          });
        }
      }
      const swzSummary = {};
      for (const [k, v] of swizzleByFmt.entries()) {
        if (/rg11|rgb10|bc5|bc4|snorm/.test(k)) swzSummary[k] = [...v].slice(0, 8);
      }
      snapshots++;
      report?.({ tag, submits, luts, rts, swz: swzSummary });
    } finally {
      running = false;
    }
  }

  // Zero overhead during menu & track loading (menu already proved healthy blue [17,179,239]):
  // only capture cleanly once inside the race!
  const triggerPoints = [9200, 10200, 11200, 12400, 13600, 15000];
  let nextIdx = 0;
  const origSubmit = q.submit.bind(q);
  q.submit = function(cbs) {
    const r = origSubmit(cbs);
    submits++;
    if (nextIdx < triggerPoints.length && submits >= triggerPoints[nextIdx] && !running) {
      const tag = "s" + triggerPoints[nextIdx];
      nextIdx++;
      setTimeout(() => { capture(tag); }, 10);
    }
    return r;
  };

  return { capture, stats: () => ({ submits, snapshots, tracked: tracked.size }) };
}

/* pc-soft-swizzle.js */
// Emulate component-swizzled sampled views without the optional WebGPU extension.
// Cemu supplies the fully adjusted swizzle descriptor; no offsets or texture bytes are guessed.
function pcRewriteSwizzle(code, mappings) {
 const declarations=new Map(), helpers=new Map();
 const decl=/((?:@\w+\s*\([^)]*\)\s*)+)var\s+([A-Za-z_]\w*)\s*:\s*(texture_[^;]+);/g;
 for(const m of code.matchAll(decl)){
  const g=m[1].match(/@group\s*\(\s*(\d+)\s*\)/),b=m[1].match(/@binding\s*\(\s*(\d+)\s*\)/);
  if(!g||!b)continue;
  const sw=mappings.get(g[1]+":"+b[1]);
  if(!sw||sw==="rgba")continue;
  const t=m[3].match(/<\s*(f32|i32|u32)\s*>/);
  if(t&&!m[3].startsWith("texture_storage"))declarations.set(m[2],{sw,type:t[1]});
 }
 if(!declarations.size)return code;
 function splitArgs(s){let a=[],n=0,start=0;for(let i=0;i<s.length;i++){if(s[i]==="("||s[i]==="[")n++;else if(s[i]===")"||s[i]==="]")n--;else if(s[i]===","&&n===0){a.push(s.slice(start,i));start=i+1}}a.push(s.slice(start));return a;}
 const names=/\b(textureSample(?:Bias|Level|Grad|BaseClampToEdge)?|textureLoad|textureGather)\s*\(/g;
 function transform(src){
  let out="",end=0;const re=new RegExp(names.source,"g");let m;
  while((m=re.exec(src))){
   const start=m.index,open=re.lastIndex-1;let depth=1,i=open+1;
   for(;i<src.length&&depth;i++){if(src[i]==="(")depth++;else if(src[i]===")")depth--;}
   if(depth)break;
   const args=splitArgs(src.slice(open+1,i-1)),gather=m[1]==="textureGather";
   const index=gather?1:0,entry=declarations.get((args[index]||"").trim());
   const transformed=args.map(transform);
   let call=m[1]+"("+transformed.join(",")+")";
   if(entry){const {sw,type}=entry;
    if(gather){
     const component=args[0].trim().match(/^([0-3])(?:[iu])?$/);
     if(!component)throw Error("PC swizzle: nonconstant gather component");
     const c=sw[Number(component[1])],idx="rgba".indexOf(c);
     if(idx>=0){transformed[0]=String(idx);call=m[1]+"("+transformed.join(",")+")";}
     else call="vec4<"+type+">("+type+"("+c+"))";
    }else{
     const helper="pc_swz_"+type+"_"+sw;
     if(!helpers.has(helper)){
      const comp=[...sw].map(c=>"rgba".includes(c)?"v."+"xyzw"["rgba".indexOf(c)]:type+"("+c+")");
      helpers.set(helper,"fn "+helper+"(v: vec4<"+type+">) -> vec4<"+type+"> { return vec4<"+type+">("+comp.join(", ")+"); }");
     }
     call=helper+"("+call+")";
    }
   }
   out+=src.slice(end,start)+call;end=i;re.lastIndex=i;
  }
  return out+src.slice(end);
 }
 const result=transform(code);
 return helpers.size?result+"\n"+[...helpers.values()].join("\n")+"\n":result;
}
function pcInstallSwizzle(device){
 // The smooth gate controls persistent shader-store access. The safe preset
 // can separately enable exact in-session reuse without storage I/O.
 let smoothActive=false;
 if(Module.pcSmooth){
  const gate=Module.pcSmoothGate?new Int32Array(Module.pcSmoothGate):null;
  device.pcShaderStats=()=>({state:"waiting",writes:0,bytes:0,hits:0});
  device.pcCheckSmooth=()=>{
   if(!gate||Atomics.load(gate,0)!==1||smoothActive)return;
   smoothActive=true;
   device.pcCheckSmooth=null;
   if(Module.pcShaderTitle && typeof pcOpenShaderStore==="function")
    pcOpenShaderStore(device,Module.pcShaderTitle);
   else device.pcShaderStats=()=>({state:"off"});
  };
 }
 const views=new WeakMap(),groups=new WeakMap(),modules=new WeakMap(),pipelines=new WeakMap();
 let variants=0,rewrites=0,lastReport=0;
 let codeChars=0,variantChars=0,variantCount=0,pipelineCount=0;
 const log=()=>{};
 function wrap(obj,name,fn){const orig=obj[name];if(typeof orig!=="function")return;Object.defineProperty(obj,name,{configurable:true,writable:true,value:function(...args){return fn.call(this,orig,args)}});}
 function tagTexture(tex){
  const cache=new Map();
  wrap(tex,"createView",function(orig,[desc]){
   const sw=desc?.swizzle;
   const clean=desc?{...desc}:undefined;
   if(clean)delete clean.swizzle;
   const key=JSON.stringify([sw||"rgba",clean||null]);
   if(Module["pcLowMem"]&&typeof WeakRef==="function"){
    const hit=cache.get(key)?.deref();if(hit)return hit;
   }
   const view=orig.call(this,clean);
   if(/^[rgba01]{4}$/.test(sw||"")&&sw!=="rgba")views.set(view,sw);
   if(Module["pcLowMem"]&&typeof WeakRef==="function"){
    if(cache.size>=16)cache.delete(cache.keys().next().value);
    cache.set(key,new WeakRef(view));
   }
   return view;
  });
  wrap(tex,"destroy",function(orig,args){cache.clear();return orig.apply(this,args);});return tex;
 }
 wrap(device,"createTexture",function(orig,args){return tagTexture(orig.apply(this,args));});
 wrap(device,"createBindGroup",function(orig,[desc]){
  const group=orig.call(this,desc),map=[];
  for(const e of desc.entries){const sw=views.get(e.resource);if(sw)map.push([e.binding,sw]);}
  if(map.length)groups.set(group,map);
  return group;
 });
 function bindingKeys(code){
  const keys=new Set();
  for(const m of code.matchAll(/((?:@\w+\s*\([^)]*\)\s*)+)var\s+[A-Za-z_]\w*\s*:\s*texture_[^;]+;/g)){
   const g=m[1].match(/@group\s*\(\s*(\d+)\s*\)/),b=m[1].match(/@binding\s*\(\s*(\d+)\s*\)/);
   if(g&&b)keys.add(g[1]+":"+b[1]);
  }
  return keys;
 }
 const shaderCreate=device.createShaderModule.bind(device);
 const lean=!!Module["pcLeanShaders"];
 const trace=!!Module["pcShaderTrace"];
 let nativeCreated=0,logicalCreated=0,nativeHits=0,nativeEvictions=0;
 // Do not allocate a native WebGPU shader for unused base or swizzle variants.
 // Hold fewer native module references in the memory-constrained preset.
 const nativeCache=new Map(),limit=Module.pcCompactShaderCache?8:16;
 const hash=code=>{let h=2166136261;for(let i=0;i<code.length;i++)h=Math.imul(h^code.charCodeAt(i),16777619);return (h>>>0).toString(16).padStart(8,"0");};
 // iOS WebContent runs next to a 1.61 GiB fixed Wasm memory. The lean shader cache keeps
 // thousands of logical modules alive, so plain WGSL source text would cost 145+ MB of
 // the 2 GB per-process limit. Keep retained source in LZ-compressed UTF-8 form and decode
 // it only when a native module is created or a swizzle variant is rewritten.
 const encoder=typeof TextEncoder==="function"?new TextEncoder():null;
 const decoder=typeof TextDecoder==="function"?new TextDecoder():null;
 const lzTable=new Int32Array(4096);
 const codeCache=new Map();
 let packSaved=0,packRaw=0;
 let lzScratch=null;
 function lzCompress(src){
  const n=src.length;
  if(n<64)return null;
  const want=n+(n>>>7)+64;
  if(!lzScratch||lzScratch.length<want)lzScratch=new Uint8Array(Math.max(want,262144));
  const out=lzScratch;
  let ip=0,op=0,anchor=0;
  lzTable.fill(-1);
  const read32=i=>src[i]|src[i+1]<<8|src[i+2]<<16|src[i+3]<<24;
  const putVar=v=>{while(v>=255){out[op++]=255;v-=255;}out[op++]=v;};
  while(ip+12<n){
   const cur=read32(ip);
   const h=(Math.imul(cur,2654435761)>>>20)&4095;
   const p=lzTable[h];
   lzTable[h]=ip;
   if(p<0||ip-p>65535||read32(p)!==cur){ip++;continue;}
   let len=4;
   while(ip+len<n&&src[p+len]===src[ip+len]&&len<65540)len++;
   const lit=ip-anchor,match=len-4;
   const lc=lit<15?lit:15,mc=match<15?match:15;
   const need=1+(lit>=15?1+((lit-15)/255|0):0)+lit+2+(match>=15?1+((match-15)/255|0):0);
   if(op+need>out.length)return null;
   out[op++]=(lc<<4)|mc;
   if(lit>=15)putVar(lit-15);
   for(let k=anchor;k<ip;k++)out[op++]=src[k];
   const off=ip-p;out[op++]=off&255;out[op++]=off>>>8;
   if(match>=15)putVar(match-15);
   ip+=len;anchor=ip;
   if(ip+12<n){const q=ip-2;const hq=(Math.imul(read32(q),2654435761)>>>20)&4095;lzTable[hq]=q;}
  }
  const lit=n-anchor;
  const need=1+(lit>=15?1+((lit-15)/255|0):0)+lit;
  if(op+need>out.length)return null;
  const lc=lit<15?lit:15;
  out[op++]=lc<<4;
  if(lit>=15)putVar(lit-15);
  for(let k=anchor;k<n;k++)out[op++]=src[k];
  return out.slice(0,op);
 }
 function lzDecompress(packed,size){
  const out=new Uint8Array(size);
  let ip=0,op=0;
  while(ip<packed.length){
   const token=packed[ip++];
   let lit=token>>>4;
   if(lit===15){let v;do{v=packed[ip++];lit+=v;}while(v===255);}
   for(let k=0;k<lit;k++)out[op++]=packed[ip++];
   if(ip>=packed.length)break;
   const off=packed[ip]|packed[ip+1]<<8;ip+=2;
   let mlen=token&15;
   if(mlen===15){let v;do{v=packed[ip++];mlen+=v;}while(v===255);}
   mlen+=4;
   const ref=op-off;
   if(ref<0||op+mlen>size)return null;
   for(let k=0;k<mlen;k++)out[op++]=out[ref+k];
  }
  return op===size?out:null;
 }
 function packCode(code){
  if(!lean||!encoder||!decoder||typeof code!=="string"||code.length<64)return null;
  try{
   const bytes=encoder.encode(code);
   const packed=lzCompress(bytes);
   if(!packed||packed.length>=bytes.length)return null;
   packRaw+=bytes.length;packSaved+=bytes.length-packed.length;
   return {packed,size:bytes.length};
  }catch{return null;}
 }
 function sourceOf(info){
  if(typeof info.desc.code==="string"&&info.desc.code.length)return info.desc.code;
  if(!info.packed)return "";
  let code=codeCache.get(info);
  if(code===undefined){
   try{const bytes=lzDecompress(info.packed,info.size);code=bytes&&decoder?decoder.decode(bytes):"";}catch{code="";}
   if(codeCache.size>=4)codeCache.delete(codeCache.keys().next().value);
   codeCache.set(info,code);
  }
  return code;
 }
 function makeShader(desc){
  const code=typeof desc.code==="string"?desc.code:"";
  const mod=lean?{}:shaderCreate(desc);
  const packed=packCode(code);
  const info={desc,keys:bindingKeys(code),variants:new Map(),hash:hash(code),codeLen:code.length};
  if(packed){info.packed=packed.packed;info.size=packed.size;info.desc={...desc,code:""};}
  modules.set(mod,info);
  codeChars+=code.length;
  logicalCreated++;return mod;
 }
 function nativeModule(mod){
  if(!lean||!mod)return mod;
  const info=modules.get(mod);if(!info)return mod;
  if(nativeCache.has(mod)){nativeHits++;const v=nativeCache.get(mod);nativeCache.delete(mod);nativeCache.set(mod,v);return v;}
  const v=shaderCreate(info.packed?{...info.desc,code:sourceOf(info)}:info.desc);nativeCreated++;
  nativeCache.set(mod,v);
  if(nativeCache.size>limit){nativeCache.delete(nativeCache.keys().next().value);nativeEvictions++;}
  return v;
 }
 function nativeDesc(d){
  if(!lean)return d;
  const n={...d,vertex:{...d.vertex,module:nativeModule(d.vertex.module)}};
  if(d.fragment)n.fragment={...d.fragment,module:nativeModule(d.fragment.module)};
  return n;
 }
 function computeDesc(d){return lean?{...d,compute:{...d.compute,module:nativeModule(d.compute.module)}}:d;}
 function signature(d){
  const vs=modules.get(d.vertex?.module),fs=modules.get(d.fragment?.module);
  return (vs?.hash||"unknown")+":"+(fs?.hash||"none")+" bytes="+(vs?.codeLen||0)+"/"+(fs?.codeLen||0);
 }
 wrap(device,"createShaderModule",function(orig,[desc]){return makeShader(desc);});
 for(const n of ["createComputePipeline","createComputePipelineAsync"])wrap(device,n,function(orig,[d]){return orig.call(this,computeDesc(d));});
 if(lean)log("lean native shader cache limit="+limit);
 const pipelineCreate=device.createRenderPipeline.bind(device);
 const keysFor=desc=>new Set([...(modules.get(desc.vertex.module)?.keys||[]),...(modules.get(desc.fragment?.module)?.keys||[])]);
 let deferred=0,compiled=0,compiling=0;
 const cost={count:0,createMs:0,maxCreateMs:0,pauses:0,paceMs:0,maxPaceMs:0};
 device.pcPipelineCounters=cost;
 device.pcPipelineCost=()=>({...cost,nativeRequests,nativeCompleted,nativeElapsedMs:Math.round(nativeElapsedMs),nativeModules:nativeCache.size,nativeCreated,nativeHits,nativeEvictions,createMs:Math.round(cost.createMs),paceMs:Math.round(cost.paceMs)});
 const lazy=!!Module["pcLazyShader"];
 const paced=!!Module["pcPacedGpu"];
 const serial=!!Module.pcSerialCompile;
 let nativeTail=Promise.resolve(),nativeRequests=0,nativeCompleted=0,nativeElapsedMs=0;
 let lastDrain={textures:0,bytes:0}, allocationBreak=null;
 function drain(){
  if(!Module.pcBurstGuard||!device.pcGpuPressure)return;
  if(allocationBreak)return allocationBreak;
  const current=device.pcGpuPressure();
  if(current.textures-lastDrain.textures<128&&current.bytes-lastDrain.bytes<8*1024*1024)return;
  const start=performance.now();
  // Pipeline creation already has an async boundary. Give iOS time to retire
  // transient allocation work without inserting a GPU fence into an open pass.
  allocationBreak=new Promise(resolve=>setTimeout(resolve,32)).then(()=>{
   lastDrain=device.pcGpuPressure();
   cost.allocationBreathers=(cost.allocationBreathers||0)+1;
   cost.allocationBreatherMs=(cost.allocationBreatherMs||0)+Math.round(performance.now()-start);
   allocationBreak=null;
  });
  return allocationBreak;
 }
 if(serial)log("serial native async pipeline compilation enabled");
 let windowAt=paced?performance.now():0,windowCount=0,compiledAtLastPace=0,paceTail=Promise.resolve(),paceCount=0;
 let paceFrame=-1,frameStartCompiled=0,lastCompileAt=0,lastCompileFrame=0;
 function pace(){
  if(!paced)return Promise.resolve();
  const job=paceTail.then(async()=>{
   const now=performance.now();if(now-windowAt>=50){windowAt=now;windowCount=0;}
   const presented=typeof pcPresenter==="undefined"?0:pcPresenter?.stats?.presented||0;
   if((smoothActive||Module.pcIsolatedPace) && compiled>compiledAtLastPace && compiled-compiledAtLastPace<4 && now-lastCompileAt>=100 && presented-lastCompileFrame>=2){
    cost.isolated=(cost.isolated||0)+compiled-compiledAtLastPace;
    compiledAtLastPace=compiled;
   }
   const compiledBurst=compiled-compiledAtLastPace;
   // Limit native pipeline bursts during a long frame, without pacing isolated draws.
   const frame=typeof pcPresenter==="undefined"?null:pcPresenter?.stats?.presented;
   if(frame!==paceFrame){paceFrame=frame;frameStartCompiled=compiled;}
   const raceLoad=Module.pcGrandPrixPacing && typeof pcQueueGuard!=="undefined" && pcQueueGuard?.loading();
   const loading=(Module.pcLoadPace||raceLoad) && frame!=null && compiled-frameStartCompiled>=2 && compiledBurst>=2;
   if(windowCount>=6||compiledBurst>=4||loading){
    if(loading)cost.loadPauses=(cost.loadPauses||0)+1;
    const n=++paceCount,start=performance.now();
    compiledAtLastPace=compiled;
    if(n<=10||n%5===0)log("pace begin "+n+" compiled="+compiled+" burst="+compiledBurst);
    // Wait only for work already submitted, then yield a real macrotask breather so iOS
    // WebKit GPUProcess & MTLCompilerService drain autoreleasepool / transient LLVM compiler RAM.
    let timer;
    try{
       const waitCap=loading?300:40;
       const timedOut=await Promise.race([device.queue.onSubmittedWorkDone().then(()=>false),new Promise(r=>timer=setTimeout(()=>r(true),waitCap))]);
       if(timedOut)cost.fenceTimeouts=(cost.fenceTimeouts||0)+1;
       cost.maxWaitMs=Math.max(cost.maxWaitMs||0,Math.round(performance.now()-start));
      }finally{clearTimeout(timer);}
    const breather=loading?80:compiledBurst>=4?8:Math.max(4,20-(performance.now()-windowAt));
    await new Promise(r=>setTimeout(r,breather));
    windowAt=performance.now();windowCount=0;
    cost.pauses++;cost.paceMs+=windowAt-start;
    cost.maxPaceMs=Math.max(cost.maxPaceMs,Math.round(windowAt-start));
    if(n<=10||n%5===0)log("pace end "+n+" ms="+Math.round(performance.now()-start));
   }
   windowCount++;
  });
  paceTail=job.catch(()=>{});return job;
 }
 const remember=(p,desc,defer=false)=>{if(desc.layout==="auto")return p;pipelines.set(p,{desc,keys:keysFor(desc),variants:new Map(),defer});pipelineCount++;return p;};
 const canDefer=desc=>lazy&&!serial&&desc.layout&&desc.layout!=="auto"&&keysFor(desc).size>0;
 // WebGPU objects never cross device or session boundaries. Reuse identical
 // deferred descriptors only with the same explicit layout and shader objects.
 const ids=new WeakMap(),recent=new Map();
 let nextId=0;
 function pipelineKey(desc){
  if(!(smoothActive||Module.pcReusePipelines)||typeof WeakRef!=="function"||!desc.layout||desc.layout==="auto")return;
  function id(obj){if(!ids.has(obj))ids.set(obj,++nextId);return ids.get(obj);}
  try{
   const key=JSON.stringify({...desc,layout:id(desc.layout),
    vertex:{...desc.vertex,module:id(desc.vertex.module)},
    fragment:desc.fragment?{...desc.fragment,module:id(desc.fragment.module)}:undefined},
    (_,v)=>{
     if(typeof v==="number"&&!Number.isFinite(v))throw Error();
     if(v && typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)!==Object.prototype)throw Error();
     return v;
    });
   return key.length<=8192?key:undefined;
  }catch{return;}
 }
 const marker=Module.pcFrameProbe?new Int32Array(Module.pcFrameProbe):null;
 function buildNative(desc, create){
  if(marker)Atomics.store(marker,2,Date.now()|0);
  try{return create(nativeDesc(desc));}
  finally{if(marker)Atomics.store(marker,3,Date.now()|0);}
 }
 function compile(desc){
  const key=pipelineKey(desc);
  const cached=key&&recent.get(key)?.deref();
  if(cached){
   cost.pipelineHits=(cost.pipelineHits||0)+1;
   const ref=recent.get(key);
   recent.delete(key);
   recent.set(key,ref);
   return cached;
  }
  if(key)cost.pipelineMisses=(cost.pipelineMisses||0)+1;
  const id=++compiling;
  // These milestones bracket the real native compiler, including when a worker is terminated inside it.
  if(id<=5||id%10===0)log("compile begin "+id+" deferred="+deferred+" compiled="+compiled);
  if(trace)log("native begin "+id+" "+signature(desc)+" native="+nativeCreated+" logical="+logicalCreated+" retained="+nativeCache.size);
  const before=globalThis.performance?.now()??0;
  const p=buildNative(desc,pipelineCreate);compiled++;
  const elapsed=(globalThis.performance?.now()??0)-before;
  if(key){
   recent.delete(key);
   recent.set(key,new WeakRef(p));
   if(recent.size>128)recent.delete(recent.keys().next().value);
  }
  lastCompileAt=before+elapsed;
  lastCompileFrame=typeof pcPresenter==="undefined"?0:pcPresenter?.stats?.presented||0;
  cost.count++;cost.createMs+=elapsed;
  cost.maxCreateMs=Math.max(cost.maxCreateMs,Math.round(elapsed));
  if(trace)log("native end "+id+" "+signature(desc)+" native="+nativeCreated+" logical="+logicalCreated+" retained="+nativeCache.size);
  if(id<=5||id%10===0)log("compile end "+id+" deferred="+deferred+" compiled="+compiled);
  return p;
 }
 wrap(device,"createRenderPipeline",function(orig,[desc]){return remember(buildNative(desc,d=>orig.call(this,d)),desc);});
 wrap(device,"createRenderPipelineAsync",function(orig,[desc]){
  // Explicit layouts let the pass resolve a depth-only pipeline at its first draw.
  // Keep the fragment shader intact for discard and depth writes.
  if(Module.pcQueueGuard && lazy && !serial && desc.layout && desc.layout!=="auto" &&
     desc.depthStencil && desc.fragment?.targets?.length===0){
   deferred++;
   if(trace)log("depth deferred "+signature(desc));
   return paced?pace().then(()=>remember({},desc,true)):Promise.resolve(remember({},desc,true));
  }
  const make=()=>{if(canDefer(desc)){deferred++;return remember({},desc,true);}
   if(marker){
    Atomics.add(marker,9,1);
    Atomics.store(marker,4,Date.now()|0);
   }
   const finish=()=>{
    if(marker){
     Atomics.store(marker,5,Date.now()|0);
     Atomics.sub(marker,9,1);
    }
   };
   try{return orig.call(this,nativeDesc(desc)).then(p=>remember(p,desc)).finally(finish);}
   catch(error){finish();throw error;}};
  if(serial){
   // Serialize completion, not only request initiation. Yield after each actual
   // asynchronous native pipeline. No fence waits, no skipped draw calls.
   const n=++nativeRequests;
   const job=nativeTail.then(async()=>{
    if(n<=3||n%25===0)log("serial compile begin "+n);
    await drain();
    const before=performance.now();
    const result=await make();
    nativeCompleted++;
    nativeElapsedMs+=performance.now()-before;
    const pauseMs=Module.pcRaceLoadSerial && nativeCompleted%4===0 ? 48 : 8;
    if(pauseMs===48)cost.serialBatchPauses=(cost.serialBatchPauses||0)+1;
    await new Promise(r=>setTimeout(r,pauseMs));
    if(n<=3||n%25===0)log("serial compile end "+n);
    return result;
   });
   nativeTail=job.catch(()=>{});return job;
  }
  return paced?pace().then(drain).then(make):Module.pcBurstGuard?drain().then(make):Promise.resolve(make());
 });
 function shaderVariant(mod,map,key){
  const info=modules.get(mod);if(!info)return mod;
  key=[...map].filter(([k])=>info.keys.has(k)).sort((a,b)=>a[0].localeCompare(b[0])).map(x=>x.join("=")).join(",");
  if(!key)return mod;
  if(info.variants.has(key))return info.variants.get(key);
  // Persist the exact WGSL variant used by this pipeline, never Metal binaries.
  const store=typeof pcShaderStore==="undefined"?null:pcShaderStore;
  const base=sourceOf(info);
  const input=store && info.codeLen<200000 ? new TextEncoder().encode("swizzle1:"+key+"\\n"+base):null;
  const reuse=input && store.find(input,3);
  const code=reuse?new TextDecoder().decode(reuse):pcRewriteSwizzle(base,map);
  if(reuse)cost.variantHits=(cost.variantHits||0)+1;
  if(!reuse && input && code!==base && pcShaderStore)store.save(input,3,new TextEncoder().encode(code));
  if(code===base)return mod;
  const variant=makeShader({...info.desc,code});
  variantChars+=code.length;variantCount++;
  if(info.variants.size>=8)info.variants.delete(info.variants.keys().next().value);
  info.variants.set(key,variant);rewrites++;
  return variant;
 }
 function tagPass(pass){
  // Hot path: every draw of the game goes through here. Keep it allocation free.
  const rawSetPipeline=pass.setPipeline,rawSetBindGroup=pass.setBindGroup;
  const rawDraw=pass.draw,rawDrawIndexed=pass.drawIndexed,rawDrawIndirect=pass.drawIndirect,rawDrawIndexedIndirect=pass.drawIndexedIndirect;
  let current=null,active=null,dirty=true;
  const bgKey=new Array(8);
  pass.setPipeline=function(p){current=p;dirty=true;const m=pipelines.get(p);if(m&&m.defer)return;if(active===p)return;active=p;return rawSetPipeline.call(pass,p);};
  pass.setBindGroup=function(g,bg){if(g<8){const key=groups.get(bg);if(key!==bgKey[g]){bgKey[g]=key;dirty=true;}}if(arguments.length<=2)return rawSetBindGroup.call(pass,g,bg);return rawSetBindGroup.apply(pass,arguments);};
  function before(){
   if(!dirty||!current)return;dirty=false;
   const meta=pipelines.get(current);if(!meta)return;
   if(!meta.defer&&meta.keys.size===0){if(active!==current){rawSetPipeline.call(pass,current);active=current;}return;}
   let n=0;const keys=[],sws=[];
   for(let g=0;g<8;g++){const list=bgKey[g];if(!list)continue;for(let k=0;k<list.length;k++){const key=g+":"+list[k][0];if(meta.keys.has(key)){keys[n]=key;sws[n]=list[k][1];n++;}}}
   if(!n&&!meta.defer){if(active!==current){rawSetPipeline.call(pass,current);active=current;}return;}
   // insertion sort by key string
   for(let a=1;a<n;a++){const k=keys[a],v=sws[a];let b=a-1;while(b>=0&&keys[b]>k){keys[b+1]=keys[b];sws[b+1]=sws[b];b--;}keys[b+1]=k;sws[b+1]=v;}
   let key="";for(let a=0;a<n;a++)key+=(a?",":"")+keys[a]+"="+sws[a];
   let desired=meta.variants.get(key);
   if(desired===undefined){
    const mapping=new Map();for(let a=0;a<n;a++)mapping.set(keys[a],sws[a]);
    const d=meta.desc,vs=shaderVariant(d.vertex.module,mapping,key),fs=d.fragment?shaderVariant(d.fragment.module,mapping,key):null;
    const changed=vs!==d.vertex.module||(d.fragment&&fs!==d.fragment.module);
    if(changed||meta.defer){
     const actual={...d,vertex:{...d.vertex,module:vs},fragment:d.fragment?{...d.fragment,module:fs}:undefined};
     desired=lazy?compile(actual):buildNative(actual,pipelineCreate);
     if(changed){variants++;
      if(variants<=3||variants-lastReport>=50){lastReport=variants;log("variants="+variants+" shaders="+rewrites);}
     }
    }else desired=current;
    if(meta.variants.size>=8)meta.variants.delete(meta.variants.keys().next().value);
    meta.variants.set(key,desired);
   }
   if(desired!==active){rawSetPipeline.call(pass,desired);active=desired;}
  }
  if(rawDraw)pass.draw=function(a,b,c,d){before();return rawDraw.call(pass,a,b,c,d);};
  if(rawDrawIndexed)pass.drawIndexed=function(a,b,c,d,e){before();return rawDrawIndexed.call(pass,a,b,c,d,e);};
  if(rawDrawIndirect)pass.drawIndirect=function(a,b){before();return rawDrawIndirect.call(pass,a,b);};
  if(rawDrawIndexedIndirect)pass.drawIndexedIndirect=function(a,b){before();return rawDrawIndexedIndirect.call(pass,a,b);};
  return pass;
 }
 wrap(device,"createCommandEncoder",function(orig,args){const enc=orig.apply(this,args);wrap(enc,"beginRenderPass",function(f,a){return tagPass(f.apply(this,a));});return enc;});
 device.pcSwizzleDiag=()=>{let liveShaders=0,liveChars=0,objects=0,liveBuffers=0,liveBufferBytes=0;try{const j=typeof WebGPU!=="undefined"&&WebGPU?.Internals?.jsObjects;if(j)for(const k of Object.keys(j)){const o=j[k];if(o==null)continue;objects++;const info=modules.get(o);if(info){liveShaders++;liveChars+=info.desc.code.length||0;}if(o.constructor?.name==="GPUBuffer"&&typeof o.size==="number"){liveBuffers++;liveBufferBytes+=o.size;}}}catch{}return {shaders:logicalCreated,native:nativeCache.size,nativeCreated,nativeEvictions,variants:rewrites,variantCount,variantChars,codeChars,pipelines:pipelineCount,nativeHits, liveShaders,liveChars,objects,liveBuffers,liveBufferBytes,packRaw,packSaved};};
 log("installed (native feature not requested)");
}

/* pc-attachment-fix.js */
// WebKit #329399: avoid long-lived view tracking for equivalent color attachments.
function pcInstallAttachmentFix(device){
 const eligible=new WeakMap(),sampled=new WeakMap();
 const bindFix=!!Module.pcBindingFix,viewless=!!Module.pcViewless&&bindFix;
 let bindMode=false,bind3D=false,bindCount=0,avoided=0,materialized=0;
 const virtual=new WeakMap();
 function real(v){const x=virtual.get(v);if(!x)return v;if(!x.real){x.real=x.make();materialized++;}return x.real;}
 function note(){if(avoided===1||avoided%256===0)log("native views avoided="+avoided+" fallback="+materialized);}
 let mode="unknown",count=0;
 const log=msg=>Module["print"]?.("[PCGPU] attachment shorthand "+msg);
 function wrap(obj,name,fn){const orig=obj[name];if(typeof orig!=="function")return;Object.defineProperty(obj,name,{configurable:true,writable:true,value:function(...args){return fn.call(this,orig,args)}});}
 function tag(tex){
  wrap(tex,"createView",function(orig,[d]){
   const dim=tex.dimension;
   const whole=(dim==="2d"&&tex.depthOrArrayLayers===1||dim==="3d"&&viewless)&&tex.mipLevelCount===1&&
    (!d||((!d.dimension||d.dimension===dim)&&(!d.format||d.format===tex.format)&&
    (d.baseMipLevel??0)===0&&(d.mipLevelCount??1)===1&&(d.baseArrayLayer??0)===0&&(d.arrayLayerCount??1)===1&&
    (!d.aspect||d.aspect==="all")&&(!d.swizzle||d.swizzle==="rgba")&&(!d.usage||d.usage===tex.usage)));
   const color=whole&&dim==="2d"&&(tex.usage&16)&&!/depth|stencil/.test(tex.format);
   const bind=whole&&bindFix&&(tex.usage&4)&&!(tex.usage&8)&&!/depth|stencil/.test(tex.format)&&(dim==="2d"||bind3D);
   // The logical view is a unique handle. Native view creation is delayed until
   // an operation actually needs it; unsupported or non-equivalent uses keep the original path.
   let v;
   if(viewless&&((color&&mode==="supported")||(bind&&bindMode))){
    v={};virtual.set(v,{make:()=>orig.call(this,d),real:null});avoided++;note();
   }else v=orig.call(this,d);
   if(color)eligible.set(v,tex);
   if(bind)sampled.set(v,tex);
   return v;
  });return tex;
 }
 wrap(device,"createTexture",function(orig,args){return tag(orig.apply(this,args));});
 // Feature probe is completed before the first game pass; validation failures
 // are scoped to the probe and do not poison a real game command encoder.
 const rawCreate=device.createCommandEncoder.bind(device);
 const test=device.createTexture({size:[1,1,1],format:"rgba8unorm",usage:16});
 device.pushErrorScope("validation");
 let probeOK=true;
 try{const enc=rawCreate();const pass=enc.beginRenderPass({colorAttachments:[{view:test,loadOp:"clear",storeOp:"discard",clearValue:[0,0,0,0]}]});pass.end();enc.finish();}catch{probeOK=false;}
 device.popErrorScope().then(error=>{mode=probeOK&&!error?"supported":"fallback";log(mode);},()=>{mode="fallback";log(mode);}).finally(()=>test.destroy());
 if(bindFix){
  const t=device.createTexture({size:[1,1,1],format:"rgba8unorm",usage:4});
  device.pushErrorScope("validation");let ok=true;
  try{const layout=device.createBindGroupLayout({entries:[{binding:0,visibility:2,texture:{sampleType:"float",viewDimension:"2d"}}]});device.createBindGroup({layout,entries:[{binding:0,resource:t}]});}catch{ok=false;}
  device.popErrorScope().then(e=>{bindMode=ok&&!e;log("binding supported="+bindMode);},()=>{log("binding supported=false");}).finally(()=>t.destroy());
  if(viewless){
   const t3=device.createTexture({size:[2,2,2],dimension:"3d",format:"rg11b10ufloat",usage:4});
   device.pushErrorScope("validation");let ok3=true;
   try{const l3=device.createBindGroupLayout({entries:[{binding:0,visibility:2,texture:{sampleType:"float",viewDimension:"3d"}}]});device.createBindGroup({layout:l3,entries:[{binding:0,resource:t3}]});}catch{ok3=false;}
   device.popErrorScope().then(e=>{bind3D=ok3&&!e;log("binding 3d supported="+bind3D);},()=>{log("binding 3d supported=false");}).finally(()=>t3.destroy());
  }
  wrap(device,"createBindGroup",function(orig,[d]){
   if(!bindMode&&!viewless)return orig.call(this,d);
   let n=0;const entries=Array.from(d.entries,e=>{const t=bindMode?sampled.get(e.resource):null;if(!t){const r=real(e.resource);return r===e.resource?e:{...e,resource:r};}n++;return {...e,resource:t};});
   const result=orig.call(this,n||viewless?{...d,entries}:d);bindCount+=n;
   if(n&&(bindCount===n||Math.floor(bindCount/1000)!==Math.floor((bindCount-n)/1000)))log("binding converted="+bindCount);
   return result;
  });
 }
 wrap(device,"createCommandEncoder",function(orig,args){
  const enc=orig.apply(this,args);
  wrap(enc,"beginRenderPass",function(f,[d]){
   if(!d||(!viewless&&(mode!=="supported"||!d.colorAttachments)))return f.call(this,d);
   let changed=0;
   const at=Array.from(d.colorAttachments||[],a=>{
    if(!a)return a;
    const t=mode==="supported"&&a.depthSlice===undefined?eligible.get(a.view):null;
    const v=t||real(a.view),res=real(a.resolveTarget);
    if(v===a.view&&res===a.resolveTarget)return a;
    changed++;return {...a,view:v,resolveTarget:res};
   });
   let depth=d.depthStencilAttachment;
   if(depth&&virtual.has(depth.view))depth={...depth,view:real(depth.view)};
   if(!changed&&depth===d.depthStencilAttachment)return f.call(this,d);
   const result=f.call(this,{...d,colorAttachments:at,depthStencilAttachment:depth});count+=changed;
   if(count===1||Math.floor(count/1000)!==Math.floor((count-changed)/1000))log("converted="+count);
   return result;
  });return enc;
 });
}

/* pc-race-transfer.js */
// Only Cemu's private stagingTmp handles can take this route. A CPU write
// snapshots its bytes immediately. GPU-only copies remain encoder ordered.
function pcRaceTransfer(device, report, observe = null, reduce = false) {
  let serial=0;
  function mark(phase,bytes,part=0){
    if(observe)observe({serial:++serial,phase,bytes,part});
  }
  const unit = 16 * 1024 * 1024, side = 2048;
  const q = device.queue, states = new WeakMap(), fresh = new WeakSet();
  const stats = {direct:0, depth:0, avoided:0, fallback:0};
  const mem = {pending:0,peak:0,live:0,total:0};
  device.pcTransferDiag = () => ({...stats,snapPending:mem.pending,snapPeak:mem.peak,snapLive:mem.live,snapTotal:mem.total});
  function drop(s){if(s.bytes){mem.pending-=s.bytes.byteLength;mem.live--;}s.bytes=null;}
  const alloc = device.createBuffer.bind(device), write = q.writeBuffer.bind(q);
  const makeTexture = device.createTexture.bind(device);
  const makeEncoder = device.createCommandEncoder.bind(device);
  // Match the four surfaces in the recorded race, not other square textures.
  // The guest retains logical dimensions. Only the host images are reduced.
  const scaled=new WeakSet(), views=new WeakSet();
  const group=['depth32float:23','r32float:6','rg32float:23','r32float:23'];
  let atlas=false, active=false, lastUpload=null;
  const target=side/2;
  function shrink(bytes,pixelBytes,pitch=side*pixelBytes,offset=0) {
    const src=new Uint32Array(bytes.buffer,bytes.byteOffset+offset,
      (bytes.byteLength-offset)>>>2);
    const words=pixelBytes/4, out=new Uint32Array(target*target*words);
    for(let y=0,k=0;y<target;y++) {
      let i=(2*y+1)*(pitch/4)+words;
      for(let x=0;x<target;x++,i+=2*words) {
        out[k++]=src[i];
        if(words===2)out[k++]=src[i+1];
      }
    }
    return new Uint8Array(out.buffer);
  }
  if(reduce) {
    Object.assign(stats,{scaled:0,logical:0,physical:0,hostUploads:0,passes:0});
    const upload=q.writeTexture.bind(q);
    q.writeTexture=(dst,data,layout,size)=>{
      if(scaled.has(dst.texture)&&full(dst,size)) {
        const bpp=dst.texture.format==='rg32float'?8:4;
        const bytes=shrink(data,bpp,layout.bytesPerRow,layout.offset);
        stats.hostUploads+=bytes.length;
        upload(dst,bytes,{bytesPerRow:target*bpp,rowsPerImage:target},[target,target,1]);
        report({...stats});return;
      }
      return upload(dst,data,layout,size);
    };
  }
  let pipeline;
  const full = (v, size) => {
    const o=v.origin || {}, t=v.texture;
    return !v.mipLevel && !(o.x??o[0]) && !(o.y??o[1]) && !(o.z??o[2]) &&
      (scaled.has(t)||(t.width===side && t.height===side)) && t.depthOrArrayLayers===1 &&
      t.mipLevelCount===1 && t.sampleCount===1 && t.dimension==='2d' &&
      (size.width??size[0])===side && (size.height??size[1])===side &&
      (size.depthOrArrayLayers??size[2]??1)===1;
  };
  function real(s) {
    if(s.forTexture)throw new Error("Race surface staging mismatch");
    if (!s.native) {
      s.native=alloc(s.desc);
      if(s.bytes) write(s.native,0,s.bytes);
      drop(s);
      stats.fallback++;
    }
    return s.native;
  }
  device.createTexture = d => {
    const sz=d.size, w=sz?.width??sz?.[0], h=sz?.height??sz?.[1];
    if(reduce && d.format==='bc1-rgba-unorm' && ((h===4096 && (w===4076||w===4092)) || (h===2048 && (w===2036||w===2044)) || (h===1024 && (w===1016||w===1020))))atlas=true;
    const candidate=reduce && atlas && w===side && h===side &&
      (sz.depthOrArrayLayers??sz[2]??1)===1 && (d.mipLevelCount??1)===1 &&
      (d.sampleCount??1)===1 && (d.dimension??'2d')==='2d';
    if(candidate && d.format==='depth32float' && d.usage===23)active=true;
    if(candidate && active && group.includes(d.format+':'+d.usage)){
      const t=makeTexture({...d,size:[target,target,1]});
      scaled.add(t);
      if(d.usage===23 && d.format!=='depth32float'){fresh.add(t);lastUpload=t;}
      const view=t.createView.bind(t);
      t.createView=(...args)=>{const v=view(...args);views.add(v);fresh.delete(t);return v};
      const cost=d.format==='rg32float'?2*unit:unit;
      stats.logical+=cost;stats.physical+=cost/4;stats.scaled++;
      report({...stats});
      return t;
    }
    const t=makeTexture(d);
    if(t.width===side && t.height===side && ['rg32float','r32float'].includes(t.format)) {
      fresh.add(t);
      const view=t.createView.bind(t);
      t.createView=(...args)=>{fresh.delete(t);return view(...args)};
    }
    return t;
  };
  device.createBuffer = d => {
    if (d.label!=='stagingTmp' || d.usage!==12 || d.mappedAtCreation ||
        (d.size!==unit && d.size!==2*unit)) return alloc(d);
    mark('staging',d.size);
    const s={desc:{...d}};
    const handle={size:d.size,usage:d.usage,label:d.label,destroy(){drop(s);s.native?.destroy();}};
    states.set(handle,s);
    return handle;
  };
  q.writeBuffer = (b,off,data,start=0,n) => {
    const s=states.get(b);
    if(!s)return write(b,off,data,start,n);
    if(!s.native && !off && !start && data.BYTES_PER_ELEMENT===1 &&
       (n??data.byteLength)===b.size && data.byteLength===b.size) {
      mark('snapshot.begin',b.size);
      if(lastUpload && fresh.has(lastUpload) && b.size===(lastUpload.format==='rg32float'?2*unit:unit)){
        s.forTexture=lastUpload;lastUpload=null;
        s.bytes=shrink(data,b.size/(side*side));
      }else s.bytes=new Uint8Array(data);
      mem.pending+=s.bytes.byteLength;mem.total+=s.bytes.byteLength;mem.live++;
      if(mem.pending>mem.peak)mem.peak=mem.pending;
      mark('snapshot.end',b.size);
      return;
    }
    return write(real(s),off,data,start,n);
  };
  function depthCopy(enc,src,dst) {
    if(!pipeline) {
      const module=device.createShaderModule({code:`
        @group(0) @binding(0) var src:texture_depth_2d;
        @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
          return vec4f(f32((i<<1u)&2u)*2.-1.,f32(i&2u)*2.-1.,0.,1.);
        }
        @fragment fn fs(@builtin(position)p:vec4f)->@location(0) f32 {
          return textureLoad(src,vec2i(p.xy),0);
        }`});
      pipeline=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
        fragment:{module,entryPoint:'fs',targets:[{format:'r32float'}]}});
    }
    const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
      entries:[{binding:0,resource:src.createView({aspect:'depth-only'})}]});
    const pass=enc.beginRenderPass({colorAttachments:[{view:dst.createView(),loadOp:'clear',storeOp:'store'}]});
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.draw(3);pass.end();
  }
  function safeRead(read,src,layout,size){
    const t=src&&src.texture;
    if(!t||!size)return read(src,layout,size);
    const mip=src.mipLevel||0;
    const bw=Math.max(1,(t.width||0)>>mip), bh=Math.max(1,(t.height||0)>>mip), bd=t.depthOrArrayLayers||1;
    const o=src.origin||{}, ox=o.x??o[0]??0, oy=o.y??o[1]??0, oz=o.z??o[2]??0;
    const sw=size.width??size[0]??0, sh=size.height??size[1]??0, sd=size.depthOrArrayLayers??size[2]??1;
    if(sw+ox<=bw&&sh+oy<=bh&&sd+oz<=bd)return read(src,layout,size);
    const nw=Math.max(0,Math.min(sw,bw-ox)), nh=Math.max(0,Math.min(sh,bh-oy)), nd=Math.max(0,Math.min(sd,bd-oz));
    stats.readClamped=(stats.readClamped||0)+1;
    if(!stats.readClamp)stats.readClamp={fmt:String(t.format||''),tex:[t.width,t.height,bd],mip,origin:[ox,oy,oz],size:[sw,sh,sd],clamped:[nw,nh,nd],bpr:layout&&layout.bytesPerRow||null};
    report({...stats});
    if(!nw||!nh||!nd)return;
    const cs=Array.isArray(size)?[nw,nh,nd]:{...size,width:nw,height:nh,depthOrArrayLayers:nd};
    return read(src,layout,cs);
  }
  device.createCommandEncoder = (...args) => {
    const enc=makeEncoder(...args);
    const read=enc.copyTextureToBuffer.bind(enc),copy=enc.copyBufferToTexture.bind(enc);
    let pending;
    function flush(){
      if(!pending)return;
      const {src,layout,size,s}=pending;
      pending=null;
      safeRead(read,src,{...layout,buffer:real(s)},size);
    }
    for(const k of ['finish','beginRenderPass','beginComputePass','copyTextureToTexture','copyBufferToBuffer','clearBuffer']){
      const orig=enc[k].bind(enc);
      enc[k]=(...a)=>{flush();if(k==="copyTextureToTexture")fresh.delete(a[1].texture);return orig(...a)};
    }
    if(reduce){
      const begin=enc.beginRenderPass.bind(enc);
      enc.beginRenderPass=d=>{
        const attachments=[...d.colorAttachments,d.depthStencilAttachment].filter(Boolean);
        const match=a=>views.has(a.view)||scaled.has(a.view);
        if(!attachments.some(match))return begin(d);
        if(!attachments.every(match))throw new Error("Mixed race surface dimensions");
        const pass=begin(d),viewport=pass.setViewport.bind(pass),scissor=pass.setScissorRect.bind(pass);
        stats.passes++;
        pass.setViewport=(x,y,w,h,z0,z1)=>viewport(x/2,y/2,w/2,h/2,z0,z1);
        pass.setScissorRect=(x,y,w,h)=>{
          const left=Math.floor(x/2),top=Math.floor(y/2);
          return scissor(left,top,w?Math.ceil((x+w)/2)-left:0,h?Math.ceil((y+h)/2)-top:0);
        };
        return pass;
      };
    }
    enc.copyTextureToBuffer=(src,layout,size)=>{
      flush();
      const s=states.get(layout.buffer);
      if(!s)return safeRead(read,src,layout,size);
      if(!s.native && !s.bytes && s.desc.size===unit && !layout.offset &&
         layout.bytesPerRow===8192 && full(src,size) &&
         src.texture.format==='depth32float' && (src.texture.usage&4)){
        pending={src,layout,size,s};return;
      }
      return safeRead(read,src,{...layout,buffer:real(s)},size);
    };
    enc.copyBufferToTexture=(layout,dst,size)=>{
      const s=states.get(layout.buffer), t=dst.texture;
      const unused=fresh.delete(t);
      if(pending && pending.s===s && !layout.offset && layout.bytesPerRow===8192 &&
         full(dst,size) && t.format==='r32float' && (t.usage&16)){
        const source=pending.src.texture;
        pending=null;
        mark('depth.begin',unit);
        depthCopy(enc,source,t);
        mark('depth.encoded',unit);
        stats.depth++;stats.avoided+=unit;report({...stats});return;
      }
      flush();
      if(!s)return copy(layout,dst,size);
      if(s.forTexture && s.forTexture===t && unused && !layout.offset && full(dst,size)
         && layout.bytesPerRow===s.desc.size/side) {
        const pitch=layout.bytesPerRow/2, rows=1048576/pitch;
        for(let y=0;y<target;y+=rows){
          mark('stripe.begin',s.desc.size,1+y/rows);
          q.writeTexture({...dst,origin:[0,y,0]},s.bytes.subarray(y*pitch,(y+rows)*pitch),
            {bytesPerRow:pitch,rowsPerImage:rows},[target,rows,1]);
          stats.hostUploads+=rows*pitch;
          mark('stripe.returned',s.desc.size,1+y/rows);
        }
        drop(s);s.forTexture=null;stats.direct++;stats.avoided+=s.desc.size;report({...stats});return;
      }
      if(unused && s.bytes && !layout.offset && full(dst,size) &&
         layout.bytesPerRow===s.desc.size/side && (t.usage&2) &&
         t.format===(s.desc.size===unit?'r32float':'rg32float')){
        // Bound each upload to 1 MiB. The destination has never been exposed as a view.
        const pitch=layout.bytesPerRow, rows=1048576/pitch;
        for(let y=0;y<side;y+=rows) {
          mark('stripe.begin',s.desc.size,1+y/rows);
          q.writeTexture({...dst,origin:[0,y,0]},s.bytes.subarray(y*pitch,(y+rows)*pitch),
            {bytesPerRow:pitch,rowsPerImage:rows},[side,rows,1]);
          mark('stripe.returned',s.desc.size,1+y/rows);
        }
        drop(s);stats.direct++;stats.avoided+=s.desc.size;report({...stats});return;
      }
      return copy({...layout,buffer:real(s)},dst,size);
    };
    return enc;
  };
}

/* pc-tex-pool.js */
// Pool short-lived small rg11b10ufloat cubemap-growth textures (<=32x32, z<=5, usage=23)
// across GPU submits so iOS Metal does not allocate/destroy 2,400+ render-target textures during slow fences,
// then auto-drain idle pooled Metal render targets back down to idleKeep once the burst finishes.
function pcInstallTexPool(device, report = null, { maxPerKey = 64, maxTotal = 256, maxBytes = 3 * 1024 * 1024, idleKeep = 2, idleMs = 150 } = {}) {
  const makeTexture = device.createTexture.bind(device);
  const q = device.queue;
  const origSubmit = q.submit.bind(q);
  const free = new Map();
  const live = new WeakSet();
  let retiring = [];
  let flushScheduled = false;
  let idleTimer = null;
  let disabled = false;
  let totalHeld = 0;
  let heldBytes = 0;
  const stats = { hits: 0, misses: 0, pooled: 0, evicted: 0, trimmed: 0, peakHeld: 0 };

  function matchInfo(d) {
    if (!d || d.format !== "rg11b10ufloat" || d.usage !== 23) return null;
    if ((d.dimension ?? "2d") !== "2d" || (d.mipLevelCount ?? 1) !== 1 || (d.sampleCount ?? 1) !== 1) return null;
    const sz = d.size;
    if (!sz) return null;
    const w = sz.width ?? sz[0] ?? 0;
    const h = sz.height ?? sz[1] ?? 0;
    const z = sz.depthOrArrayLayers ?? sz[2] ?? 1;
    if (w < 1 || w > 32 || h < 1 || h > 32 || z < 1 || z > 5) return null;
    if (w <= 8 && h <= 8) return null; // Never recycle 8x8 rg11b10ufloat 3D-LUT slice render targets!
    return { key: `${w}x${h}x${z}`, bytes: w * h * z * 4 };
  }

  function isLargeTrackAlloc(d) {
    if (!d || !d.size) return false;
    const w = d.size.width ?? d.size[0] ?? 0;
    const h = d.size.height ?? d.size[1] ?? 0;
    return w * h >= 512 * 512;
  }

  function scheduleIdleTrim() {
    if (disabled || idleMs <= 0) return;
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
    if (stats.pooled > idleKeep) {
      idleTimer = setTimeout(trimIdle, idleMs);
    }
  }

  function trimIdle() {
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
    if (disabled || stats.pooled <= idleKeep) return;
    let freed = 0;
    // Drain largest key buckets first down to idleKeep so Metal frees page-aligned RT allocations
    // before peak race track loading and shader compilation.
    while (stats.pooled > idleKeep) {
      let bestList = null;
      for (const list of free.values()) {
        if (list.length && (!bestList || list.length > bestList.length)) bestList = list;
      }
      if (!bestList) break;
      const item = bestList.pop();
      totalHeld = Math.max(0, totalHeld - 1);
      heldBytes = Math.max(0, heldBytes - item.bytes);
      stats.pooled = Math.max(0, stats.pooled - 1);
      stats.trimmed++;
      freed++;
      try { item.origDestroy(); } catch {}
    }
    if (freed && report) report({ ...stats });
  }

  function destroyAll() {
    disabled = true;
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
    for (const item of retiring) {
      try { item.origDestroy(); } catch {}
    }
    retiring = [];
    for (const list of free.values()) {
      for (const item of list) {
        try { item.origDestroy(); } catch {}
      }
    }
    free.clear();
    totalHeld = 0;
    heldBytes = 0;
    stats.pooled = 0;
  }

  function recycleBatch(batch) {
    if (disabled) {
      for (const item of batch) {
        try { item.origDestroy(); } catch {}
      }
      return;
    }
    for (const item of batch) {
      let list = free.get(item.key);
      if (!list) { list = []; free.set(item.key, list); }
      if (list.length >= maxPerKey) {
        totalHeld--;
        heldBytes = Math.max(0, heldBytes - item.bytes);
        stats.evicted++;
        try { item.origDestroy(); } catch {}
      } else {
        list.push(item);
        stats.pooled++;
      }
    }
    scheduleIdleTrim();
    if (report) report({ ...stats });
  }

  function flushRetiring() {
    flushScheduled = false;
    if (disabled || !retiring.length) return;
    const batch = retiring;
    retiring = [];
    q.onSubmittedWorkDone().then(() => {
      recycleBatch(batch);
      if (retiring.length && !flushScheduled) scheduleFlush();
    }, () => {
      for (const item of batch) {
        try { item.origDestroy(); } catch {}
      }
      destroyAll();
    });
  }

  function scheduleFlush() {
    if (disabled || flushScheduled || !retiring.length) return;
    flushScheduled = true;
    q.onSubmittedWorkDone().then(() => {
      flushScheduled = false;
      if (disabled || !retiring.length) return;
      const batch = retiring;
      retiring = [];
      recycleBatch(batch);
    }, () => {
      flushScheduled = false;
      destroyAll();
    });
  }

  // Only recycle textures after the submit that may still reference them has completed on the GPU.
  q.submit = commandBuffers => {
    const res = origSubmit(commandBuffers);
    if (!disabled && retiring.length) flushRetiring();
    return res;
  };

  device.createTexture = d => {
    const info = disabled ? null : matchInfo(d);
    if (info) {
      const list = free.get(info.key);
      if (list && list.length) {
        const item = list.pop();
        totalHeld--;
        heldBytes = Math.max(0, heldBytes - item.bytes);
        stats.pooled--;
        stats.hits++;
        live.add(item.tex);
        scheduleIdleTrim();
        if (report && (stats.hits <= 5 || stats.hits % 64 === 0)) report({ ...stats });
        return item.tex;
      }
    } else if (stats.pooled > idleKeep && isLargeTrackAlloc(d)) {
      // Deterministic drain: as soon as large track/surface allocation starts, free idle cubemap RTs immediately!
      trimIdle();
    }
    const tex = makeTexture(d);
    if (!info) return tex;
    stats.misses++;
    live.add(tex);
    scheduleIdleTrim();
    const origDestroy = tex.destroy.bind(tex);
    tex.destroy = () => {
      if (!live.has(tex)) return;
      live.delete(tex);
      const list = free.get(info.key);
      if (disabled || totalHeld >= maxTotal || heldBytes + info.bytes > maxBytes || (list && list.length >= maxPerKey)) {
        stats.evicted++;
        origDestroy();
        return;
      }
      totalHeld++;
      heldBytes += info.bytes;
      if (totalHeld > stats.peakHeld) stats.peakHeld = totalHeld;
      retiring.push({ tex, key: info.key, bytes: info.bytes, origDestroy });
      if (!flushScheduled) scheduleFlush();
    };
    return tex;
  };

  return { stats: () => ({ ...stats }), trimIdle, destroyAll };
}

/* pc-mip-drop.js */
// Safely reduce live GPU texture VRAM on iOS Safari/Metal across ALL Wii U games:
// 1. Mipmapped non-RT 2D BC1-BC7 textures: drop top 1-4 mips (V52.3/V54.2 proven curve, 64px floor,
//    protecting <=128px BC4/BC5 eye/smoke/decal maps and NEVER touching RGBA8 UI/fonts or render targets).
// 2. Giant 1-mip non-RT 2D BC1-BC7 textures >4 MiB (e.g., 4092x4096 / 4076x4096 atlases uploaded via
//    Cemu's one-shot stagingTmp): halve width & height (75% less VRAM) and block-subsample during upload,
//    avoiding both the 8+ MiB native staging buffer and 75% of the live texture footprint.
function pcInstallMipDrop(device, report = null) {
  const makeTexture = device.createTexture.bind(device);
  const makeBuffer = device.createBuffer.bind(device);
  const makeEncoder = device.createCommandEncoder.bind(device);
  const q = device.queue;
  const origWriteTexture = q.writeTexture.bind(q);
  const origWriteBuffer = q.writeBuffer.bind(q);
  const dropped = new WeakMap();
  const halved = new WeakMap();
  const staging = new WeakMap();
  let stagingLive = 0;
  device.pcMipDropDiag = () => ({...stats, stagingLive});
  const RACE_UNIT = 16 * 1024 * 1024;
  const ONE_SHOT_MIN = 4 * 1024 * 1024;
  const stats = {
    count: 0, liveCount: 0, skippedUploads: 0, savedBytes: 0, liveSavedBytes: 0,
    halvedCount: 0, halvedUploads: 0, halvedSavedBytes: 0
  };

  function oversize(dst, size, layout) {
    const t = dst && dst.texture;
    if (!t || !size) return false;
    const sw = size.width ?? size[0] ?? 0, sh = size.height ?? size[1] ?? 0, sd = size.depthOrArrayLayers ?? size[2] ?? 1;
    const mip = dst.mipLevel || 0;
    const fmt = String(t.format || "");
    const isBC = /^bc/.test(fmt);
    const align = v => isBC ? Math.max(4, Math.ceil(v / 4) * 4) : Math.max(1, v);
    const tw = align((t.width || 0) >> mip), th = align((t.height || 0) >> mip);
    const td = t.depthOrArrayLayers || 1;
    const o = dst.origin || {};
    const ox = o.x ?? o[0] ?? 0, oy = o.y ?? o[1] ?? 0, oz = o.z ?? o[2] ?? 0;
    if (sw + ox <= tw && sh + oy <= th && sd + oz <= td) return false;
    stats.oversizeCount = (stats.oversizeCount || 0) + 1;
    if (!stats.oversize) stats.oversize = {
      fmt: String(t.format || ""), dim: t.dimension || "2d", tex: [t.width, t.height, td], mip,
      origin: [ox, oy, oz], size: [sw, sh, sd], bpr: layout && layout.bytesPerRow || null
    };
    if (report) report({ ...stats });
    return true;
  }

  function texBytes(w, h, z, fmt, mips) {
    let block = 1, bpp = 4;
    if (/^bc[14]/.test(fmt)) { block = 4; bpp = 8; }
    else if (/^bc/.test(fmt)) { block = 4; bpp = 16; }
    else if (/^rgba16|^rg32/.test(fmt)) { bpp = 8; }
    else if (/^rgba32/.test(fmt)) { bpp = 16; }
    else if (/^r8/.test(fmt)) { bpp = 1; }
    else if (/^rg8|^r16|^depth16/.test(fmt)) { bpp = 2; }
    let tot = 0;
    for (let i = 0; i < mips; i++) {
      const mw = Math.max(1, w >> i), mh = Math.max(1, h >> i);
      tot += Math.ceil(mw / block) * Math.ceil(mh / block) * z * bpp;
    }
    return tot;
  }

  function materialize(st) {
    if (!st.native) {
      st.native = makeBuffer(st.desc);
      if (st.bytes) origWriteBuffer(st.native, 0, st.bytes);
    }
    return st.native;
  }

  function subsampleBC(srcBytes, srcOffset, srcBytesPerRow, srcBw, srcBh, dstBw, dstBh, bpp, step = 2) {
    const outRow = dstBw * bpp;
    const out = new Uint8Array(outRow * dstBh);
    const wordsPerBlock = bpp >> 2;
    const aligned = ((srcBytes.byteOffset + srcOffset) & 3) === 0 && (srcBytesPerRow & 3) === 0;
    if (aligned) {
      const srcU32 = new Uint32Array(srcBytes.buffer, srcBytes.byteOffset + srcOffset, (srcBytes.byteLength - srcOffset) >>> 2);
      const dstU32 = new Uint32Array(out.buffer);
      const srcRowU32 = srcBytesPerRow >>> 2;
      let di = 0;
      for (let by = 0; by < dstBh; by++) {
        const sy = by * step < srcBh ? by * step : srcBh - 1;
        const rowBase = sy * srcRowU32;
        for (let bx = 0; bx < dstBw; bx++) {
          const sx = bx * step < srcBw ? bx * step : srcBw - 1;
          let si = rowBase + sx * wordsPerBlock;
          dstU32[di++] = srcU32[si++];
          dstU32[di++] = srcU32[si++];
          if (wordsPerBlock === 4) {
            dstU32[di++] = srcU32[si++];
            dstU32[di++] = srcU32[si++];
          }
        }
      }
    } else {
      let di = 0;
      for (let by = 0; by < dstBh; by++) {
        const sy = by * step < srcBh ? by * step : srcBh - 1;
        const rowBase = srcOffset + sy * srcBytesPerRow;
        for (let bx = 0; bx < dstBw; bx++) {
          const sx = bx * step < srcBw ? bx * step : srcBw - 1;
          const si = rowBase + sx * bpp;
          for (let k = 0; k < bpp; k++) out[di++] = srcBytes[si + k];
        }
      }
    }
    return { out, outRow };
  }

  function uploadHalvedStripes(dst, info, out, outRow) {
    const z = dst.origin ? (dst.origin.z ?? dst.origin[2] ?? 0) : 0;
    const maxStripeBytes = 1024 * 1024;
    const rowsPerStripe = Math.max(1, Math.floor(maxStripeBytes / outRow));
    for (let by = 0; by < info.nbh; by += rowsPerStripe) {
      const count = Math.min(rowsPerStripe, info.nbh - by);
      const slice = out.subarray(by * outRow, (by + count) * outRow);
      origWriteTexture(
        { texture: dst.texture, mipLevel: 0, origin: [0, by * 4, z], aspect: dst.aspect || "all" },
        slice,
        { bytesPerRow: outRow, rowsPerImage: count },
        [info.nw, count * 4, 1]
      );
    }
  }

  device.createBuffer = d => {
    // Intercept Cemu's one-shot stagingTmp (>4 MiB, excluding 16/32 MiB owned by pcRaceTransfer)
    // so giant 1-mip BC uploads skip native staging allocation and can be block-subsampled cleanly.
    if (d && d.label === "stagingTmp" && d.usage === 12 && !d.mappedAtCreation &&
        d.size > ONE_SHOT_MIN && d.size !== RACE_UNIT && d.size !== 2 * RACE_UNIT) {
      const st = { desc: { ...d }, bytes: null, native: null };
      const handle = {
        size: d.size, usage: d.usage, label: d.label,
        destroy() { if (st.bytes) { stagingLive -= st.bytes.byteLength; st.bytes = null; } st.native?.destroy(); }
      };
      staging.set(handle, st);
      return handle;
    }
    return makeBuffer(d);
  };

  q.writeBuffer = (buf, off, data, dataOffset = 0, size) => {
    const st = staging.get(buf);
    if (!st) return origWriteBuffer(buf, off, data, dataOffset, size);
    if (data) {
      const isBuf = data instanceof ArrayBuffer || (typeof SharedArrayBuffer === "function" && data instanceof SharedArrayBuffer);
      const elem = isBuf ? 1 : (data.BYTES_PER_ELEMENT || 1);
      const baseOff = isBuf ? 0 : (data.byteOffset || 0);
      const byteOff = baseOff + (dataOffset || 0) * elem;
      const avail = data.byteLength - (dataOffset || 0) * elem;
      const byteLen = size !== undefined ? size * elem : avail;
      const dstOff = off || 0;
      if (byteLen > 0 && dstOff >= 0 && dstOff + byteLen <= buf.size) {
        const view = new Uint8Array(isBuf ? data : data.buffer, byteOff, byteLen);
        if (!st.bytes) { st.bytes = new Uint8Array(buf.size); stagingLive += buf.size; }
        st.bytes.set(view, dstOff);
        // Keep the CPU copy for halved-BC subsampling even when native was already materialized.
        if (!st.native && !dstOff && byteLen === buf.size) return;
      }
    }
    return origWriteBuffer(materialize(st), off, data, dataOffset, size);
  };

  device.createTexture = d => {
    const fmt = String(d?.format || "");
    const mips = d?.mipLevelCount ?? 1;
    const usage = d?.usage ?? 0;
    const dim = d?.dimension ?? "2d";
    const samples = d?.sampleCount ?? 1;
    // Strict safety: ONLY non-render-target 2D single-sample BC1-BC7 textures (never RGBA/UI/RT/LUT).
    const isBC = /^bc[1-7]/.test(fmt);
    if (isBC && (usage & 16) === 0 && dim === "2d" && samples === 1 && d.size) {
      const sz = d.size;
      const w = sz.width ?? sz[0] ?? 0;
      const h = sz.height ?? sz[1] ?? 0;
      const z = sz.depthOrArrayLayers ?? sz[2] ?? 1;

      // Path A: Giant 1-mip BC1-BC7 textures guaranteed to use Cemu's >4 MiB one-shot stagingTmp
      // (>=3584px -> 4x block-subsample saving 93.8% VRAM; smaller >4 MiB -> 2x saving 75%)
      if (mips === 1 && w >= 64 && h >= 64) {
        const bpp = /^bc[14]/.test(fmt) ? 8 : 16;
        const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
        const rowPitch = ((bw * bpp) + 255) & ~255;
        if (rowPitch * bh > ONE_SHOT_MIN) {
          const shift = (w >= 3584 && h >= 3584) ? 2 : 1;
          const step = 1 << shift;
          const nw = Math.max(4, (w >> shift) & ~3);
          const nh = Math.max(4, (h >> shift) & ~3);
          if (nw < w && nh < h) {
            const newSize = Array.isArray(sz) ? [nw, nh, z] : { ...sz, width: nw, height: nh };
            const tex = makeTexture({ ...d, size: newSize });
            const saved = texBytes(w, h, z, fmt, 1) - texBytes(nw, nh, z, fmt, 1);
            const info = { w, h, nw, nh, bw, bh, nbw: nw >> 2, nbh: nh >> 2, bpp, shift, step, saved, destroyed: false };
            halved.set(tex, info);
            const origDestroy = tex.destroy.bind(tex);
            tex.destroy = () => {
              if (!info.destroyed) {
                info.destroyed = true;
                stats.liveCount = Math.max(0, stats.liveCount - 1);
                stats.liveSavedBytes = Math.max(0, stats.liveSavedBytes - saved);
              }
              return origDestroy();
            };
            stats.count++;
            stats.liveCount++;
            stats.halvedCount++;
            stats.savedBytes += saved;
            stats.liveSavedBytes += saved;
            stats.halvedSavedBytes += saved;
            if (report) report({ ...stats });
            return tex;
          }
        }
      }

      // Path B: Mipmapped BC1-BC7 textures (32px floor for >=256px textures to guarantee
      // solid iOS peak track-load headroom, while keeping <=128px BC4/BC5 eye/decal maps intact!)
      if (mips >= 2) {
        const align = 4;
        const maxDim = Math.max(w, h);
        const isMaskOrNormal = /^bc[45]/.test(fmt);
        let want = 0;
        if (isMaskOrNormal && maxDim <= 64) {
          want = 0; // Preserve <=64px BC4/BC5 micro-maps intact; 128px drops 1 mip (128->64, -75% VRAM)
        } else {
          if (maxDim >= 1024) want = 5;
          else if (maxDim >= 512) want = 4;
          else if (maxDim >= 256) want = 3;
          else if (maxDim >= 128) want = 1;
          want = Math.min(want, mips - 1);
        }
        const minFloor = maxDim >= 256 ? 32 : 64;
        let drop = 0;
        for (let k = want; k >= 1; k--) {
          const div = align * (1 << k);
          const nw = w >> k, nh = h >> k;
          if (w >= div && h >= div && (w % div === 0) && (h % div === 0) && Math.max(nw, nh) >= minFloor) {
            drop = k;
            break;
          }
        }
        if (drop > 0) {
          const nw = w >> drop, nh = h >> drop, nm = mips - drop;
          const newSize = Array.isArray(sz) ? [nw, nh, z] : { ...sz, width: nw, height: nh };
          const tex = makeTexture({ ...d, size: newSize, mipLevelCount: nm });
          const saved = texBytes(w, h, z, fmt, mips) - texBytes(nw, nh, z, fmt, nm);
          const info = { drop, origMips: mips, newMips: nm, saved, destroyed: false };
          dropped.set(tex, info);
          const origCreateView = tex.createView.bind(tex);
          tex.createView = vd => {
            if (!vd || (vd.baseMipLevel === undefined && vd.mipLevelCount === undefined)) {
              return origCreateView(vd);
            }
            const base = vd.baseMipLevel ?? 0;
            const newBase = Math.max(0, Math.min(nm - 1, base - drop));
            let next = { ...vd, baseMipLevel: newBase };
            if (vd.mipLevelCount !== undefined) {
              const end = base + vd.mipLevelCount;
              const newEnd = Math.max(newBase + 1, Math.min(nm, end - drop));
              next.mipLevelCount = newEnd - newBase;
            }
            return origCreateView(next);
          };
          const origDestroy = tex.destroy.bind(tex);
          tex.destroy = () => {
            if (!info.destroyed) {
              info.destroyed = true;
              stats.liveCount = Math.max(0, stats.liveCount - 1);
              stats.liveSavedBytes = Math.max(0, stats.liveSavedBytes - saved);
            }
            return origDestroy();
          };
          stats.count++;
          stats.liveCount++;
          stats.savedBytes += saved;
          stats.liveSavedBytes += saved;
          if (report && (stats.count <= 5 || stats.count % 32 === 0)) report({ ...stats });
          return tex;
        }
      }
    }
    return makeTexture(d);
  };

  q.writeTexture = (dst, data, layout, size) => {
    const hInfo = dst && halved.get(dst.texture);
    if (hInfo && data) {
      const isBuf = data instanceof ArrayBuffer || (typeof SharedArrayBuffer === "function" && data instanceof SharedArrayBuffer);
      const srcU8 = isBuf ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const { out, outRow } = subsampleBC(srcU8, layout?.offset || 0, layout?.bytesPerRow || (hInfo.bw * hInfo.bpp), hInfo.bw, hInfo.bh, hInfo.nbw, hInfo.nbh, hInfo.bpp, hInfo.step);
      uploadHalvedStripes(dst, hInfo, out, outRow);
      stats.halvedUploads++;
      if (report) report({ ...stats });
      return;
    }
    const info = dst && dropped.get(dst.texture);
    if (info) {
      const lvl = dst.mipLevel || 0;
      if (lvl < info.drop) { stats.skippedUploads++; return; }
      const nd = { ...dst, mipLevel: lvl - info.drop };
      if (oversize(nd, size, layout)) return;
      return origWriteTexture(nd, data, layout, size);
    }
    if (oversize(dst, size, layout)) return;
    return origWriteTexture(dst, data, layout, size);
  };

  device.createCommandEncoder = (...args) => {
    const enc = makeEncoder(...args);
    const origB2T = enc.copyBufferToTexture.bind(enc);
    const origT2T = enc.copyTextureToTexture.bind(enc);
    const origB2B = enc.copyBufferToBuffer?.bind(enc);
    const origT2B = enc.copyTextureToBuffer?.bind(enc);
    const origClear = enc.clearBuffer?.bind(enc);

    if (origB2B) {
      enc.copyBufferToBuffer = (src, sOff, dst, dOff, sz) => {
        const sSt = staging.get(src), dSt = staging.get(dst);
        return origB2B(sSt ? materialize(sSt) : src, sOff, dSt ? materialize(dSt) : dst, dOff, sz);
      };
    }
    if (origT2B) {
      enc.copyTextureToBuffer = (src, dst, sz) => {
        const dSt = dst && staging.get(dst.buffer);
        return origT2B(src, dSt ? { ...dst, buffer: materialize(dSt) } : dst, sz);
      };
    }
    if (origClear) {
      enc.clearBuffer = (buf, off, sz) => {
        const st = staging.get(buf);
        return origClear(st ? materialize(st) : buf, off, sz);
      };
    }

    enc.copyBufferToTexture = (src, dst, size) => {
      const st = src && staging.get(src.buffer);
      const hInfo = dst && halved.get(dst.texture);
      if (hInfo && !(st && st.bytes) && stats.halvedBypassCount < 2) {
        stats.halvedBypassCount = (stats.halvedBypassCount || 0) + 1;
        stats.halvedBypass = { orig: hInfo.w + 'x' + hInfo.h, dst: hInfo.nw + 'x' + hInfo.nh,
          size: (size?.width ?? size?.[0]) + 'x' + (size?.height ?? size?.[1]),
          hasSt: !!st, hasBytes: !!(st && st.bytes), native: !!(st && st.native),
          buf: src && src.buffer && (src.buffer.label || src.buffer.size) || null,
          off: src?.offset, bpr: src?.bytesPerRow };
        if (report) report({ ...stats });
      }
      if (hInfo && st && st.bytes) {
        const { out, outRow } = subsampleBC(
          st.bytes, src.offset || 0, src.bytesPerRow || (hInfo.bw * hInfo.bpp),
          hInfo.bw, hInfo.bh, hInfo.nbw, hInfo.nbh, hInfo.bpp, hInfo.step
        );
        if (st.bytes) { stagingLive -= st.bytes.byteLength; st.bytes = null; }
        uploadHalvedStripes(dst, hInfo, out, outRow);
        stats.halvedUploads++;
        if (report) report({ ...stats });
        return;
      }
      const nSrc = st ? { ...src, buffer: materialize(st) } : src;
      const info = dst && dropped.get(dst.texture);
      let nd = dst;
      if (info) {
        const lvl = dst.mipLevel || 0;
        if (lvl < info.drop) { stats.skippedUploads++; return; }
        nd = { ...dst, mipLevel: lvl - info.drop };
      }
      if (oversize(nd, size, src)) return;
      return origB2T(nSrc, nd, size);
    };
    enc.copyTextureToTexture = (src, dst, size) => {
      const sH = src && halved.get(src.texture);
      const dH = dst && halved.get(dst.texture);
      if (sH || dH) {
        const shf = (sH || dH).shift || 1;
        const sw = size?.width ?? size?.[0] ?? 4, sh = size?.height ?? size?.[1] ?? 4, sz = size?.depthOrArrayLayers ?? size?.[2] ?? 1;
        const maxW = Math.min(sH ? sH.nw : (src.texture?.width || sw), dH ? dH.nw : (dst.texture?.width || sw));
        const maxH = Math.min(sH ? sH.nh : (src.texture?.height || sh), dH ? dH.nh : (dst.texture?.height || sh));
        const nw = Math.max(4, Math.min(maxW, (sw >> shf) & ~3));
        const nh = Math.max(4, Math.min(maxH, (sh >> shf) & ~3));
        const scaleOrig = (o, h) => {
          if (!o || !h) return o;
          const ox = o.x ?? o[0] ?? 0, oy = o.y ?? o[1] ?? 0, oz = o.z ?? o[2] ?? 0;
          return [Math.min(h.nw - nw, (ox >> h.shift) & ~3), Math.min(h.nh - nh, (oy >> h.shift) & ~3), oz];
        };
        const nSrc = sH ? { ...src, origin: scaleOrig(src.origin, sH) } : src;
        const nDst = dH ? { ...dst, origin: scaleOrig(dst.origin, dH) } : dst;
        return origT2T(nSrc, nDst, [nw, nh, sz]);
      }
      const sInfo = src && dropped.get(src.texture);
      const dInfo = dst && dropped.get(dst.texture);
      if (sInfo || dInfo) {
        const sLvl = (src.mipLevel || 0) - (sInfo ? sInfo.drop : 0);
        const dLvl = (dst.mipLevel || 0) - (dInfo ? dInfo.drop : 0);
        if (sLvl < 0 || dLvl < 0) { stats.skippedUploads++; return; }
        const nSrc = sInfo ? { ...src, mipLevel: sLvl } : src;
        const nDst = dInfo ? { ...dst, mipLevel: dLvl } : dst;
        return origT2T(nSrc, nDst, size);
      }
      return origT2T(src, dst, size);
    };
    return enc;
  };

  return { stats: () => ({ ...stats }) };
}

/* pc-queue-guard.js */
// JSPI may suspend at texture creation only outside an acquired canvas frame.
function pcInstallQueueGuard(device, emit = () => {}, limit = 8, timeoutMs = 750) {
  // Opt-in, once per session. Keep transfers, clears and synchronization intact.
  const probe = typeof Module !== "undefined" && Module.pcDrawProbe
    ? {phase:"armed", skipped:0, indexed:0} : null;
  const frameProbe = typeof Module !== "undefined" && Module.pcFrameProbe?.byteLength >= 60
    ? new Int32Array(Module.pcFrameProbe) : null;
  const steadyGate = typeof Module !== "undefined" && Module.pcGrandPrixPacing && Module.pcSmoothGate
    ? new Int32Array(Module.pcSmoothGate) : null;
  const frames = () => typeof pcPresenter === "undefined" ? 0 : pcPresenter?.stats.presented || 0;
  function record(phase, now) {
    probe.phase = phase;
    probe.frame = frames();
    probe.elapsed = Math.round(now - probe.start);
    Module["print"]?.("[PCPROFILE] " + JSON.stringify({kind:"drawProbe",profile:probe}));
  }
  // Limit outstanding submissions before the first render pass draw.
  // Keep the normal budget once the game starts drawing.
  let booting=typeof Module!=="undefined" && !!Module.pcLazyShader;
  let bootWaits=0,firstDrawFrame=null;
  function skipDraw(indexed) {
    if(booting){booting=false;firstDrawFrame=frames();}
    if (probe?.phase !== "active" && probe?.phase !== "skipping") return false;
    const now = performance.now();
    if (frames() - probe.firstFrame >= 3 || now - probe.start >= 8000 || lost) {
      record("resumed", now);
      return false;
    }
    probe.skipped++;
    if (indexed) probe.indexed++;
    if (probe.skipped === 1 || probe.skipped % 512 === 0) record("skipping", now);
    return true;
  }
  const queue = device.queue, submit = queue.submit.bind(queue);
  let submitted = 0, completed = 0, waits = 0, maxAhead = 0, pending = null;
  let lost = false, disabled = false, timeouts = 0, acquired = false, skipped = 0;
  let checkpoints = 0, waitDrains = 0, taskYields = 0, lastYield = 0;
  let candidates = 0, batch = 0, pauses = 0, batchStart = 0, peakBatch = 0;
  let allocationYields = 0, canvasSkips = 0;
  // Use the same estimates as PCLOG. Only pace the loading window following
  // a fast series of small allocations. Never wait on an unsubmitted encoder.
  const bytes=d=>{
  const s=d.size, w=Number(s.width??s[0]??1),h=Number(s.height??s[1]??1),z=Number(s.depthOrArrayLayers??s[2]??1);
  const format=String(d.format||"");let block=1,bpp=4;
  if(/^bc[14]/.test(format)){block=4;bpp=8;}else if(/^bc/.test(format)){block=4;bpp=16;}
  else if(/^r8/.test(format))bpp=1;else if(/^rg8|^r16/.test(format))bpp=2;else if(/^rgba16|^rg32/.test(format))bpp=8;else if(/^rgba32/.test(format))bpp=16;
  let total=0;for(let i=0;i<(d.mipLevelCount||1);i++)total+=Math.ceil(Math.max(1,w>>i)/block)*Math.ceil(Math.max(1,h>>i)/block)*(d.dimension==="3d"?Math.max(1,z>>i):z)*bpp*(d.sampleCount||1);
  return total;
 };
  let until=0, sinceBreak=0, byteBreaks=0, loadFences=0, loadBytes=0;
  let preFences=0, largest=0, lastSerial=0;
  let backgroundFences=0, steadyWaits=0;
  const loading=()=>performance.now()<until;
  function checkpoint(handle) {
    sinceBreak=0;
    lastSerial=submitted;
    const wait=drain();
    if (wait) loadFences++;
    const pause=()=>new Promise(resolve=>setTimeout(resolve,16,handle));
    return wait ? wait.then(pause) : pause();
  }
  function texture(desc, handle) {
    if (until && performance.now()<until && handle!==undefined && !lost) {
      const n=bytes(desc);
      loadBytes+=n;
      sinceBreak+=n;
      largest=Math.max(largest,sinceBreak);
      if (!acquired && sinceBreak>=8388608) {
        byteBreaks++;
        return checkpoint(handle);
      }
    }
    if (desc.format !== "rg11b10ufloat" || desc.dimension !== "2d" ||
        desc.usage !== 23 || desc.size.width > 32 || desc.size.height > 32) return;
    const now = performance.now();
    if (!batch || now - batchStart > 500) {
      batchStart = now;
      batch = 0;
    }
    candidates++;
    peakBatch = Math.max(peakBatch, ++batch);
    // A large load can run thousands of allocations between renderer waits.
    // Return the original Wasm handle after a task break, without waiting for a fence.
    if (handle === undefined || batch < 64 || lost) return;
    if (acquired) { canvasSkips++; return; }
    batch = 0;
    allocationYields++;
    until=now+5000;
    lastSerial=submitted;
    sinceBreak=0;
    return new Promise(resolve => setTimeout(resolve, 16, handle));
  }
  function disable(reason) {
    disabled = true;
    pending?.release();
    emit(reason);
  }
  device.lost.then(info => {
    lost = true;
    disable("lost " + info.reason);
  }, () => disable("device loss notification failed"));

  let progress = null, prefixWaits = 0;
  queue.submit = function(...args) {
    const result = submit(...args);
    const s = ++submitted;
    maxAhead = Math.max(maxAhead, submitted - completed);
    acquired = false;
    if (!progress && !lost) {
      try {
        const signal = queue.onSubmittedWorkDone();
        progress = {serial:s, signal};
        signal.then(() => {
          completed = Math.max(completed, s);
          progress = null;
        }, () => { progress = null; });
      } catch {}
    }
    return result;
  };

  function drain(minimum = booting ? Math.min(4,limit) : limit, checkpoint = null) {
    if (disabled || submitted - completed < minimum) return;
    if (acquired) { skipped++; return; }
    if (pending) return pending.promise;
    const serial = checkpoint?.serial ?? submitted;
    if(booting)bootWaits++;
    waits++;
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    pending = {promise, release};
    if (frameProbe) Atomics.store(frameProbe, 13, serial);
    const timer = setTimeout(() => {
      timeouts++;
      disable("timeout at " + serial);
    }, timeoutMs);
    promise.then(() => {
      clearTimeout(timer);
      pending = null;
      if (frameProbe) Atomics.store(frameProbe, 13, 0);
    });
    try {
      (checkpoint?.signal ?? queue.onSubmittedWorkDone()).then(() => {
        completed = Math.max(completed, serial);
        if (frameProbe) Atomics.store(frameProbe, 14, completed);
        // Resume pacing only after real completion of the overdue fence.
        if (!lost) disabled = false;
        release();
      }, () => disable("rejected at " + serial));
    } catch {
      disable("unavailable at " + serial);
    }
    return promise;
  }
  return {
    texture, skipDraw,
    beforeTexture(desc) {
      // V38's small texture burst also occurs in the menu. Match the large
      // race atlas before allocation, independent of frame rate or menu time.
      if (probe?.phase === "armed" && desc.format === "bc1-rgba-unorm" &&
          desc.usage === 7 && (desc.mipLevelCount ?? 1) === 1) {
        const size = desc.size;
        const width = size.width ?? size[0];
        const height = size.height ?? size[1];
        if (height === 4096 && (width === 4092 || width === 4076)) {
          probe.trigger = [desc.format,width,height,submitted];
          probe.firstFrame = frames();
          probe.start = performance.now();
          record("active", probe.start);
        }
      }
      if (!until || performance.now() >= until || acquired || disabled || lost ||
          bytes(desc) < 4194304 || submitted === completed) return;
      const target = submitted;
      preFences++;
      // An existing fence may cover only an earlier submission.
      return drain(1)?.then(() => {
        if (completed < target && !acquired && !disabled && !lost) return drain(1);
      });
    },
    drain,
    loading,
    renderDrain() {
      if (booting || loading()) return drain();
      const ahead=submitted-completed;
      if (ahead < limit) return;
      // A fence already in flight can release an older prefix without waiting
      // for newly queued work. At twice the budget, drain the full queue.
      const prefix=progress && ahead<limit*2 && progress.serial>completed && progress.serial<submitted
        ? progress : null;
      const wait=drain(limit,prefix);
      if(wait){steadyWaits++;if(prefix)prefixWaits++;}
      return wait;
    },
    afterWait() {
      checkpoints++;
      if (until && !acquired && !lost && submitted-lastSerial>=8 && performance.now()<until) {
        waitDrains++;
        return checkpoint();
      }
      // Keep ordinary frame presentation off the extra wait path.
      if (acquired || lost || batch < 96 || performance.now() - batchStart > 500) return;
      batch = 0;
      pauses++;
      const wait = drain();
      if (wait) {
        waitDrains++;
        return wait.then(() => new Promise(resolve => setTimeout(resolve, 16)));
      }
      // An overdue fence must not prevent the worker from servicing tasks.
      if (disabled && submitted - lastYield >= 4) {
        taskYields++;
        lastYield = submitted;
        return new Promise(resolve => setTimeout(resolve, 16));
      }
      return new Promise(resolve => setTimeout(resolve, 16));
    },
    acquire() { acquired = true; },
    stats: () => ({bootWaits,firstDrawFrame,drawProbe:probe, submitted, completed, waits, maxAhead, lost, disabled, timeouts, skipped, checkpoints, waitDrains, taskYields, candidates, peakBatch, pauses, allocationYields, canvasSkips, preFences, byteBreaks, loadFences, loadBytes, largest, backgroundFences, steadyWaits, prefixWaits, presentation:typeof pcPresenter==="undefined"?null:{...pcPresenter?.stats}, retirement:typeof pcRetire==="undefined"?null:pcRetire?.stats()})
  };
}

var ENVIRONMENT_IS_WEB=!!globalThis.window;var ENVIRONMENT_IS_WORKER=!!globalThis.WorkerGlobalScope;globalThis.process?.versions?.node&&globalThis.process;var ENVIRONMENT_IS_PTHREAD=ENVIRONMENT_IS_WORKER&&globalThis.name=="em-pthread";var programArgs=[];var thisProgram="./this.program";var quit_=(status,toThrow)=>{throw toThrow};if(ENVIRONMENT_IS_WORKER)_scriptName=self.location.href;var scriptDirectory="";function locateFile(path){if(Module["locateFile"])return Module["locateFile"](path,scriptDirectory);return scriptDirectory+path}var readAsync,readBinary;if(ENVIRONMENT_IS_WEB||ENVIRONMENT_IS_WORKER){try{scriptDirectory=new URL(".",_scriptName).href}catch{}if(ENVIRONMENT_IS_WORKER)readBinary=url=>{var xhr=new XMLHttpRequest;xhr.open("GET",url,false);xhr.responseType="arraybuffer";xhr.send(null);return new Uint8Array(xhr.response)};readAsync=async url=>{var response=await fetch(url,{credentials:"same-origin"});if(response.ok)return response.arrayBuffer();throw new Error(response.status+" : "+response.url)}}var out=console.log.bind(console);var err=console.error.bind(console);var wasmModule;var ABORT=false;var EXITSTATUS;function assert(condition,text){if(!condition)abort(text)}var runtimeInitialized=false;function updateMemoryViews(){var b=wasmMemory.buffer;HEAP8=new Int8Array(b);Module["HEAPU8"]=HEAPU8=new Uint8Array(b);HEAPU16=new Uint16Array(b);Module["HEAP32"]=HEAP32=new Int32Array(b);HEAPU32=new Uint32Array(b);HEAPF32=new Float32Array(b);HEAPF64=new Float64Array(b);HEAP64=new BigInt64Array(b)}function preRun(){var preRun=Module["preRun"];if(preRun){if(typeof preRun==="function")preRun=[preRun];onPreRuns.push(...preRun)}callRuntimeCallbacks(onPreRuns)}function initRuntime(){runtimeInitialized=true;if(ENVIRONMENT_IS_PTHREAD)return;wasmExports["__wasm_call_ctors"]()}function postRun(){var postRun=Module["postRun"];if(postRun){if(typeof postRun==="function")postRun=[postRun];onPostRuns.push(...postRun)}callRuntimeCallbacks(onPostRuns)}function abort(what){Module["onAbort"]?.(what);what=`Aborted(${what})`;err(what);ABORT=true;what+=". Build with -sASSERTIONS for more info.";if(runtimeInitialized)___trap();throw new WebAssembly.RuntimeError(what)}var wasmBinaryFile;function findWasmBinary(){return locateFile("cemu_web.wasm")}function getBinarySync(file){if(readBinary)return readBinary(file);throw"both async and sync fetching of the wasm failed"}async function getWasmBinary(binaryFile){if(true)try{return await readAsync(binaryFile)}catch{}return getBinarySync(binaryFile)}async function instantiateArrayBuffer(binaryFile,imports){try{var binary=await getWasmBinary(binaryFile);var instance=await WebAssembly.instantiate(binary,imports);return instance}catch(reason){err(`failed to asynchronously prepare wasm: ${reason}`);abort(reason)}}async function instantiateAsync(binary,binaryFile,imports){if(!binary)try{var response=fetch(binaryFile,{credentials:"same-origin"});var instantiationResult=await WebAssembly.instantiateStreaming(response,imports);return instantiationResult}catch(reason){err(`wasm streaming compile failed: ${reason}`);err("falling back to ArrayBuffer instantiation")}return instantiateArrayBuffer(binaryFile,imports)}function getWasmImports(){assignWasmImports();if(!wasmImports.__instrumented){wasmImports.__instrumented=true;Asyncify.instrumentWasmImports(wasmImports)}var imports={env:wasmImports,wasi_snapshot_preview1:wasmImports};return imports}async function createWasm(){function receiveInstance(instance){wasmExports=instance.exports;wasmExports=Asyncify.instrumentWasmExports(wasmExports);registerTLSInit(wasmExports["_emscripten_tls_init"]);assignWasmExports(wasmExports);return wasmExports}var info=getWasmImports();var instantiateWasm=Module["instantiateWasm"];if(instantiateWasm)return new Promise(resolve=>{instantiateWasm(info,(inst,mod)=>{wasmModule=mod;resolve(receiveInstance(inst))})});if(ENVIRONMENT_IS_PTHREAD){var instance=new WebAssembly.Instance(wasmModule,getWasmImports());return receiveInstance(instance)}wasmBinaryFile??=findWasmBinary();var result=await instantiateAsync(void 0,wasmBinaryFile,info);wasmModule=result.module;return receiveInstance(result.instance)}class ExitStatus{name="ExitStatus";constructor(status){this.message=`Program terminated with exit(${status})`;this.status=status}}var GLctx;var HEAP32;var HEAPU32;var HEAPU8;var UTF8Decoder=globalThis.TextDecoder&&new TextDecoder;var findStringEnd=(heapOrArray,idx,maxBytesToRead,ignoreNul)=>{var maxIdx=idx+maxBytesToRead;if(ignoreNul)return maxIdx;while(heapOrArray[idx]&&!(idx>=maxIdx))++idx;return idx};var UTF8ArrayToString=(heapOrArray,idx=0,maxBytesToRead,ignoreNul)=>{var endPtr=findStringEnd(heapOrArray,idx,maxBytesToRead,ignoreNul);if(endPtr-idx>16&&heapOrArray.buffer&&UTF8Decoder)return UTF8Decoder.decode(heapOrArray.buffer instanceof ArrayBuffer?heapOrArray.subarray(idx,endPtr):heapOrArray.slice(idx,endPtr));var str="";while(idx<endPtr){var u0=heapOrArray[idx++];if(!(u0&128)){str+=String.fromCharCode(u0);continue}var u1=heapOrArray[idx++]&63;if((u0&224)==192){str+=String.fromCharCode((u0&31)<<6|u1);continue}var u2=heapOrArray[idx++]&63;if((u0&240)==224)u0=(u0&15)<<12|u1<<6|u2;else u0=(u0&7)<<18|u1<<12|u2<<6|heapOrArray[idx++]&63;if(u0<65536)str+=String.fromCharCode(u0);else{var ch=u0-65536;str+=String.fromCharCode(55296|ch>>10,56320|ch&1023)}}return str};var UTF8ToString_cache={};var UTF8ToString=(ptr,maxBytesToRead,ignoreNul)=>{var useCache=maxBytesToRead==null&&ptr>=1024&&ptr<1208914;if(useCache){var rtn=UTF8ToString_cache[ptr];if(rtn!=null)return rtn}rtn=ptr?UTF8ArrayToString(HEAPU8,ptr,maxBytesToRead,ignoreNul):"";if(useCache)UTF8ToString_cache[ptr]=rtn;return rtn};var getEmscriptenSupportedExtensions=ctx=>{var supportedExtensions=["ANGLE_instanced_arrays","EXT_blend_minmax","EXT_disjoint_timer_query","EXT_frag_depth","EXT_shader_texture_lod","EXT_sRGB","OES_element_index_uint","OES_fbo_render_mipmap","OES_standard_derivatives","OES_texture_float","OES_texture_half_float","OES_texture_half_float_linear","OES_vertex_array_object","WEBGL_color_buffer_float","WEBGL_depth_texture","WEBGL_draw_buffers","EXT_clip_control","EXT_color_buffer_half_float","EXT_depth_clamp","EXT_float_blend","EXT_polygon_offset_clamp","EXT_texture_compression_bptc","EXT_texture_compression_rgtc","EXT_texture_filter_anisotropic","EXT_texture_mirror_clamp_to_edge","KHR_parallel_shader_compile","OES_texture_float_linear","WEBGL_blend_func_extended","WEBGL_compressed_texture_astc","WEBGL_compressed_texture_etc","WEBGL_compressed_texture_etc1","WEBGL_compressed_texture_pvrtc","WEBGL_compressed_texture_s3tc","WEBGL_compressed_texture_s3tc_srgb","WEBGL_debug_renderer_info","WEBGL_debug_shaders","WEBGL_lose_context","WEBGL_multi_draw","WEBGL_polygon_mode"];return ctx.getSupportedExtensions()?.filter(ext=>supportedExtensions.includes(ext))??[]};var webgl_enable_ANGLE_instanced_arrays=ctx=>{var ext=ctx.getExtension("ANGLE_instanced_arrays");if(ext){ctx["vertexAttribDivisor"]=(index,divisor)=>ext["vertexAttribDivisorANGLE"](index,divisor);ctx["drawArraysInstanced"]=(mode,first,count,primcount)=>ext["drawArraysInstancedANGLE"](mode,first,count,primcount);ctx["drawElementsInstanced"]=(mode,count,type,indices,primcount)=>ext["drawElementsInstancedANGLE"](mode,count,type,indices,primcount);return 1}};var webgl_enable_EXT_clip_control=ctx=>!!(ctx.extClipControl=ctx.getExtension("EXT_clip_control"));var webgl_enable_EXT_polygon_offset_clamp=ctx=>!!(ctx.extPolygonOffsetClamp=ctx.getExtension("EXT_polygon_offset_clamp"));var webgl_enable_OES_vertex_array_object=ctx=>{var ext=ctx.getExtension("OES_vertex_array_object");if(ext){ctx["createVertexArray"]=()=>ext["createVertexArrayOES"]();ctx["deleteVertexArray"]=vao=>ext["deleteVertexArrayOES"](vao);ctx["bindVertexArray"]=vao=>ext["bindVertexArrayOES"](vao);ctx["isVertexArray"]=vao=>ext["isVertexArrayOES"](vao);return 1}};var webgl_enable_WEBGL_draw_buffers=ctx=>{var ext=ctx.getExtension("WEBGL_draw_buffers");if(ext){ctx["drawBuffers"]=(n,bufs)=>ext["drawBuffersWEBGL"](n,bufs);return 1}};var webgl_enable_WEBGL_multi_draw=ctx=>!!(ctx.multiDrawWebgl=ctx.getExtension("WEBGL_multi_draw"));var webgl_enable_WEBGL_polygon_mode=ctx=>!!(ctx.webglPolygonMode=ctx.getExtension("WEBGL_polygon_mode"));var GL={counter:1,buffers:[],programs:[],framebuffers:[],renderbuffers:[],textures:[],shaders:[],vaos:[],contexts:{},offscreenCanvases:{},queries:[],stringCache:{},unpackAlignment:4,unpackRowLength:0,recordError:errorCode=>{if(!GL.lastError)GL.lastError=errorCode},getNewId:table=>{var ret=GL.counter++;for(var i=table.length;i<ret;i++)table[i]=null;return ret},genObject:(n,buffers,createFunction,objectTable)=>{for(var i=0;i<n;i++){var buffer=GLctx[createFunction]();var id=buffer&&GL.getNewId(objectTable);if(buffer){buffer.name=id;objectTable[id]=buffer}else GL.recordError(1282);HEAP32[buffers+i*4>>2]=id}},getSource:(shader,count,string,length)=>{var source="";for(var i=0;i<count;++i){var len=length?HEAPU32[length+i*4>>2]:void 0;source+=UTF8ToString(HEAPU32[string+i*4>>2],len)}return source},createContext:(canvas,webGLContextAttributes)=>{if(!canvas.getContextSafariWebGL2Fixed){canvas.getContextSafariWebGL2Fixed=canvas.getContext;canvas.getContext=function(ver,attrs){var gl=canvas.getContextSafariWebGL2Fixed(ver,attrs);return ver=="webgl"==gl instanceof WebGLRenderingContext?gl:null}}var ctx=canvas.getContext("webgl",webGLContextAttributes);if(!ctx)return 0;var handle=GL.registerContext(ctx,webGLContextAttributes);return handle},registerContext:(ctx,webGLContextAttributes)=>{var handle=_malloc(8);HEAPU32[handle+4>>2]=_pthread_self();var context={handle,attributes:webGLContextAttributes,version:webGLContextAttributes.majorVersion,GLctx:ctx};if(ctx.canvas)ctx.canvas.GLctxObject=context;GL.contexts[handle]=context;if(typeof webGLContextAttributes.enableExtensionsByDefault==="undefined"||webGLContextAttributes.enableExtensionsByDefault)GL.initExtensions(context);return handle},makeContextCurrent:contextHandle=>{GL.currentContext=GL.contexts[contextHandle];Module["ctx"]=GLctx=GL.currentContext?.GLctx;return!(contextHandle&&!GLctx)},getContext:contextHandle=>GL.contexts[contextHandle],deleteContext:contextHandle=>{if(GL.currentContext===GL.contexts[contextHandle])GL.currentContext=null;if(typeof JSEvents==="object")JSEvents.removeAllHandlersOnTarget(GL.contexts[contextHandle].GLctx.canvas);if(GL.contexts[contextHandle]?.GLctx.canvas)GL.contexts[contextHandle].GLctx.canvas.GLctxObject=void 0;_free(GL.contexts[contextHandle].handle);GL.contexts[contextHandle]=null},initExtensions:context=>{context||=GL.currentContext;if(context.initExtensionsDone)return;context.initExtensionsDone=true;var gl=context.GLctx;webgl_enable_WEBGL_multi_draw(gl);webgl_enable_EXT_polygon_offset_clamp(gl);webgl_enable_EXT_clip_control(gl);webgl_enable_WEBGL_polygon_mode(gl);webgl_enable_ANGLE_instanced_arrays(gl);webgl_enable_OES_vertex_array_object(gl);webgl_enable_WEBGL_draw_buffers(gl);gl.disjointTimerQueryExt=gl.getExtension("EXT_disjoint_timer_query");for(var ext of getEmscriptenSupportedExtensions(gl))if(!ext.includes("lose_context")&&!ext.includes("debug"))gl.getExtension(ext)}};var callRuntimeCallbacks=callbacks=>{while(callbacks.length>0)callbacks.shift()(Module)};var onPreRuns=[];var addOnPreRun=cb=>onPreRuns.push(cb);var dependenciesPromise=null;var dependenciesPromiseResolve=null;var resolveRunDependencies=async()=>dependenciesPromise;var runDependencies=0;var removeRunDependency=()=>{runDependencies--;Module["monitorRunDependencies"]?.(runDependencies);if(!runDependencies)dependenciesPromiseResolve()};var addRunDependency=()=>{if(!runDependencies)dependenciesPromise=new Promise(resolve=>dependenciesPromiseResolve=resolve);runDependencies++;Module["monitorRunDependencies"]?.(runDependencies)};var handleException=e=>{if(e instanceof ExitStatus||e=="unwind")return EXITSTATUS;quit_(0,e)};var runtimeKeepaliveCounter=0;var keepRuntimeAlive=()=>noExitRuntime||runtimeKeepaliveCounter>0;var HEAP64;var HEAPF64;var stackAlloc=sz=>__emscripten_stack_alloc(sz);var serializeProxiedArgs=callArgs=>{var bufSize=8*callArgs.length*2;var args=stackAlloc(bufSize);var b=args>>3;for(var arg of callArgs)if(typeof arg==="bigint"){HEAP64[b++]=1n;HEAP64[b++]=arg}else{HEAP64[b++]=0n;HEAPF64[b++]=arg}return[args,bufSize]};var stackRestore=val=>__emscripten_stack_restore(val);var stackSave=()=>_emscripten_stack_get_current();var withStackSave=f=>{var stack=stackSave();var ret=f();stackRestore(stack);return ret};var proxyToMainThread=(funcIndex,emAsmAddr,proxyMode,...callArgs)=>withStackSave(()=>{var[bufPtr,bufSize]=serializeProxiedArgs(callArgs);return __emscripten_run_js_on_main_thread(funcIndex,emAsmAddr,bufSize,bufPtr,proxyMode)});var runtimeKeepalivePop=()=>{runtimeKeepaliveCounter-=1};function exitOnMainThread(returnCode){if(ENVIRONMENT_IS_PTHREAD)return proxyToMainThread(0,0,0,returnCode);runtimeKeepalivePop();_exit(returnCode)}function _proc_exit(code){if(ENVIRONMENT_IS_PTHREAD)return proxyToMainThread(1,0,1,code);EXITSTATUS=code;if(!keepRuntimeAlive()){PThread.terminateAllThreads();Module["onExit"]?.(code);ABORT=true}quit_(0,new ExitStatus(code))}var exitJS=status=>{EXITSTATUS=status;if(ENVIRONMENT_IS_PTHREAD){exitOnMainThread(status);throw"unwind"}_proc_exit(status)};var maybeExit=()=>{if(!keepRuntimeAlive())try{if(ENVIRONMENT_IS_PTHREAD){if(_pthread_self())__emscripten_thread_exit(EXITSTATUS);return}_exit(EXITSTATUS)}catch(e){handleException(e)}};var callUserCallback=(func,...args)=>{if(ABORT)return;try{return func(...args)}catch(e){handleException(e)}finally{maybeExit()}};var __emscripten_thread_mailbox_await=pthread_ptr=>{if(true){var wait=Atomics.waitAsync(HEAP32,pthread_ptr>>2,pthread_ptr);wait.value.then(checkMailbox);var waitingAsync=pthread_ptr+144;Atomics.store(HEAP32,waitingAsync>>2,1)}};var checkMailbox=()=>{var pthread_ptr=_pthread_self();if(!pthread_ptr)return;callUserCallback(()=>{__emscripten_thread_mailbox_await(pthread_ptr);__emscripten_check_mailbox()})};var cleanupThread=pthread_ptr=>{var worker=PThread.pthreads[pthread_ptr];PThread.returnWorkerToPool(worker)};var spawnThread=threadParams=>{var worker=PThread.getNewWorker();if(!worker)return 6;PThread.pthreads[threadParams.pthread_ptr]=worker;worker.pthread_ptr=threadParams.pthread_ptr;var msg={cmd:2,start_routine:threadParams.startRoutine,arg:threadParams.arg,pthread_ptr:threadParams.pthread_ptr};msg.moduleCanvasId=threadParams.moduleCanvasId;msg.offscreenCanvases=threadParams.offscreenCanvases;worker.postMessage(msg,threadParams.transferList);return 0};var terminateWorker=worker=>{worker.terminate();worker.onmessage=()=>{}};var wasmMemory;var PThread={unusedWorkers:[],tlsInitFunctions:[],pthreads:{},init(){if(!ENVIRONMENT_IS_PTHREAD)PThread.initMainThread()},initMainThread(){var pthreadPoolSize=Module["pcPoolSize"]||4;while(pthreadPoolSize--)PThread.allocateUnusedWorker();addOnPreRun(async()=>{var pthreadPoolReady=PThread.loadWasmModuleToAllWorkers();addRunDependency();await pthreadPoolReady;removeRunDependency()})},terminateAllThreads:()=>{for(var worker of Object.values(PThread.pthreads))terminateWorker(worker);for(var worker of PThread.unusedWorkers)terminateWorker(worker);PThread.unusedWorkers=[];PThread.pthreads={}},clearMailboxAwait:pthread_ptr=>{if(true)Atomics.notify(HEAP32,pthread_ptr>>2)},terminateRuntime:()=>{PThread.terminateAllThreads();var pthread_ptr=_pthread_self();___set_thread_state(0,0,0,1);PThread.clearMailboxAwait(pthread_ptr)},returnWorkerToPool:worker=>{var pthread_ptr=worker.pthread_ptr;delete PThread.pthreads[pthread_ptr];PThread.unusedWorkers.push(worker);worker.pthread_ptr=0;PThread.clearMailboxAwait(pthread_ptr);__emscripten_thread_free_data(pthread_ptr)},receiveOffscreenCanvases(data){if(typeof GL!=="undefined"){Object.assign(GL.offscreenCanvases,data.offscreenCanvases);if(!Module["canvas"]&&data.moduleCanvasId&&GL.offscreenCanvases[data.moduleCanvasId]){Module["canvas"]=GL.offscreenCanvases[data.moduleCanvasId].offscreenCanvas;Module["canvas"].id=data.moduleCanvasId}}},threadInitTLS(){PThread.tlsInitFunctions.forEach(f=>f())},loadWasmModuleToWorker:worker=>new Promise(onFinishedLoading=>{worker.onmessage=({data:d})=>{var cmd=d.cmd;if(d.targetThread&&d.targetThread!=_pthread_self()){var targetWorker=PThread.pthreads[d.targetThread];targetWorker?.postMessage(d);return}if(d==="setimmediate"||d==="_si"){worker.postMessage(d);return}switch(cmd){case 4:checkMailbox();break;case 5:spawnThread(d);break;case 6:callUserCallback(()=>cleanupThread(d.thread));break;case 3:onFinishedLoading(worker);break;case 9:Module[d.handler](...d.args);break;default:if(cmd)err(`worker sent an unknown command ${cmd}`)}};worker.onerror=e=>{err(`worker sent an error! ${e.filename}:${e.lineno}: ${e.message}`);throw e};var handlers=[];for(var handler of["onExit","onAbort","print","printErr"])if(Module.propertyIsEnumerable(handler))handlers.push(handler);worker.postMessage({cmd:1,handlers,wasmMemory,wasmModule,pcLocalFile:globalThis.__pcLocalFile||null,pcSmoothGate:Module["pcSmoothGate"]||null,pcGrandPrixPacing:!!Module["pcGrandPrixPacing"],pcShaderTitle:Module["pcShaderTitle"]||null,pcSmooth:!!Module["pcSmooth"],pcGpuTrace:!!Module["pcGpuTrace"],pcAlignmentTest:!!Module["pcAlignmentTest"],pcReplayProfile:Module["pcReplayProfile"]||null,pcMobileLimits:!!Module["pcMobileLimits"],pcSoftSwizzle:!!Module["pcSoftSwizzle"],pcLowMem:!!Module["pcLowMem"],pcLazyShader:!!Module["pcLazyShader"],pcLoadPace:!!Module["pcLoadPace"],pcPresent30:!!Module["pcPresent30"],pcReusePipelines:!!Module.pcReusePipelines,pcIsolatedPace:!!Module.pcIsolatedPace,pcPacedGpu:!!Module["pcPacedGpu"],pcCompactShaderCache:!!Module.pcCompactShaderCache,pcLeanShaders:!!Module["pcLeanShaders"],pcShaderTrace:!!Module["pcShaderTrace"],pcAttachmentFix:!!Module["pcAttachmentFix"],pcRaceLoadSerial:!!Module.pcRaceLoadSerial,pcSerialCompile:!!Module["pcSerialCompile"],pcBindingFix:!!Module["pcBindingFix"],pcViewless:!!Module["pcViewless"],pcSurface:!!Module.pcSurface,pcTexPool:!!Module.pcTexPool,pcMipDrop:!!Module.pcMipDrop,pcColorProbe:!!Module.pcColorProbe,pcNoRg11:!!Module.pcNoRg11,pcTransfer:!!Module.pcTransfer,pcDrawProbe:!!Module.pcDrawProbe,pcQueueGuard:!!Module.pcQueueGuard,pcRetireAfterFence:!!Module.pcRetireAfterFence,pcFrameProbe:Module.pcFrameProbe||null,pcFreezeShared:Module.pcFreezeShared||null,pcCaptureOps:!!Module.pcCaptureOps,pcBurstGuard:!!Module["pcBurstGuard"]})}),async loadWasmModuleToAllWorkers(){if(ENVIRONMENT_IS_PTHREAD)return;let pthreadPoolReady=Promise.all(PThread.unusedWorkers.map(PThread.loadWasmModuleToWorker));return pthreadPoolReady},allocateUnusedWorker(){var worker;var pthreadMainJs=_scriptName;worker=new Worker(pthreadMainJs,{name:"em-pthread"});PThread.unusedWorkers.push(worker);return worker},getNewWorker(){if(PThread.unusedWorkers.length==0){var newWorker=PThread.allocateUnusedWorker();PThread.loadWasmModuleToWorker(newWorker)}return PThread.unusedWorkers.pop()}};var onPostRuns=[];function establishStackSpace(pthread_ptr){var stackHigh=HEAPU32[pthread_ptr+48>>2];var stackSize=HEAPU32[pthread_ptr+52>>2];var stackLow=stackHigh-stackSize;_emscripten_stack_set_limits(stackHigh,stackLow);stackRestore(stackHigh)}var runtimeKeepalivePush=()=>{runtimeKeepaliveCounter+=1};var Asyncify={instrumentWasmImports(imports){var importPattern=/^(invoke_.*|__asyncjs__.*)$/;for(let[x,original]of Object.entries(imports))if(typeof original==="function"){let isAsyncifyImport=original.isAsync||importPattern.test(x);if(isAsyncifyImport)imports[x]=original=new WebAssembly.Suspending(original)}},instrumentWasmExports(exports){var exportPattern=/^(main|__main_argc_argv)$/;Asyncify.asyncExports=new Set;var ret={};for(let[x,original]of Object.entries(exports))if(typeof original==="function"){let isAsyncifyExport=exportPattern.test(x);if(isAsyncifyExport){Asyncify.asyncExports.add(original);original=Asyncify.makeAsyncFunction(original)}ret[x]=original}else ret[x]=original;return ret},asyncExports:null,isAsyncExport(func){return Asyncify.asyncExports?.has(func)},handleAsync:async startAsync=>{runtimeKeepalivePush();try{return await startAsync()}finally{runtimeKeepalivePop()}},handleSleep:startAsync=>Asyncify.handleAsync(()=>new Promise(startAsync)),makeAsyncFunction(original){return WebAssembly.promising(original)}};var wasmTableMirror=[];var getWasmTableEntry=funcPtr=>{var func=wasmTableMirror[funcPtr];if(!func){wasmTableMirror[funcPtr]=func=wasmTable.get(funcPtr);if(Asyncify.isAsyncExport(func))wasmTableMirror[funcPtr]=func=Asyncify.makeAsyncFunction(func)}return func};var invokeEntryPoint=async(ptr,arg)=>{runtimeKeepaliveCounter=0;noExitRuntime=0;var result=Asyncify.makeAsyncFunction(getWasmTableEntry(ptr))(arg);result=await result;(function(result){if(keepRuntimeAlive()){EXITSTATUS=result;return}__emscripten_thread_exit(result)})(result)};var noExitRuntime=true;var registerTLSInit=tlsInitFunc=>PThread.tlsInitFunctions.push(tlsInitFunc);var lengthBytesUTF8=str=>{var len=0;for(var i=0;i<str.length;++i){var u=str.codePointAt(i);if(u<=127)len++;else if(u<=2047)len+=2;else if(u<=65535)len+=3;else{len+=4;i++}}return len};var stringToUTF8Array=(str,heap,outIdx,maxBytesToWrite)=>{if(!(maxBytesToWrite>0))return 0;var startIdx=outIdx;var endIdx=outIdx+maxBytesToWrite-1;for(var i=0;i<str.length;++i){var u=str.codePointAt(i);if(u<=127){if(outIdx>=endIdx)break;heap[outIdx++]=u}else if(u<=2047){if(outIdx+1>=endIdx)break;heap[outIdx++]=192|u>>6;heap[outIdx++]=128|u&63}else if(u<=65535){if(outIdx+2>=endIdx)break;heap[outIdx++]=224|u>>12;heap[outIdx++]=128|u>>6&63;heap[outIdx++]=128|u&63}else{if(outIdx+3>=endIdx)break;heap[outIdx++]=240|u>>18;heap[outIdx++]=128|u>>12&63;heap[outIdx++]=128|u>>6&63;heap[outIdx++]=128|u&63;i++}}heap[outIdx]=0;return outIdx-startIdx};var stringToUTF8=(str,outPtr,maxBytesToWrite)=>stringToUTF8Array(str,HEAPU8,outPtr,maxBytesToWrite);var stringToNewUTF8=str=>{var size=lengthBytesUTF8(str)+1;var ret=_malloc(size);if(ret)stringToUTF8(str,ret,size);return ret};var ___assert_fail=(condition,filename,line,func)=>abort(`Assertion failed: ${UTF8ToString(condition)}, at: `+[filename?UTF8ToString(filename):"unknown filename",line,func?UTF8ToString(func):"unknown function"]);var ___call_sighandler=(fp,sig)=>getWasmTableEntry(fp)(sig);const EINVAL=28;const ENOSYS=52;function pthreadCreateProxied(pthread_ptr,attr,startRoutine,arg){if(ENVIRONMENT_IS_PTHREAD)return proxyToMainThread(2,0,1,pthread_ptr,attr,startRoutine,arg);return ___pthread_create_js(pthread_ptr,attr,startRoutine,arg)}var _emscripten_has_threading_support=()=>!!globalThis.SharedArrayBuffer;var ___pthread_create_js=(pthread_ptr,attr,startRoutine,arg)=>{if(!_emscripten_has_threading_support())return 6;var transferList=[];var error=0;var transferredCanvasNames=attr?HEAPU32[attr+40>>2]:0;transferredCanvasNames=UTF8ToString(transferredCanvasNames).trim();transferredCanvasNames=transferredCanvasNames?transferredCanvasNames.split(","):[];var offscreenCanvases={};var moduleCanvasId=Module["canvas"]?.id??"";for(var name of transferredCanvasNames){name=name.trim();var offscreenCanvasInfo;try{if(name=="#canvas"){if(!Module["canvas"]){err(`pthread_create: could not find canvas with ID "${name}" to transfer to thread!`);error=EINVAL;break}name=Module["canvas"].id}if(GL.offscreenCanvases[name]){offscreenCanvasInfo=GL.offscreenCanvases[name];GL.offscreenCanvases[name]=null;if(Module["canvas"]instanceof OffscreenCanvas&&name===Module["canvas"].id)Module["canvas"]=null}else if(!ENVIRONMENT_IS_PTHREAD){var canvas=Module["canvas"]&&Module["canvas"].id===name?Module["canvas"]:document.querySelector(name);if(!canvas){err(`pthread_create: could not find canvas with ID "${name}" to transfer to thread!`);error=EINVAL;break}if(canvas.controlTransferredOffscreen){err(`pthread_create: cannot transfer canvas with ID "${name}" to thread, since the current thread does not have control over it!`);error=63;break}if(canvas.transferControlToOffscreen){if(!canvas.canvasSharedPtr){canvas.canvasSharedPtr=_malloc(12);HEAP32[canvas.canvasSharedPtr>>2]=canvas.width;HEAP32[canvas.canvasSharedPtr+4>>2]=canvas.height;HEAPU32[canvas.canvasSharedPtr+8>>2]=0}offscreenCanvasInfo={offscreenCanvas:canvas.transferControlToOffscreen(),canvasSharedPtr:canvas.canvasSharedPtr,id:canvas.id};canvas.controlTransferredOffscreen=true}else{err(`pthread_create: cannot transfer control of canvas "${name}" to pthread, because current browser does not support OffscreenCanvas!`);err("pthread_create: Build with -sOFFSCREEN_FRAMEBUFFER to enable fallback proxying of GL commands from pthread to main thread.");return ENOSYS}}if(offscreenCanvasInfo){transferList.push(offscreenCanvasInfo.offscreenCanvas);offscreenCanvases[offscreenCanvasInfo.id]=offscreenCanvasInfo}}catch(e){err(`pthread_create: failed to transfer control of canvas "${name}" to OffscreenCanvas! Error: ${e}`);return EINVAL}}if(ENVIRONMENT_IS_PTHREAD&&(!transferList.length||error))return pthreadCreateProxied(pthread_ptr,attr,startRoutine,arg);if(error)return error;for(var canvas of Object.values(offscreenCanvases))HEAPU32[canvas.canvasSharedPtr+8>>2]=pthread_ptr;var threadParams={startRoutine,pthread_ptr,arg,moduleCanvasId,offscreenCanvases,transferList};if(ENVIRONMENT_IS_PTHREAD){threadParams.cmd=5;postMessage(threadParams,transferList);return 0}return spawnThread(threadParams)};var ___syscall_getegid32=()=>0;var ___syscall_geteuid32=()=>0;var ___syscall_getgid32=()=>0;var ___syscall_getuid32=()=>0;var __abort_js=()=>abort("");var __emscripten_init_main_thread_js=tb=>{var can_block=!ENVIRONMENT_IS_WEB;try{Atomics.wait(HEAP32,0,0,0);can_block=true}catch(e){}__emscripten_thread_init(tb,!ENVIRONMENT_IS_WORKER,1,can_block,262144,false);PThread.threadInitTLS()};var __emscripten_notify_mailbox_postmessage=(targetThread,currThreadId)=>{if(targetThread==currThreadId)setTimeout(checkMailbox);else if(ENVIRONMENT_IS_PTHREAD)postMessage({targetThread,cmd:4});else{var worker=PThread.pthreads[targetThread];if(!worker)return;worker.postMessage({cmd:4})}};var proxiedJSCallArgs=[];var __emscripten_receive_on_main_thread_js=(funcIndex,emAsmAddr,callingThread,bufSize,args,ctx,ctxArgs)=>{proxiedJSCallArgs.length=0;var b=args>>3;var end=args+bufSize>>3;while(b<end){var arg;if(HEAP64[b++])arg=HEAP64[b++];else arg=HEAPF64[b++];proxiedJSCallArgs.push(arg)}var func=emAsmAddr?ASM_CONSTS[emAsmAddr]:proxiedFunctionTable[funcIndex];PThread.currentProxiedOperationCallerThread=callingThread;var rtn=func(...proxiedJSCallArgs);PThread.currentProxiedOperationCallerThread=0;var coerceRtn=rtn=>rtn;if(ctx){Promise.resolve(rtn).then(resolvedRtn=>__emscripten_run_js_on_main_thread_done(ctx,ctxArgs,coerceRtn(resolvedRtn),true),()=>__emscripten_run_js_on_main_thread_done(ctx,ctxArgs,0,false));return}rtn=coerceRtn(rtn);return rtn};var __emscripten_runtime_keepalive_clear=()=>{noExitRuntime=false;runtimeKeepaliveCounter=0};var __emscripten_thread_cleanup=thread=>{if(!ENVIRONMENT_IS_PTHREAD)cleanupThread(thread);else postMessage({cmd:6,thread})};var __emscripten_thread_set_strongref=()=>{};var bigintToI53Checked=num=>num<-9007199254740992||num>9007199254740992?NaN:Number(num);function __gmtime_js(time,tmPtr){time=bigintToI53Checked(time);var date=new Date(time*1e3);if(isNaN(date.getTime()))return 1;HEAP32[tmPtr>>2]=date.getUTCSeconds();HEAP32[tmPtr+4>>2]=date.getUTCMinutes();HEAP32[tmPtr+8>>2]=date.getUTCHours();HEAP32[tmPtr+12>>2]=date.getUTCDate();HEAP32[tmPtr+16>>2]=date.getUTCMonth();HEAP32[tmPtr+20>>2]=date.getUTCFullYear()-1900;HEAP32[tmPtr+24>>2]=date.getUTCDay();var start=Date.UTC(date.getUTCFullYear(),0,1,0,0,0,0);var yday=(date.getTime()-start)/864e5|0;HEAP32[tmPtr+28>>2]=yday;return 0}var MONTH_DAYS_LEAP_CUMULATIVE=[0,31,60,91,121,152,182,213,244,274,305,335];var MONTH_DAYS_REGULAR_CUMULATIVE=[0,31,59,90,120,151,181,212,243,273,304,334];var isLeapYear=year=>year%4===0&&(year%100!==0||year%400===0);var ydayFromDate=date=>{var leap=isLeapYear(date.getFullYear());var monthDaysCumulative=leap?MONTH_DAYS_LEAP_CUMULATIVE:MONTH_DAYS_REGULAR_CUMULATIVE;var yday=monthDaysCumulative[date.getMonth()]+date.getDate()-1;return yday};function __localtime_js(time,tmPtr){time=bigintToI53Checked(time);var date=new Date(time*1e3);if(isNaN(date.getTime()))return 1;HEAP32[tmPtr>>2]=date.getSeconds();HEAP32[tmPtr+4>>2]=date.getMinutes();HEAP32[tmPtr+8>>2]=date.getHours();HEAP32[tmPtr+12>>2]=date.getDate();HEAP32[tmPtr+16>>2]=date.getMonth();HEAP32[tmPtr+20>>2]=date.getFullYear()-1900;HEAP32[tmPtr+24>>2]=date.getDay();var yday=ydayFromDate(date)|0;HEAP32[tmPtr+28>>2]=yday;HEAP32[tmPtr+36>>2]=-date.getTimezoneOffset()*60;var start=new Date(date.getFullYear(),0,1);var summerOffset=new Date(date.getFullYear(),6,1).getTimezoneOffset();var winterOffset=start.getTimezoneOffset();var dst=(summerOffset!=winterOffset&&date.getTimezoneOffset()==Math.min(winterOffset,summerOffset))|0;HEAP32[tmPtr+32>>2]=dst;return 0}var timers=new Map;var timeOrigin=performance.timeOrigin;var _emscripten_get_now=()=>timeOrigin+performance.now();function __setitimer_js(which,timeout_ms){if(ENVIRONMENT_IS_PTHREAD)return proxyToMainThread(3,0,1,which,timeout_ms);if(timers.has(which)){clearTimeout(timers.get(which));timers.delete(which)}if(!timeout_ms)return 0;var id=setTimeout(()=>{timers.delete(which);callUserCallback(__emscripten_timeout,which,_emscripten_get_now())},timeout_ms);timers.set(which,id);return 0}function __timegm_js(tmPtr){var ret=(()=>{var time=Date.UTC(HEAP32[tmPtr+20>>2]+1900,HEAP32[tmPtr+16>>2],HEAP32[tmPtr+12>>2],HEAP32[tmPtr+8>>2],HEAP32[tmPtr+4>>2],HEAP32[tmPtr>>2],0);var date=new Date(time);if(isNaN(date.getTime()))return-1;HEAP32[tmPtr+24>>2]=date.getUTCDay();var start=Date.UTC(date.getUTCFullYear(),0,1,0,0,0,0);var yday=(date.getTime()-start)/864e5|0;HEAP32[tmPtr+28>>2]=yday;return date.getTime()/1e3})();return BigInt(ret)}var __tzset_js=(timezone,daylight,std_name,dst_name)=>{var currentYear=(new Date).getFullYear();var winter=new Date(currentYear,0,1);var summer=new Date(currentYear,6,1);var winterOffset=winter.getTimezoneOffset();var summerOffset=summer.getTimezoneOffset();var stdTimezoneOffset=Math.max(winterOffset,summerOffset);HEAPU32[timezone>>2]=stdTimezoneOffset*60;HEAP32[daylight>>2]=Number(winterOffset!=summerOffset);var extractZone=timezoneOffset=>{var sign=timezoneOffset>=0?"-":"+";var absOffset=Math.abs(timezoneOffset);var hours=String(Math.floor(absOffset/60)).padStart(2,"0");var minutes=String(absOffset%60).padStart(2,"0");return`UTC${sign}${hours}${minutes}`};var winterName=extractZone(winterOffset);var summerName=extractZone(summerOffset);if(summerOffset<winterOffset){stringToUTF8(winterName,std_name,17);stringToUTF8(summerName,dst_name,17)}else{stringToUTF8(winterName,dst_name,17);stringToUTF8(summerName,std_name,17)}};var wasmFSPreloadedFiles=[];var __wasmfs_copy_preloaded_file_data=(index,buffer)=>HEAPU8.set(wasmFSPreloadedFiles[index].fileData,buffer);var wasmFSPreloadedDirs=[];var __wasmfs_get_num_preloaded_dirs=()=>wasmFSPreloadedDirs.length;var wasmFSPreloadingFlushed=false;var __wasmfs_get_num_preloaded_files=()=>{wasmFSPreloadingFlushed=true;return wasmFSPreloadedFiles.length};var __wasmfs_get_preloaded_child_path=(index,childNameBuffer)=>{var s=wasmFSPreloadedDirs[index].childName;var len=lengthBytesUTF8(s)+1;stringToUTF8(s,childNameBuffer,len)};var __wasmfs_get_preloaded_file_mode=index=>wasmFSPreloadedFiles[index].mode;var __wasmfs_get_preloaded_file_size=index=>wasmFSPreloadedFiles[index].fileData.length;var __wasmfs_get_preloaded_parent_path=(index,parentPathBuffer)=>{var s=wasmFSPreloadedDirs[index].parentPath;var len=lengthBytesUTF8(s)+1;stringToUTF8(s,parentPathBuffer,len)};var __wasmfs_get_preloaded_path_name=(index,fileNameBuffer)=>{var s=wasmFSPreloadedFiles[index].pathName;var len=lengthBytesUTF8(s)+1;stringToUTF8(s,fileNameBuffer,len)};var wasmFS$backends={};var __wasmfs_jsimpl_alloc_file=(backend,file)=>wasmFS$backends[backend].allocFile(file);var __wasmfs_jsimpl_free_file=(backend,file)=>wasmFS$backends[backend].freeFile(file);var __wasmfs_jsimpl_get_size=(backend,file)=>wasmFS$backends[backend].getSize(file);function __wasmfs_jsimpl_read(backend,file,buffer,length,offset){offset=bigintToI53Checked(offset);if(!wasmFS$backends[backend].read)return-EINVAL;return wasmFS$backends[backend].read(file,buffer,length,offset)}function __wasmfs_jsimpl_set_size(backend,file,size){size=bigintToI53Checked(size);return wasmFS$backends[backend].setSize(file,size)}function __wasmfs_jsimpl_write(backend,file,buffer,length,offset){offset=bigintToI53Checked(offset);if(!wasmFS$backends[backend].write)return-EINVAL;return wasmFS$backends[backend].write(file,buffer,length,offset)}const EIO=29;class HandleAllocator{allocated=[void 0];freelist=[];get(id){return this.allocated[id]}has(id){return this.allocated[id]!==void 0}allocate(handle){var id=this.freelist.pop()??this.allocated.length;this.allocated[id]=handle;return id}free(id){this.allocated[id]=void 0;this.freelist.push(id)}}var wasmfsOPFSAccessHandles=new HandleAllocator;var wasmfsOPFSProxyFinish=ctx=>{_emscripten_proxy_finish(ctx)};var __wasmfs_opfs_close_access=async(ctx,accessID,errPtr)=>{let accessHandle=wasmfsOPFSAccessHandles.get(accessID);try{await accessHandle.close()}catch{let err=-EIO;HEAP32[errPtr>>2]=err}wasmfsOPFSAccessHandles.free(accessID);wasmfsOPFSProxyFinish(ctx)};var wasmfsOPFSBlobs=new HandleAllocator;var __wasmfs_opfs_close_blob=blobID=>{wasmfsOPFSBlobs.free(blobID)};var __wasmfs_opfs_flush_access=async(ctx,accessID,errPtr)=>{let accessHandle=wasmfsOPFSAccessHandles.get(accessID);try{await accessHandle.flush()}catch{let err=-EIO;HEAP32[errPtr>>2]=err}wasmfsOPFSProxyFinish(ctx)};var wasmfsOPFSDirectoryHandles=new HandleAllocator;var __wasmfs_opfs_free_directory=dirID=>{wasmfsOPFSDirectoryHandles.free(dirID)};var wasmfsOPFSFileHandles=new HandleAllocator;var __wasmfs_opfs_free_file=fileID=>{wasmfsOPFSFileHandles.free(fileID)};var wasmfsOPFSGetOrCreateDir=async(parent,name,create)=>{let parentHandle=wasmfsOPFSDirectoryHandles.get(parent);let childHandle;try{childHandle=await parentHandle.getDirectoryHandle(name,{create})}catch(e){if(e.name==="NotFoundError")return-20;if(e.name==="TypeMismatchError")return-54;return-EIO}return wasmfsOPFSDirectoryHandles.allocate(childHandle)};var wasmfsOPFSGetOrCreateFile=async(parent,name,create)=>{let parentHandle=wasmfsOPFSDirectoryHandles.get(parent);let fileHandle;try{fileHandle=await parentHandle.getFileHandle(name,{create})}catch(e){if(e.name==="NotFoundError")return-20;if(e.name==="TypeMismatchError")return-31;return-EIO}return wasmfsOPFSFileHandles.allocate(fileHandle)};var __wasmfs_opfs_get_child=async(ctx,parent,namePtr,childTypePtr,childIDPtr)=>{let name=UTF8ToString(namePtr);let childType=1;let childID=await wasmfsOPFSGetOrCreateFile(parent,name,false);if(childID==-31){childType=2;childID=await wasmfsOPFSGetOrCreateDir(parent,name,false)}HEAP32[childTypePtr>>2]=childType;HEAP32[childIDPtr>>2]=childID;wasmfsOPFSProxyFinish(ctx)};var stringToUTF8OnStack=str=>{var size=lengthBytesUTF8(str)+1;var ret=stackAlloc(size);stringToUTF8(str,ret,size);return ret};var __wasmfs_opfs_get_entries=async(ctx,dirID,entriesPtr,errPtr)=>{let dirHandle=wasmfsOPFSDirectoryHandles.get(dirID);try{let iter=dirHandle.entries();for(let entry;entry=await iter.next(),!entry.done;){let[name,child]=entry.value;let sp=stackSave();let namePtr=stringToUTF8OnStack(name);let type=child.kind=="file"?1:2;__wasmfs_opfs_record_entry(entriesPtr,namePtr,type);stackRestore(sp)}}catch{let err=-EIO;HEAP32[errPtr>>2]=err}wasmfsOPFSProxyFinish(ctx)};var __wasmfs_opfs_get_size_access=async(ctx,accessID,sizePtr)=>{let accessHandle=wasmfsOPFSAccessHandles.get(accessID);let size;try{size=await accessHandle.getSize()}catch{size=-EIO}HEAP64[sizePtr>>3]=BigInt(size);wasmfsOPFSProxyFinish(ctx)};function __wasmfs_opfs_get_size_blob(blobID){var ret=(()=>wasmfsOPFSBlobs.get(blobID).size)();return BigInt(ret)}var __wasmfs_opfs_get_size_file=async(ctx,fileID,sizePtr)=>{let fileHandle=wasmfsOPFSFileHandles.get(fileID);let size;try{size=(await fileHandle.getFile()).size}catch{size=-EIO}HEAP64[sizePtr>>3]=BigInt(size);wasmfsOPFSProxyFinish(ctx)};var __wasmfs_opfs_init_root_directory=async ctx=>{if(wasmfsOPFSDirectoryHandles.allocated.length==1){let root=await navigator.storage.getDirectory();wasmfsOPFSDirectoryHandles.allocated.push(root)}wasmfsOPFSProxyFinish(ctx)};var __wasmfs_opfs_insert_directory=async(ctx,parent,namePtr,childIDPtr)=>{let name=UTF8ToString(namePtr);let childID=await wasmfsOPFSGetOrCreateDir(parent,name,true);HEAP32[childIDPtr>>2]=childID;wasmfsOPFSProxyFinish(ctx)};var __wasmfs_opfs_insert_file=async(ctx,parent,namePtr,childIDPtr)=>{let name=UTF8ToString(namePtr);let childID=await wasmfsOPFSGetOrCreateFile(parent,name,true);HEAP32[childIDPtr>>2]=childID;wasmfsOPFSProxyFinish(ctx)};var __wasmfs_opfs_move_file=async(ctx,fileID,newParentID,namePtr,errPtr)=>{let name=UTF8ToString(namePtr);let fileHandle=wasmfsOPFSFileHandles.get(fileID);let newDirHandle=wasmfsOPFSDirectoryHandles.get(newParentID);try{await fileHandle.move(newDirHandle,name)}catch{let err=-EIO;HEAP32[errPtr>>2]=err}wasmfsOPFSProxyFinish(ctx)};var wasmfsOPFSModeSupported;var wasmfsOPFSCreateSyncAccessHandle=async fileHandle=>{if(wasmfsOPFSModeSupported??=await async function(){let modeRead=false;const options={get mode(){modeRead=true;return"readwrite-unsafe"}};try{let handle=await fileHandle.createSyncAccessHandle(options);await handle.close()}catch(e){if(e.name==="TypeError")return false}return modeRead}())return fileHandle.createSyncAccessHandle({mode:"readwrite-unsafe"});return fileHandle.createSyncAccessHandle()};var __wasmfs_opfs_open_access=async(ctx,fileID,accessIDPtr)=>{let fileHandle=wasmfsOPFSFileHandles.get(fileID);let accessID;try{let accessHandle;accessHandle=await wasmfsOPFSCreateSyncAccessHandle(fileHandle);accessID=wasmfsOPFSAccessHandles.allocate(accessHandle)}catch(e){if(e.name==="InvalidStateError"||e.name==="NoModificationAllowedError")accessID=-2;else accessID=-EIO}HEAP32[accessIDPtr>>2]=accessID;wasmfsOPFSProxyFinish(ctx)};var __wasmfs_opfs_open_blob=async(ctx,fileID,blobIDPtr)=>{let fileHandle=wasmfsOPFSFileHandles.get(fileID);let blobID;try{let blob=await fileHandle.getFile();blobID=wasmfsOPFSBlobs.allocate(blob)}catch(e){if(e.name==="NotAllowedError")blobID=-2;else blobID=-EIO}HEAP32[blobIDPtr>>2]=blobID;wasmfsOPFSProxyFinish(ctx)};var __wasmfs_opfs_open_shared_access=async(ctx,fileID,accessIDPtr)=>{let accessID=-1;if(wasmfsOPFSModeSupported!==false){let fileHandle=wasmfsOPFSFileHandles.get(fileID);try{let accessHandle=await wasmfsOPFSCreateSyncAccessHandle(fileHandle);if(wasmfsOPFSModeSupported)accessID=wasmfsOPFSAccessHandles.allocate(accessHandle);else await accessHandle.close()}catch(e){}}HEAP32[accessIDPtr>>2]=accessID;wasmfsOPFSProxyFinish(ctx)};function __wasmfs_opfs_read_access(accessID,bufPtr,len,pos){pos=bigintToI53Checked(pos);let accessHandle=wasmfsOPFSAccessHandles.get(accessID);let data=HEAPU8.subarray(bufPtr,bufPtr+len);try{return accessHandle.read(data,{at:pos})}catch(e){if(e.name=="TypeError")return-EINVAL;return-EIO}}const EFAULT=21;async function __wasmfs_opfs_read_blob(ctx,blobID,bufPtr,len,pos,nreadPtr){pos=bigintToI53Checked(pos);let blob=wasmfsOPFSBlobs.get(blobID);let slice=blob.slice(pos,pos+len);let nread=0;try{let buf=await slice.arrayBuffer();let data=new Uint8Array(buf);HEAPU8.set(data,bufPtr);nread+=data.length}catch(e){if(e instanceof RangeError)nread=-EFAULT;else nread=-EIO}HEAP32[nreadPtr>>2]=nread;wasmfsOPFSProxyFinish(ctx)}var __wasmfs_opfs_remove_child=async(ctx,dirID,namePtr,errPtr)=>{let name=UTF8ToString(namePtr);let dirHandle=wasmfsOPFSDirectoryHandles.get(dirID);try{await dirHandle.removeEntry(name)}catch{let err=-EIO;HEAP32[errPtr>>2]=err}wasmfsOPFSProxyFinish(ctx)};async function __wasmfs_opfs_set_size_access(ctx,accessID,size,errPtr){size=bigintToI53Checked(size);let accessHandle=wasmfsOPFSAccessHandles.get(accessID);try{await accessHandle.truncate(size)}catch{let err=-EIO;HEAP32[errPtr>>2]=err}wasmfsOPFSProxyFinish(ctx)}async function __wasmfs_opfs_set_size_file(ctx,fileID,size,errPtr){size=bigintToI53Checked(size);let fileHandle=wasmfsOPFSFileHandles.get(fileID);try{let writable=await fileHandle.createWritable({keepExistingData:true});await writable.truncate(size);await writable.close()}catch{let err=-EIO;HEAP32[errPtr>>2]=err}wasmfsOPFSProxyFinish(ctx)}function __wasmfs_opfs_write_access(accessID,bufPtr,len,pos){pos=bigintToI53Checked(pos);let accessHandle=wasmfsOPFSAccessHandles.get(accessID);let data=HEAPU8.subarray(bufPtr,bufPtr+len);try{return accessHandle.write(data,{at:pos})}catch(e){if(e.name=="TypeError")return-EINVAL;return-EIO}}var FS_stdin_getChar_buffer=[];var intArrayFromString=(stringy,dontAddNull,length)=>{var len=length>0?length:lengthBytesUTF8(stringy)+1;var u8array=new Array(len);var numBytesWritten=stringToUTF8Array(stringy,u8array,0,u8array.length);if(dontAddNull)u8array.length=numBytesWritten;return u8array};var FS_stdin_getChar=()=>{if(!FS_stdin_getChar_buffer.length){var result=null;if(globalThis.window?.prompt){result=window.prompt("Input: ");if(result!==null)result+="\n"}if(!result)return null;FS_stdin_getChar_buffer=intArrayFromString(result,true)}return FS_stdin_getChar_buffer.shift()};var __wasmfs_stdin_get_char=()=>{var c=FS_stdin_getChar();if(typeof c==="number")return c;return-1};var __wasmfs_thread_utils_heartbeat=queue=>{var intervalID=setInterval(()=>{if(ABORT)clearInterval(intervalID);else _emscripten_proxy_execute_queue(queue)},50)};const __WASI_CLOCKID_REALTIME=0;var checkWasiClock=clock_id=>clock_id>=__WASI_CLOCKID_REALTIME&&clock_id<=3;const nowIsMonotonic=1;var _emscripten_date_now=()=>Date.now();function _clock_time_get(clk_id,ignored_precision,ptime){ignored_precision=bigintToI53Checked(ignored_precision);if(!checkWasiClock(clk_id))return EINVAL;var now;if(clk_id===__WASI_CLOCKID_REALTIME)now=_emscripten_date_now();else if(nowIsMonotonic)now=_emscripten_get_now();else return ENOSYS;var nsec=Math.round(now*1e6);HEAP64[ptime>>3]=BigInt(nsec);return 0}var readEmAsmArgsArray=[];var readEmAsmArgs=(sigPtr,buf)=>{readEmAsmArgsArray.length=0;var ch;while(ch=HEAPU8[sigPtr++]){var wide=ch!=105;wide&=ch!=112;buf+=wide&&buf%8?4:0;readEmAsmArgsArray.push(ch==112?HEAPU32[buf>>2]:ch==106?HEAP64[buf>>3]:ch==105?HEAP32[buf>>2]:HEAPF64[buf>>3]);buf+=wide?8:4}return readEmAsmArgsArray};var runMainThreadEmAsm=(emAsmAddr,sigPtr,argbuf,sync)=>{var args=readEmAsmArgs(sigPtr,argbuf);if(ENVIRONMENT_IS_PTHREAD)return proxyToMainThread(0,emAsmAddr,sync,...args);return ASM_CONSTS[emAsmAddr](...args)};var _emscripten_asm_const_async_on_main_thread=(emAsmAddr,sigPtr,argbuf)=>runMainThreadEmAsm(emAsmAddr,sigPtr,argbuf,0);var _emscripten_check_blocking_allowed=()=>{};var _emscripten_err=str=>err(UTF8ToString(str));var _emscripten_exit_with_live_runtime=()=>{runtimeKeepalivePush();throw"unwind"};var jsStackTrace=()=>(new Error).stack.toString();var getCallstack=flags=>{var callstack=jsStackTrace();var lines=callstack.split("\n");callstack="";var firefoxRe=new RegExp("\\s*(.*?)@(.*?):([0-9]+):([0-9]+)");var chromeRe=new RegExp("\\s*at (.*?) \\((.*):(.*):(.*)\\)");for(var line of lines){var symbolName="";var file="";var lineno=0;var column=0;var parts=chromeRe.exec(line);if(parts?.length==5){symbolName=parts[1];file=parts[2];lineno=parts[3];column=parts[4]}else{parts=firefoxRe.exec(line);if(parts?.length>=4){symbolName=parts[1];file=parts[2];lineno=parts[3];column=parts[4]|0}else{callstack+=line+"\n";continue}}if(symbolName=="_emscripten_log"||symbolName=="_emscripten_get_callstack"){callstack="";continue}if(flags&24){if(flags&64)file=file.substring(file.replace(/\\/g,"/").lastIndexOf("/")+1);callstack+=`    at ${symbolName} (${file}:${lineno}:${column})\n`}}callstack=callstack.replace(/\s+$/,"");return callstack};var _emscripten_get_callstack=(flags,str,maxbytes)=>{var callstack=getCallstack(flags);if(!str||maxbytes<=0)return lengthBytesUTF8(callstack)+1;var bytesWrittenExcludingNull=stringToUTF8(callstack,str,maxbytes);return bytesWrittenExcludingNull+1};var getHeapMax=()=>HEAPU8.length;var _emscripten_get_heap_max=()=>getHeapMax();var _emscripten_has_asyncify=()=>2;var _emscripten_num_logical_cores=()=>navigator["hardwareConcurrency"];var _emscripten_out=str=>out(UTF8ToString(str));var abortOnCannotGrowMemory=()=>{abort("OOM")};var _emscripten_resize_heap=requestedSize=>{HEAPU8.length;requestedSize>>>=0;abortOnCannotGrowMemory()};var maybeCStringToJsString=cString=>cString>2?UTF8ToString(cString):cString;var specialHTMLTargets=[0,globalThis.document??0,globalThis.window??0];var findCanvasEventTarget=target=>{target=maybeCStringToJsString(target);return GL.offscreenCanvases[target.slice(1)]||target=="canvas"&&Object.values(GL.offscreenCanvases)[0]||specialHTMLTargets[target]||globalThis.document?.querySelector(target)};var setOffscreenCanvasSizeOnTargetThread=(targetThread,targetCanvas,width,height)=>{targetCanvas=targetCanvas?UTF8ToString(targetCanvas):"";var targetCanvasPtr=targetCanvas?stringToNewUTF8(targetCanvas):0;__emscripten_set_offscreencanvas_size_on_thread(targetThread,targetCanvasPtr,width,height)};var setCanvasElementSizeCallingThread=(target,width,height)=>{var canvas=findCanvasEventTarget(target);if(!canvas)return-4;if(canvas.canvasSharedPtr){HEAP32[canvas.canvasSharedPtr>>2]=width;HEAP32[canvas.canvasSharedPtr+4>>2]=height}if(canvas.offscreenCanvas||!canvas.controlTransferredOffscreen){if(canvas.offscreenCanvas)canvas=canvas.offscreenCanvas;var autoResizeViewport=false;if(canvas.GLctxObject?.GLctx){var prevViewport=canvas.GLctxObject.GLctx.getParameter(2978);autoResizeViewport=!prevViewport[0]&&!prevViewport[1]&&prevViewport[2]===canvas.width&&prevViewport[3]===canvas.height}canvas.width=width;canvas.height=height;if(autoResizeViewport)canvas.GLctxObject.GLctx.viewport(0,0,width,height)}else if(canvas.canvasSharedPtr){var targetThread=HEAPU32[canvas.canvasSharedPtr+8>>2];setOffscreenCanvasSizeOnTargetThread(targetThread,target,width,height);return 1}else return-4;return 0};function setCanvasElementSizeMainThread(target,width,height){if(ENVIRONMENT_IS_PTHREAD)return proxyToMainThread(4,0,1,target,width,height);return setCanvasElementSizeCallingThread(target,width,height)}var _emscripten_set_canvas_element_size=(target,width,height)=>{var canvas=findCanvasEventTarget(target);if(canvas)return setCanvasElementSizeCallingThread(target,width,height);return setCanvasElementSizeMainThread(target,width,height)};var _emscripten_unwind_to_js_event_loop=()=>{throw"unwind"};var HEAPF32;var readI53FromI64=ptr=>HEAPU32[ptr>>2]+HEAP32[ptr+4>>2]*4294967296;var writeI53ToI64=(ptr,num)=>{HEAPU32[ptr>>2]=num;var lower=HEAPU32[ptr>>2];HEAPU32[ptr+4>>2]=(num-lower)/4294967296};var WebGPU={Internals:{jsObjects:[],jsObjectInsert:(ptr,jsObject)=>{ptr>>>=0;WebGPU.Internals.jsObjects[ptr]=jsObject},bufferOnUnmaps:[],futures:[],futureInsert:(futureId,promise)=>{WebGPU.Internals.futures[futureId]=new Promise(resolve=>promise.finally(()=>resolve(futureId)))}},getJsObject:ptr=>{if(!ptr)return;ptr>>>=0;return WebGPU.Internals.jsObjects[ptr]},importJsAdapter:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateAdapter(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsBindGroup:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateBindGroup(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsBindGroupLayout:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateBindGroupLayout(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsBuffer:(buffer,parentPtr=0)=>{assert(buffer.mapState==="unmapped");var bufferPtr=_emwgpuImportBuffer(parentPtr);WebGPU.Internals.jsObjectInsert(bufferPtr,buffer);return bufferPtr},importJsCommandBuffer:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateCommandBuffer(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsCommandEncoder:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateCommandEncoder(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsComputePassEncoder:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateComputePassEncoder(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsComputePipeline:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateComputePipeline(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsDevice:(device,parentPtr=0)=>{var queuePtr=_emwgpuCreateQueue(parentPtr);var devicePtr=_emwgpuCreateDevice(parentPtr,queuePtr);WebGPU.Internals.jsObjectInsert(queuePtr,device.queue);WebGPU.Internals.jsObjectInsert(devicePtr,device);return devicePtr},importJsExternalTexture:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateExternalTexture(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsPipelineLayout:(obj,parentPtr=0)=>{var ptr=_emwgpuCreatePipelineLayout(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsQuerySet:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateQuerySet(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsQueue:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateQueue(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsRenderBundle:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateRenderBundle(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsRenderBundleEncoder:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateRenderBundleEncoder(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsRenderPassEncoder:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateRenderPassEncoder(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsRenderPipeline:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateRenderPipeline(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsSampler:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateSampler(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsShaderModule:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateShaderModule(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsSurface:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateSurface(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsTexture:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateTexture(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},importJsTextureView:(obj,parentPtr=0)=>{var ptr=_emwgpuCreateTextureView(parentPtr);WebGPU.Internals.jsObjects[ptr]=obj;return ptr},errorCallback:(callback,type,message,userdata)=>{var sp=stackSave();var messagePtr=stringToUTF8OnStack(message);getWasmTableEntry(callback)(type,messagePtr,userdata);stackRestore(sp)},iterateExtensions:(root,handlers)=>{for(var ptr=HEAPU32[root>>2];ptr;ptr=HEAPU32[ptr>>2]){var sType=HEAP32[ptr+4>>2];handlers[sType](ptr)}},setStringView:(ptr,data,length)=>{HEAPU32[ptr>>2]=data;HEAPU32[ptr+4>>2]=length},makeStringFromStringView:stringViewPtr=>{var ptr=HEAPU32[stringViewPtr>>2];var length=HEAPU32[stringViewPtr+4>>2];return UTF8ToString(ptr,length)},makeStringFromOptionalStringView:stringViewPtr=>{var ptr=HEAPU32[stringViewPtr>>2];var length=HEAPU32[stringViewPtr+4>>2];if(!ptr){if(length===0)return"";return}return UTF8ToString(ptr,length)},makeColor:ptr=>({r:HEAPF64[ptr>>3],g:HEAPF64[ptr+8>>3],b:HEAPF64[ptr+16>>3],a:HEAPF64[ptr+24>>3]}),makeExtent3D:ptr=>({width:HEAPU32[ptr>>2],height:HEAPU32[ptr+4>>2],depthOrArrayLayers:HEAPU32[ptr+8>>2]}),makeOrigin3D:ptr=>({x:HEAPU32[ptr>>2],y:HEAPU32[ptr+4>>2],z:HEAPU32[ptr+8>>2]}),makeTexelCopyTextureInfo:ptr=>({texture:WebGPU.getJsObject(HEAPU32[ptr>>2]),mipLevel:HEAPU32[ptr+4>>2],origin:WebGPU.makeOrigin3D(ptr+8),aspect:WebGPU.TextureAspect[HEAP32[ptr+20>>2]]}),makeTexelCopyBufferLayout:ptr=>{var bytesPerRow=HEAPU32[ptr+8>>2];var rowsPerImage=HEAPU32[ptr+12>>2];return{offset:readI53FromI64(ptr),bytesPerRow:bytesPerRow===4294967295?void 0:bytesPerRow,rowsPerImage:rowsPerImage===4294967295?void 0:rowsPerImage}},makeTexelCopyBufferInfo:ptr=>{var layoutPtr=ptr+0;var bufferCopyView=WebGPU.makeTexelCopyBufferLayout(layoutPtr);bufferCopyView["buffer"]=WebGPU.getJsObject(HEAPU32[ptr+16>>2]);return bufferCopyView},makePassTimestampWrites:ptr=>{if(ptr===0)return;return{querySet:WebGPU.getJsObject(HEAPU32[ptr+4>>2]),beginningOfPassWriteIndex:HEAPU32[ptr+8>>2],endOfPassWriteIndex:HEAPU32[ptr+12>>2]}},makePipelineConstants:(constantCount,constantsPtr)=>{if(!constantCount)return;var constants={};for(var i=0;i<constantCount;++i){var entryPtr=constantsPtr+24*i;var key=WebGPU.makeStringFromStringView(entryPtr+4);constants[key]=HEAPF64[entryPtr+16>>3]}return constants},makePipelineLayout:layoutPtr=>{if(!layoutPtr)return"auto";return WebGPU.getJsObject(layoutPtr)},makeComputeState:ptr=>{if(!ptr)return;var desc={module:WebGPU.getJsObject(HEAPU32[ptr+4>>2]),constants:WebGPU.makePipelineConstants(HEAPU32[ptr+16>>2],HEAPU32[ptr+20>>2]),entryPoint:WebGPU.makeStringFromOptionalStringView(ptr+8)};return desc},makeComputePipelineDesc:descriptor=>{var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),layout:WebGPU.makePipelineLayout(HEAPU32[descriptor+12>>2]),compute:WebGPU.makeComputeState(descriptor+16)};return desc},makeRenderPipelineDesc:descriptor=>{function makeBlendComponent(bdPtr){if(!bdPtr)return;return{operation:WebGPU.BlendOperation[HEAP32[bdPtr>>2]],srcFactor:WebGPU.BlendFactor[HEAP32[bdPtr+4>>2]],dstFactor:WebGPU.BlendFactor[HEAP32[bdPtr+8>>2]]}}function makeBlendState(bsPtr){if(!bsPtr)return;return{alpha:makeBlendComponent(bsPtr+12),color:makeBlendComponent(bsPtr+0)}}function makeColorState(csPtr){var format=WebGPU.TextureFormat[HEAP32[csPtr+4>>2]];return format?{format,blend:makeBlendState(HEAPU32[csPtr+8>>2]),writeMask:HEAPU32[csPtr+16>>2]}:void 0}function makeColorStates(count,csArrayPtr){var states=[];for(var i=0;i<count;++i)states.push(makeColorState(csArrayPtr+24*i));return states}function makeStencilStateFace(ssfPtr){return{compare:WebGPU.CompareFunction[HEAP32[ssfPtr>>2]],failOp:WebGPU.StencilOperation[HEAP32[ssfPtr+4>>2]],depthFailOp:WebGPU.StencilOperation[HEAP32[ssfPtr+8>>2]],passOp:WebGPU.StencilOperation[HEAP32[ssfPtr+12>>2]]}}function makeVertexAttribute(vaPtr){return{format:WebGPU.VertexFormat[HEAP32[vaPtr+4>>2]],offset:readI53FromI64(vaPtr+8),shaderLocation:HEAPU32[vaPtr+16>>2]}}function makeVertexAttributes(count,vaArrayPtr){var vas=[];for(var i=0;i<count;++i)vas.push(makeVertexAttribute(vaArrayPtr+i*24));return vas}function makeVertexBuffer(vbPtr){if(!vbPtr)return;var stepMode=WebGPU.VertexStepMode[HEAP32[vbPtr+4>>2]];var attributeCount=HEAPU32[vbPtr+16>>2];if(!stepMode&&!attributeCount)return null;return{arrayStride:readI53FromI64(vbPtr+8),stepMode,attributes:makeVertexAttributes(attributeCount,HEAPU32[vbPtr+20>>2])}}function makeVertexBuffers(count,vbArrayPtr){if(!count)return;var vbs=[];for(var i=0;i<count;++i)vbs.push(makeVertexBuffer(vbArrayPtr+i*24));return vbs}var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),layout:WebGPU.makePipelineLayout(HEAPU32[descriptor+12>>2]),vertex:function(viPtr){if(!viPtr)return;var desc={module:WebGPU.getJsObject(HEAPU32[viPtr+4>>2]),constants:WebGPU.makePipelineConstants(HEAPU32[viPtr+16>>2],HEAPU32[viPtr+20>>2]),buffers:makeVertexBuffers(HEAPU32[viPtr+24>>2],HEAPU32[viPtr+28>>2]),entryPoint:WebGPU.makeStringFromOptionalStringView(viPtr+8)};return desc}(descriptor+16),primitive:function(psPtr){if(!psPtr)return;return{topology:WebGPU.PrimitiveTopology[HEAP32[psPtr+4>>2]],stripIndexFormat:WebGPU.IndexFormat[HEAP32[psPtr+8>>2]],frontFace:WebGPU.FrontFace[HEAP32[psPtr+12>>2]],cullMode:WebGPU.CullMode[HEAP32[psPtr+16>>2]],unclippedDepth:!!HEAPU32[psPtr+20>>2]}}(descriptor+48),depthStencil:function(dssPtr){if(!dssPtr)return;return{format:WebGPU.TextureFormat[HEAP32[dssPtr+4>>2]],depthWriteEnabled:!!HEAPU32[dssPtr+8>>2],depthCompare:WebGPU.CompareFunction[HEAP32[dssPtr+12>>2]],stencilFront:makeStencilStateFace(dssPtr+16),stencilBack:makeStencilStateFace(dssPtr+32),stencilReadMask:HEAPU32[dssPtr+48>>2],stencilWriteMask:HEAPU32[dssPtr+52>>2],depthBias:HEAP32[dssPtr+56>>2],depthBiasSlopeScale:HEAPF32[dssPtr+60>>2],depthBiasClamp:HEAPF32[dssPtr+64>>2]}}(HEAPU32[descriptor+72>>2]),multisample:function(msPtr){if(!msPtr)return;return{count:HEAPU32[msPtr+4>>2],mask:HEAPU32[msPtr+8>>2],alphaToCoverageEnabled:!!HEAPU32[msPtr+12>>2]}}(descriptor+76),fragment:function(fsPtr){if(!fsPtr)return;var desc={module:WebGPU.getJsObject(HEAPU32[fsPtr+4>>2]),constants:WebGPU.makePipelineConstants(HEAPU32[fsPtr+16>>2],HEAPU32[fsPtr+20>>2]),targets:makeColorStates(HEAPU32[fsPtr+24>>2],HEAPU32[fsPtr+28>>2]),entryPoint:WebGPU.makeStringFromOptionalStringView(fsPtr+8)};return desc}(HEAPU32[descriptor+92>>2])};return desc},fillLimitStruct:(limits,limitsOutPtr)=>{var nextInChainPtr=HEAPU32[limitsOutPtr>>2];function setLimitValueU32(name,basePtr,limitOffset,fallbackValue=0){var limitValue=limits[name]??fallbackValue;HEAPU32[basePtr+limitOffset>>2]=limitValue}function setLimitValueU64(name,basePtr,limitOffset,fallbackValue=0){var limitValue=limits[name]??fallbackValue;writeI53ToI64(basePtr+limitOffset,limitValue)}setLimitValueU32("maxTextureDimension1D",limitsOutPtr,4);setLimitValueU32("maxTextureDimension2D",limitsOutPtr,8);setLimitValueU32("maxTextureDimension3D",limitsOutPtr,12);setLimitValueU32("maxTextureArrayLayers",limitsOutPtr,16);setLimitValueU32("maxBindGroups",limitsOutPtr,20);setLimitValueU32("maxBindGroupsPlusVertexBuffers",limitsOutPtr,24);setLimitValueU32("maxBindingsPerBindGroup",limitsOutPtr,28);setLimitValueU32("maxDynamicUniformBuffersPerPipelineLayout",limitsOutPtr,32);setLimitValueU32("maxDynamicStorageBuffersPerPipelineLayout",limitsOutPtr,36);setLimitValueU32("maxSampledTexturesPerShaderStage",limitsOutPtr,40);setLimitValueU32("maxSamplersPerShaderStage",limitsOutPtr,44);setLimitValueU32("maxStorageBuffersPerShaderStage",limitsOutPtr,48);setLimitValueU32("maxStorageTexturesPerShaderStage",limitsOutPtr,52);setLimitValueU32("maxUniformBuffersPerShaderStage",limitsOutPtr,56);setLimitValueU32("minUniformBufferOffsetAlignment",limitsOutPtr,80);setLimitValueU32("minStorageBufferOffsetAlignment",limitsOutPtr,84);setLimitValueU64("maxUniformBufferBindingSize",limitsOutPtr,64);setLimitValueU64("maxStorageBufferBindingSize",limitsOutPtr,72);setLimitValueU32("maxVertexBuffers",limitsOutPtr,88);setLimitValueU64("maxBufferSize",limitsOutPtr,96);setLimitValueU32("maxVertexAttributes",limitsOutPtr,104);setLimitValueU32("maxVertexBufferArrayStride",limitsOutPtr,108);setLimitValueU32("maxInterStageShaderVariables",limitsOutPtr,112);setLimitValueU32("maxColorAttachments",limitsOutPtr,116);setLimitValueU32("maxColorAttachmentBytesPerSample",limitsOutPtr,120);setLimitValueU32("maxComputeWorkgroupStorageSize",limitsOutPtr,124);setLimitValueU32("maxComputeInvocationsPerWorkgroup",limitsOutPtr,128);setLimitValueU32("maxComputeWorkgroupSizeX",limitsOutPtr,132);setLimitValueU32("maxComputeWorkgroupSizeY",limitsOutPtr,136);setLimitValueU32("maxComputeWorkgroupSizeZ",limitsOutPtr,140);setLimitValueU32("maxComputeWorkgroupsPerDimension",limitsOutPtr,144);setLimitValueU32("maxImmediateSize",limitsOutPtr,148);if(nextInChainPtr!==0){HEAP32[nextInChainPtr+4>>2];var compatibilityModeLimitsPtr=nextInChainPtr;setLimitValueU32("maxStorageBuffersInVertexStage",compatibilityModeLimitsPtr,8,limits.maxStorageBuffersPerShaderStage);setLimitValueU32("maxStorageBuffersInFragmentStage",compatibilityModeLimitsPtr,16,limits.maxStorageBuffersPerShaderStage);setLimitValueU32("maxStorageTexturesInVertexStage",compatibilityModeLimitsPtr,12,limits.maxStorageTexturesPerShaderStage);setLimitValueU32("maxStorageTexturesInFragmentStage",compatibilityModeLimitsPtr,20,limits.maxStorageTexturesPerShaderStage)}},fillAdapterInfoStruct:(info,infoStruct)=>{HEAPU32[infoStruct+52>>2]=info.subgroupMinSize;HEAPU32[infoStruct+56>>2]=info.subgroupMaxSize;var strs=info.vendor+info.architecture+info.device+info.description;var strPtr=stringToNewUTF8(strs);var vendorLen=lengthBytesUTF8(info.vendor);WebGPU.setStringView(infoStruct+4,strPtr,vendorLen);strPtr+=vendorLen;var architectureLen=lengthBytesUTF8(info.architecture);WebGPU.setStringView(infoStruct+12,strPtr,architectureLen);strPtr+=architectureLen;var deviceLen=lengthBytesUTF8(info.device);WebGPU.setStringView(infoStruct+20,strPtr,deviceLen);strPtr+=deviceLen;var descriptionLen=lengthBytesUTF8(info.description);WebGPU.setStringView(infoStruct+28,strPtr,descriptionLen);strPtr+=descriptionLen;HEAP32[infoStruct+36>>2]=2;var adapterType=info.isFallbackAdapter?3:4;HEAP32[infoStruct+40>>2]=adapterType;HEAPU32[infoStruct+44>>2]=0;HEAPU32[infoStruct+48>>2]=0;WebGPU.iterateExtensions(infoStruct,{327739:ext=>{let configCount=0;let configsPtr=0;if(info.subgroupMatrixConfigs){configCount=info.subgroupMatrixConfigs.length;configsPtr=_malloc(configCount*28);for(const[i,cfg]of info.subgroupMatrixConfigs.entries()){const ptr=configsPtr+i*28;const componentType=WebGPU.SubgroupMatrixComponentType.indexOf(cfg.componentType);const resultComponentType=WebGPU.SubgroupMatrixComponentType.indexOf(cfg.resultComponentType);HEAP32[ptr>>2]=componentType;HEAP32[ptr+4>>2]=resultComponentType;HEAPU32[ptr+8>>2]=cfg.M;HEAPU32[ptr+12>>2]=cfg.N;HEAPU32[ptr+16>>2]=cfg.K}}HEAPU32[ext+12>>2]=configsPtr;HEAPU32[ext+8>>2]=configCount}})},AddressMode:[,"clamp-to-edge","repeat","mirror-repeat"],BlendFactor:[,"zero","one","src","one-minus-src","src-alpha","one-minus-src-alpha","dst","one-minus-dst","dst-alpha","one-minus-dst-alpha","src-alpha-saturated","constant","one-minus-constant","src1","one-minus-src1","src1-alpha","one-minus-src1-alpha"],BlendOperation:[,"add","subtract","reverse-subtract","min","max"],BufferBindingType:[,,"uniform","storage","read-only-storage"],BufferMapState:[,"unmapped","pending","mapped"],CompareFunction:[,"never","less","equal","less-equal","greater","not-equal","greater-equal","always"],CompilationInfoRequestStatus:[,"success","callback-cancelled"],ComponentSwizzle:[,"0","1","r","g","b","a"],CompositeAlphaMode:[,"opaque","premultiplied","unpremultiplied","inherit"],CullMode:[,"none","front","back"],ErrorFilter:[,"validation","out-of-memory","internal"],FeatureLevel:[,"compatibility","core"],FeatureName:{1:"core-features-and-limits",2:"depth-clip-control",3:"depth32float-stencil8",4:"texture-compression-bc",5:"texture-compression-bc-sliced-3d",6:"texture-compression-etc2",7:"texture-compression-astc",8:"texture-compression-astc-sliced-3d",9:"timestamp-query",10:"indirect-first-instance",11:"shader-f16",12:"rg11b10ufloat-renderable",13:"bgra8unorm-storage",14:"float32-filterable",15:"float32-blendable",16:"clip-distances",17:"dual-source-blending",18:"subgroups",19:"texture-formats-tier1",20:"texture-formats-tier2",21:"primitive-index",22:"texture-component-swizzle",23:"subgroup-size-control",24:"texture-compression-unaligned",25:"atomic-vec2u-min-max",327692:"chromium-experimental-unorm16-texture-formats",327729:"chromium-experimental-multi-draw-indirect",327732:"chromium-experimental-subgroup-matrix"},FilterMode:[,"nearest","linear"],FrontFace:[,"ccw","cw"],IndexFormat:[,"uint16","uint32"],InstanceFeatureName:[,"timed-wait-any","shader-source-spirv","multiple-devices-per-adapter"],LoadOp:[,"load","clear"],MipmapFilterMode:[,"nearest","linear"],OptionalBool:["false","true"],PowerPreference:[,"low-power","high-performance"],PredefinedColorSpace:[,"srgb","display-p3"],PrimitiveTopology:[,"point-list","line-list","line-strip","triangle-list","triangle-strip"],QueryType:[,"occlusion","timestamp"],SamplerBindingType:[,,"filtering","non-filtering","comparison"],Status:[,"success","error"],StencilOperation:[,"keep","zero","replace","invert","increment-clamp","decrement-clamp","increment-wrap","decrement-wrap"],StorageTextureAccess:[,,"write-only","read-only","read-write"],StoreOp:[,"store","discard"],SubgroupMatrixComponentType:[,"f32","f16","u32","i32","u8","i8"],SurfaceGetCurrentTextureStatus:[,"success-optimal","success-suboptimal","timeout","outdated","lost","error"],TextureAspect:[,"all","stencil-only","depth-only"],TextureDimension:[,"1d","2d","3d"],TextureFormat:[,"r8unorm","r8snorm","r8uint","r8sint","r16unorm","r16snorm","r16uint","r16sint","r16float","rg8unorm","rg8snorm","rg8uint","rg8sint","r32float","r32uint","r32sint","rg16unorm","rg16snorm","rg16uint","rg16sint","rg16float","rgba8unorm","rgba8unorm-srgb","rgba8snorm","rgba8uint","rgba8sint","bgra8unorm","bgra8unorm-srgb","rgb10a2uint","rgb10a2unorm","rg11b10ufloat","rgb9e5ufloat","rg32float","rg32uint","rg32sint","rgba16unorm","rgba16snorm","rgba16uint","rgba16sint","rgba16float","rgba32float","rgba32uint","rgba32sint","stencil8","depth16unorm","depth24plus","depth24plus-stencil8","depth32float","depth32float-stencil8","bc1-rgba-unorm","bc1-rgba-unorm-srgb","bc2-rgba-unorm","bc2-rgba-unorm-srgb","bc3-rgba-unorm","bc3-rgba-unorm-srgb","bc4-r-unorm","bc4-r-snorm","bc5-rg-unorm","bc5-rg-snorm","bc6h-rgb-ufloat","bc6h-rgb-float","bc7-rgba-unorm","bc7-rgba-unorm-srgb","etc2-rgb8unorm","etc2-rgb8unorm-srgb","etc2-rgb8a1unorm","etc2-rgb8a1unorm-srgb","etc2-rgba8unorm","etc2-rgba8unorm-srgb","eac-r11unorm","eac-r11snorm","eac-rg11unorm","eac-rg11snorm","astc-4x4-unorm","astc-4x4-unorm-srgb","astc-5x4-unorm","astc-5x4-unorm-srgb","astc-5x5-unorm","astc-5x5-unorm-srgb","astc-6x5-unorm","astc-6x5-unorm-srgb","astc-6x6-unorm","astc-6x6-unorm-srgb","astc-8x5-unorm","astc-8x5-unorm-srgb","astc-8x6-unorm","astc-8x6-unorm-srgb","astc-8x8-unorm","astc-8x8-unorm-srgb","astc-10x5-unorm","astc-10x5-unorm-srgb","astc-10x6-unorm","astc-10x6-unorm-srgb","astc-10x8-unorm","astc-10x8-unorm-srgb","astc-10x10-unorm","astc-10x10-unorm-srgb","astc-12x10-unorm","astc-12x10-unorm-srgb","astc-12x12-unorm","astc-12x12-unorm-srgb"],TextureSampleType:[,,"float","unfilterable-float","depth","sint","uint"],TextureViewDimension:[,"1d","2d","2d-array","cube","cube-array","3d"],ToneMappingMode:[,"standard","extended"],VertexFormat:[,"uint8","uint8x2","uint8x4","sint8","sint8x2","sint8x4","unorm8","unorm8x2","unorm8x4","snorm8","snorm8x2","snorm8x4","uint16","uint16x2","uint16x4","sint16","sint16x2","sint16x4","unorm16","unorm16x2","unorm16x4","snorm16","snorm16x2","snorm16x4","float16","float16x2","float16x4","float32","float32x2","float32x3","float32x4","uint32","uint32x2","uint32x3","uint32x4","sint32","sint32x2","sint32x3","sint32x4","unorm10-10-10-2","unorm8x4-bgra","snorm10-10-10-2"],VertexStepMode:[,"vertex","instance"],WGSLLanguageFeatureName:[,"readonly_and_readwrite_storage_textures","packed_4x8_integer_dot_product","unrestricted_pointer_parameters","pointer_composite_access","uniform_buffer_standard_layout","subgroup_id","texture_and_sampler_let","subgroup_uniformity","texture_formats_tier1","linear_indexing","immediate_address_space","buffer_view","swizzle_assignment","fragment_depth"]};var emwgpuStringToInt_DeviceLostReason={undefined:1,unknown:1,destroyed:2};function _emwgpuAdapterRequestDevice(adapterPtr,futureId,deviceLostFutureId,devicePtr,queuePtr,descriptor){futureId=bigintToI53Checked(futureId);deviceLostFutureId=bigintToI53Checked(deviceLostFutureId);var adapter=WebGPU.getJsObject(adapterPtr);var desc={};if(descriptor){var requiredFeatureCount=HEAPU32[descriptor+12>>2];if(requiredFeatureCount){var requiredFeaturesPtr=HEAPU32[descriptor+16>>2];desc["requiredFeatures"]=Array.from(HEAPU32.subarray(requiredFeaturesPtr>>2,requiredFeaturesPtr+requiredFeatureCount*4>>2),feature=>WebGPU.FeatureName[feature])}var limitsPtr=HEAPU32[descriptor+20>>2];if(limitsPtr){var nextInChainPtr=HEAPU32[limitsPtr>>2];var requiredLimits={};function setLimitU32IfDefined(name,basePtr,limitOffset,ignoreIfZero=false){var ptr=basePtr+limitOffset;var value=HEAPU32[ptr>>2];if(value!=4294967295&&(!ignoreIfZero||value!=0))requiredLimits[name]=value}function setLimitU64IfDefined(name,basePtr,limitOffset){var ptr=basePtr+limitOffset;var limitPart1=HEAPU32[ptr>>2];var limitPart2=HEAPU32[ptr+4>>2];if(limitPart1!=4294967295||limitPart2!=4294967295)requiredLimits[name]=readI53FromI64(ptr)}setLimitU32IfDefined("maxTextureDimension1D",limitsPtr,4);setLimitU32IfDefined("maxTextureDimension2D",limitsPtr,8);setLimitU32IfDefined("maxTextureDimension3D",limitsPtr,12);setLimitU32IfDefined("maxTextureArrayLayers",limitsPtr,16);setLimitU32IfDefined("maxBindGroups",limitsPtr,20);setLimitU32IfDefined("maxBindGroupsPlusVertexBuffers",limitsPtr,24);setLimitU32IfDefined("maxBindingsPerBindGroup",limitsPtr,28);setLimitU32IfDefined("maxDynamicUniformBuffersPerPipelineLayout",limitsPtr,32);setLimitU32IfDefined("maxDynamicStorageBuffersPerPipelineLayout",limitsPtr,36);setLimitU32IfDefined("maxSampledTexturesPerShaderStage",limitsPtr,40);setLimitU32IfDefined("maxSamplersPerShaderStage",limitsPtr,44);setLimitU32IfDefined("maxStorageBuffersPerShaderStage",limitsPtr,48);setLimitU32IfDefined("maxStorageTexturesPerShaderStage",limitsPtr,52);setLimitU32IfDefined("maxUniformBuffersPerShaderStage",limitsPtr,56);setLimitU32IfDefined("minUniformBufferOffsetAlignment",limitsPtr,80);setLimitU32IfDefined("minStorageBufferOffsetAlignment",limitsPtr,84);setLimitU64IfDefined("maxUniformBufferBindingSize",limitsPtr,64);setLimitU64IfDefined("maxStorageBufferBindingSize",limitsPtr,72);setLimitU32IfDefined("maxVertexBuffers",limitsPtr,88);setLimitU64IfDefined("maxBufferSize",limitsPtr,96);setLimitU32IfDefined("maxVertexAttributes",limitsPtr,104);setLimitU32IfDefined("maxVertexBufferArrayStride",limitsPtr,108);setLimitU32IfDefined("maxInterStageShaderVariables",limitsPtr,112);setLimitU32IfDefined("maxColorAttachments",limitsPtr,116);setLimitU32IfDefined("maxColorAttachmentBytesPerSample",limitsPtr,120);setLimitU32IfDefined("maxComputeWorkgroupStorageSize",limitsPtr,124);setLimitU32IfDefined("maxComputeInvocationsPerWorkgroup",limitsPtr,128);setLimitU32IfDefined("maxComputeWorkgroupSizeX",limitsPtr,132);setLimitU32IfDefined("maxComputeWorkgroupSizeY",limitsPtr,136);setLimitU32IfDefined("maxComputeWorkgroupSizeZ",limitsPtr,140);setLimitU32IfDefined("maxComputeWorkgroupsPerDimension",limitsPtr,144);setLimitU32IfDefined("maxImmediateSize",limitsPtr,148,true);if(nextInChainPtr!==0){HEAP32[nextInChainPtr+4>>2];var compatibilityModeLimitsPtr=nextInChainPtr;if("maxStorageBuffersInVertexStage"in GPUSupportedLimits.prototype){setLimitU32IfDefined("maxStorageBuffersInVertexStage",compatibilityModeLimitsPtr,8);setLimitU32IfDefined("maxStorageTexturesInVertexStage",compatibilityModeLimitsPtr,12);setLimitU32IfDefined("maxStorageBuffersInFragmentStage",compatibilityModeLimitsPtr,16);setLimitU32IfDefined("maxStorageTexturesInFragmentStage",compatibilityModeLimitsPtr,20)}}desc["requiredLimits"]=requiredLimits}var defaultQueuePtr=HEAPU32[descriptor+24>>2];if(defaultQueuePtr){var defaultQueueDesc={label:WebGPU.makeStringFromOptionalStringView(defaultQueuePtr+4)};desc["defaultQueue"]=defaultQueueDesc}desc["label"]=WebGPU.makeStringFromOptionalStringView(descriptor+4)}runtimeKeepalivePush();if(Module["pcSoftSwizzle"]&&desc.requiredFeatures)desc.requiredFeatures=desc.requiredFeatures.filter(f=>f!=="texture-component-swizzle");if(desc.requiredLimits){if(Module["pcMobileLimits"]){if(desc.requiredLimits.maxDynamicUniformBuffersPerPipelineLayout>10)desc.requiredLimits.maxDynamicUniformBuffersPerPipelineLayout=10;if(desc.requiredLimits.maxDynamicStorageBuffersPerPipelineLayout>8)desc.requiredLimits.maxDynamicStorageBuffersPerPipelineLayout=8;}if(desc.requiredLimits.minUniformBufferOffsetAlignment!==undefined&&desc.requiredLimits.minUniformBufferOffsetAlignment<256)desc.requiredLimits.minUniformBufferOffsetAlignment=256;if(desc.requiredLimits.minStorageBufferOffsetAlignment!==undefined&&desc.requiredLimits.minStorageBufferOffsetAlignment<256)desc.requiredLimits.minStorageBufferOffsetAlignment=256;}WebGPU.Internals.futureInsert(futureId,adapter.requestDevice(desc).then(device=>{runtimeKeepalivePop();callUserCallback(()=>{WebGPU.Internals.jsObjectInsert(queuePtr,device.queue);WebGPU.Internals.jsObjectInsert(devicePtr,device);WebGPU.Internals.futureInsert(deviceLostFutureId,device.lost.then(info=>{callUserCallback(()=>{device.onuncapturederror=()=>{};var sp=stackSave();var messagePtr=stringToUTF8OnStack(info.message);_emwgpuOnDeviceLostCompleted(deviceLostFutureId,emwgpuStringToInt_DeviceLostReason[info.reason],messagePtr);stackRestore(sp)})}));if(Module["pcQueueGuard"]&&typeof pcInstallQueueGuard==="function"){try{pcQueueGuard=pcInstallQueueGuard(device,v=>Module["print"]?.("[PCGPU] queue guard "+v),8,750);}catch(e){err("[pcShim queueguard] "+e);}}if(Module["pcFreezeShared"]&&!pcFreezeTrack&&typeof pcMakeFreezeTracker==="function"){try{pcFreezeTrack=pcMakeFreezeTracker(Module["pcFreezeShared"],(kind,profile)=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind,profile})));pcInstallFreezeTracker(device,pcFreezeTrack,!!Module["pcCaptureOps"]);}catch(e){err("[pcShim freeze] "+e);}}try{if(typeof pcGpuTelemetry==="function")pcGpuTelemetry(device);}catch(e){err("[pcShim telemetry] "+e);}try{if(typeof pcInstall3DCopyFix==="function")pcInstall3DCopyFix(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"copy3dFix",profile:p})));}catch(e){err("[pcShim copy3dfix] "+e);}try{if(Module["pcSoftSwizzle"]&&typeof pcInstallSwizzle==="function")pcInstallSwizzle(device);}catch(e){err("[pcShim softswizzle] "+e);}try{if(Module["pcColorProbe"]&&typeof pcInstallColorProbe==="function")pcInstallColorProbe(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"colorProbe",profile:p})));}catch(e){err("[pcShim colorprobe] "+e);}try{if(Module["pcAttachmentFix"]&&typeof pcInstallAttachmentFix==="function")pcInstallAttachmentFix(device);}catch(e){err("[pcShim attachmentfix] "+e);}try{if(Module["pcTransfer"]&&typeof pcRaceTransfer==="function")pcRaceTransfer(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"transfer",profile:p})),(Module["pcCaptureOps"]||Module["pcSmooth"])?p=>{if(Module["pcCaptureOps"]||p.part<=1)Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"transferStep",profile:p}));}:null,!!Module["pcSurface"]);}catch(e){err("[pcShim transfer] "+e);}try{if(Module["pcTexPool"]&&typeof pcInstallTexPool==="function")pcInstallTexPool(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"texPool",profile:p})));}catch(e){err("[pcShim texpool] "+e);}try{if(Module["pcMipDrop"]&&typeof pcInstallMipDrop==="function")pcInstallMipDrop(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"mipDrop",profile:p})));}catch(e){err("[pcShim mipdrop] "+e);}if(Module["pcQueueGuard"]){try{if(typeof pcCreatePresenter==="function")pcPresenter=pcCreatePresenter(device,{maxFps:Module["pcPresent30"]?30:0,probe:Module.pcFrameProbe});if(Module["pcRetireAfterFence"]&&typeof pcCreateRetirementQueue==="function")pcRetire=pcCreateRetirementQueue(device.queue);}catch(e){err("[pcShim presenter] "+e);}}device.onuncapturederror=ev=>{var type=5;if(ev.error instanceof GPUValidationError)type=2;else if(ev.error instanceof GPUOutOfMemoryError)type=3;else if(ev.error instanceof GPUInternalError)type=4;var sp=stackSave();var messagePtr=stringToUTF8OnStack(ev.error.message);_emwgpuOnUncapturedError(devicePtr,type,messagePtr);stackRestore(sp)};_emwgpuOnRequestDeviceCompleted(futureId,1,devicePtr,0)})},ex=>{runtimeKeepalivePop();callUserCallback(()=>{var sp=stackSave();var messagePtr=stringToUTF8OnStack(ex.message);_emwgpuOnRequestDeviceCompleted(futureId,3,devicePtr,messagePtr);if(deviceLostFutureId)_emwgpuOnDeviceLostCompleted(deviceLostFutureId,4,messagePtr);stackRestore(sp)})}))}var _emwgpuBufferDestroy=bufferPtr=>{var buffer=WebGPU.getJsObject(bufferPtr);var onUnmap=WebGPU.Internals.bufferOnUnmaps[bufferPtr];if(onUnmap){for(var i=0;i<onUnmap.length;++i)onUnmap[i]();delete WebGPU.Internals.bufferOnUnmaps[bufferPtr]}buffer.destroy()};var _emwgpuBufferGetConstMappedRange=(bufferPtr,offset,size)=>{var buffer=WebGPU.getJsObject(bufferPtr);if(size==-1)size=void 0;var mapped;try{mapped=buffer.getMappedRange(offset,size)}catch(ex){return 0}var data=_memalign(16,mapped.byteLength);HEAPU8.set(new Uint8Array(mapped),data);WebGPU.Internals.bufferOnUnmaps[bufferPtr].push(()=>_free(data));return data};function _emwgpuBufferMapAsync(bufferPtr,futureId,mode,offset,size){futureId=bigintToI53Checked(futureId);mode=bigintToI53Checked(mode);var buffer=WebGPU.getJsObject(bufferPtr);WebGPU.Internals.bufferOnUnmaps[bufferPtr]=[];if(size==-1)size=void 0;runtimeKeepalivePush();WebGPU.Internals.futureInsert(futureId,buffer.mapAsync(mode,offset,size).then(()=>{runtimeKeepalivePop();callUserCallback(()=>{_emwgpuOnMapAsyncCompleted(futureId,1,0)})},ex=>{runtimeKeepalivePop();callUserCallback(()=>{stackSave();var messagePtr=stringToUTF8OnStack(ex.message);var status=ex.name==="AbortError"?4:ex.name==="OperationError"?3:0;_emwgpuOnMapAsyncCompleted(futureId,status,messagePtr);delete WebGPU.Internals.bufferOnUnmaps[bufferPtr]})}))}var _emwgpuBufferUnmap=bufferPtr=>{var buffer=WebGPU.getJsObject(bufferPtr);var onUnmap=WebGPU.Internals.bufferOnUnmaps[bufferPtr];if(!onUnmap)return;for(var i=0;i<onUnmap.length;++i)onUnmap[i]();delete WebGPU.Internals.bufferOnUnmaps[bufferPtr];buffer.unmap()};var _emwgpuDelete=ptr=>{pcPresenter?.release(ptr);delete WebGPU.Internals.jsObjects[ptr]};var _emwgpuDeviceCreateBuffer=(devicePtr,descriptor,bufferPtr)=>{var mappedAtCreation=!!HEAPU32[descriptor+32>>2];var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),usage:HEAPU32[descriptor+16>>2],size:readI53FromI64(descriptor+24),mappedAtCreation};var device=WebGPU.getJsObject(devicePtr);var buffer;try{buffer=device.createBuffer(desc)}catch(ex){return false}WebGPU.Internals.jsObjectInsert(bufferPtr,buffer);if(mappedAtCreation)WebGPU.Internals.bufferOnUnmaps[bufferPtr]=[];return true};function _emwgpuDeviceCreateRenderPipelineAsync(devicePtr,futureId,descriptor,pipelinePtr){futureId=bigintToI53Checked(futureId);var desc=WebGPU.makeRenderPipelineDesc(descriptor);var device=WebGPU.getJsObject(devicePtr);runtimeKeepalivePush();WebGPU.Internals.futureInsert(futureId,device.createRenderPipelineAsync(desc).then(pipeline=>{runtimeKeepalivePop();callUserCallback(()=>{WebGPU.Internals.jsObjectInsert(pipelinePtr,pipeline);_emwgpuOnCreateRenderPipelineCompleted(futureId,1,pipelinePtr,0)})},pipelineError=>{runtimeKeepalivePop();callUserCallback(()=>{var sp=stackSave();var messagePtr=stringToUTF8OnStack(pipelineError.message);var status=pipelineError.reason==="validation"?3:pipelineError.reason==="internal"?4:0;_emwgpuOnCreateRenderPipelineCompleted(futureId,status,pipelinePtr,messagePtr);stackRestore(sp)})}))}var _emwgpuDeviceCreateShaderModule=(devicePtr,descriptor,shaderModulePtr)=>{var nextInChainPtr=HEAPU32[descriptor>>2];var sType=HEAP32[nextInChainPtr+4>>2];var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),code:""};switch(sType){case 2:desc["code"]=WebGPU.makeStringFromStringView(nextInChainPtr+8);break}var device=WebGPU.getJsObject(devicePtr);WebGPU.Internals.jsObjectInsert(shaderModulePtr,device.createShaderModule(desc))};var _emwgpuDeviceDestroy=devicePtr=>{const device=WebGPU.getJsObject(devicePtr);device.onuncapturederror=null;device.destroy()};var emwgpuStringToInt_PreferredFormat={rgba8unorm:22,bgra8unorm:27};var _emwgpuGetPreferredFormat=()=>{var format=navigator.gpu.getPreferredCanvasFormat();return emwgpuStringToInt_PreferredFormat[format]};function _emwgpuInstanceRequestAdapter(instancePtr,futureId,options,adapterPtr){futureId=bigintToI53Checked(futureId);var opts;if(options){opts={featureLevel:WebGPU.FeatureLevel[HEAP32[options+4>>2]],powerPreference:WebGPU.PowerPreference[HEAP32[options+8>>2]],forceFallbackAdapter:!!HEAPU32[options+12>>2]};var nextInChainPtr=HEAPU32[options>>2];if(nextInChainPtr!==0){HEAP32[nextInChainPtr+4>>2];var webxrOptions=nextInChainPtr;opts.xrCompatible=!!HEAPU32[webxrOptions+8>>2]}}if(!("gpu"in navigator)){var sp=stackSave();var messagePtr=stringToUTF8OnStack("WebGPU not available on this browser (navigator.gpu is not available)");_emwgpuOnRequestAdapterCompleted(futureId,3,adapterPtr,messagePtr);stackRestore(sp);return}runtimeKeepalivePush();WebGPU.Internals.futureInsert(futureId,navigator.gpu.requestAdapter(opts).then(adapter=>{runtimeKeepalivePop();callUserCallback(()=>{if(adapter){WebGPU.Internals.jsObjectInsert(adapterPtr,adapter);_emwgpuOnRequestAdapterCompleted(futureId,1,adapterPtr,0)}else{var sp=stackSave();var messagePtr=stringToUTF8OnStack("WebGPU not available on this browser (requestAdapter returned null)");_emwgpuOnRequestAdapterCompleted(futureId,3,adapterPtr,messagePtr);stackRestore(sp)}})},ex=>{runtimeKeepalivePop();callUserCallback(()=>{var sp=stackSave();var messagePtr=stringToUTF8OnStack(ex.message);_emwgpuOnRequestAdapterCompleted(futureId,4,adapterPtr,messagePtr);stackRestore(sp)})}))}function _emwgpuWaitAny(futurePtr,futureCount,timeoutMSPtr){return Asyncify.handleAsync(async()=>{var promises=[];if(timeoutMSPtr){var timeoutMS=HEAP32[timeoutMSPtr>>2];promises.length=futureCount+1;promises[futureCount]=new Promise(resolve=>setTimeout(resolve,timeoutMS,0))}else promises.length=futureCount;for(var i=0;i<futureCount;++i){var futureId=readI53FromI64(futurePtr+i*8);if(!(futureId in WebGPU.Internals.futures))return futureId;promises[i]=WebGPU.Internals.futures[futureId]}const pcWait=pcFreezeTrack?.waitBegin(futureCount,timeoutMSPtr);let firstResolvedFuture;try{firstResolvedFuture=await Promise.race(promises);delete WebGPU.Internals.futures[firstResolvedFuture]}finally{pcFreezeTrack?.waitEnd(pcWait)}if(!timeoutMSPtr&&pcQueueGuard){const pause=pcQueueGuard.afterWait();if(pause)await pause}return firstResolvedFuture})}_emwgpuWaitAny.isAsync=true;var ENV={};var getExecutableName=()=>thisProgram;var getEnvStrings=()=>{if(!getEnvStrings.strings){var lang=(globalThis.navigator?.language??"C").replace("-","_")+".UTF-8";var env={USER:"web_user",LOGNAME:"web_user",PATH:"/",PWD:"/",HOME:"/home/web_user",LANG:lang,_:getExecutableName()};for(var x in ENV)if(ENV[x]===void 0)delete env[x];else env[x]=ENV[x];var strings=[];for(var x in env)strings.push(`${x}=${env[x]}`);getEnvStrings.strings=strings}return getEnvStrings.strings};function _environ_get(__environ,environ_buf){if(ENVIRONMENT_IS_PTHREAD)return proxyToMainThread(5,0,1,__environ,environ_buf);var bufSize=0;var envp=0;for(var string of getEnvStrings()){var ptr=environ_buf+bufSize;HEAPU32[__environ+envp>>2]=ptr;bufSize+=stringToUTF8(string,ptr,1/0)+1;envp+=4}return 0}function _environ_sizes_get(penviron_count,penviron_buf_size){if(ENVIRONMENT_IS_PTHREAD)return proxyToMainThread(6,0,1,penviron_count,penviron_buf_size);var strings=getEnvStrings();HEAPU32[penviron_count>>2]=strings.length;var bufSize=0;for(var string of strings)bufSize+=lengthBytesUTF8(string)+1;HEAPU32[penviron_buf_size>>2]=bufSize;return 0}var initRandomFill=()=>view=>(view.set(crypto.getRandomValues(new Uint8Array(view.byteLength))),0);var randomFill=view=>(randomFill=initRandomFill())(view);var _random_get=(buffer,size)=>randomFill(HEAPU8.subarray(buffer,buffer+size));var _wgpuAdapterGetLimits=(adapterPtr,limitsOutPtr)=>{var adapter=WebGPU.getJsObject(adapterPtr);var pcReplay=Module["pcReplayProfile"];var pcLimits=new Proxy(adapter.limits,{get(target,key){var v=Reflect.get(target,key,target);return typeof v==="number"?pcEffectiveLimit(String(key),v,pcReplay,!!Module["pcMobileLimits"]):v;}});if(Module["pcMobileLimits"])Module["print"]?.("[PCGPU] dynamic binding cap uniform="+pcLimits.maxDynamicUniformBuffersPerPipelineLayout+" storage="+pcLimits.maxDynamicStorageBuffersPerPipelineLayout);WebGPU.fillLimitStruct(pcLimits,limitsOutPtr);return 1};var _wgpuAdapterHasFeature=(adapterPtr,featureEnumValue)=>{var adapter=WebGPU.getJsObject(adapterPtr);var fn=WebGPU.FeatureName[featureEnumValue];if(fn==="texture-component-swizzle"&&Module.pcSoftSwizzle)return true;return adapter.features.has(fn)};var _wgpuCommandEncoderBeginComputePass=(encoderPtr,descriptor)=>{var desc;if(descriptor)desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),timestampWrites:WebGPU.makePassTimestampWrites(HEAPU32[descriptor+12>>2])};var commandEncoder=WebGPU.getJsObject(encoderPtr);var ptr=_emwgpuCreateComputePassEncoder(0);WebGPU.Internals.jsObjectInsert(ptr,commandEncoder.beginComputePass(desc));return ptr};var _wgpuCommandEncoderBeginRenderPass=(encoderPtr,descriptor)=>{function makeColorAttachment(caPtr){var viewPtr=HEAPU32[caPtr+4>>2];if(viewPtr===0)return;var depthSlice=HEAPU32[caPtr+8>>2];if(depthSlice==4294967295)depthSlice=void 0;return{view:WebGPU.getJsObject(viewPtr),depthSlice,resolveTarget:WebGPU.getJsObject(HEAPU32[caPtr+12>>2]),clearValue:WebGPU.makeColor(caPtr+24),loadOp:WebGPU.LoadOp[HEAP32[caPtr+16>>2]],storeOp:WebGPU.StoreOp[HEAP32[caPtr+20>>2]]}}function makeColorAttachments(count,caPtr){var attachments=[];for(var i=0;i<count;++i)attachments.push(makeColorAttachment(caPtr+56*i));return attachments}function makeDepthStencilAttachment(dsaPtr){if(dsaPtr===0)return;return{view:WebGPU.getJsObject(HEAPU32[dsaPtr+4>>2]),depthClearValue:HEAPF32[dsaPtr+16>>2],depthLoadOp:WebGPU.LoadOp[HEAP32[dsaPtr+8>>2]],depthStoreOp:WebGPU.StoreOp[HEAP32[dsaPtr+12>>2]],depthReadOnly:!!HEAPU32[dsaPtr+20>>2],stencilClearValue:HEAPU32[dsaPtr+32>>2],stencilLoadOp:WebGPU.LoadOp[HEAP32[dsaPtr+24>>2]],stencilStoreOp:WebGPU.StoreOp[HEAP32[dsaPtr+28>>2]],stencilReadOnly:!!HEAPU32[dsaPtr+36>>2]}}var desc=function(descriptor){var nextInChainPtr=HEAPU32[descriptor>>2];var maxDrawCount=void 0;if(nextInChainPtr!==0){HEAP32[nextInChainPtr+4>>2];var renderPassMaxDrawCount=nextInChainPtr;maxDrawCount=readI53FromI64(renderPassMaxDrawCount+8)}var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),colorAttachments:makeColorAttachments(HEAPU32[descriptor+12>>2],HEAPU32[descriptor+16>>2]),depthStencilAttachment:makeDepthStencilAttachment(HEAPU32[descriptor+20>>2]),occlusionQuerySet:WebGPU.getJsObject(HEAPU32[descriptor+24>>2]),timestampWrites:WebGPU.makePassTimestampWrites(HEAPU32[descriptor+28>>2]),maxDrawCount};return desc}(descriptor);var commandEncoder=WebGPU.getJsObject(encoderPtr);var ptr=_emwgpuCreateRenderPassEncoder(0);WebGPU.Internals.jsObjectInsert(ptr,commandEncoder.beginRenderPass(desc));return ptr};function _wgpuCommandEncoderCopyBufferToBuffer(encoderPtr,srcPtr,srcOffset,dstPtr,dstOffset,size){srcOffset=bigintToI53Checked(srcOffset);dstOffset=bigintToI53Checked(dstOffset);size=bigintToI53Checked(size);var commandEncoder=WebGPU.getJsObject(encoderPtr);var src=WebGPU.getJsObject(srcPtr);var dst=WebGPU.getJsObject(dstPtr);commandEncoder.copyBufferToBuffer(src,srcOffset,dst,dstOffset,size)}var _wgpuCommandEncoderCopyBufferToTexture=(encoderPtr,srcPtr,dstPtr,copySizePtr)=>{var commandEncoder=WebGPU.getJsObject(encoderPtr);var copySize=WebGPU.makeExtent3D(copySizePtr);commandEncoder.copyBufferToTexture(WebGPU.makeTexelCopyBufferInfo(srcPtr),WebGPU.makeTexelCopyTextureInfo(dstPtr),copySize)};var _wgpuCommandEncoderCopyTextureToBuffer=(encoderPtr,srcPtr,dstPtr,copySizePtr)=>{var commandEncoder=WebGPU.getJsObject(encoderPtr);var copySize=WebGPU.makeExtent3D(copySizePtr);commandEncoder.copyTextureToBuffer(WebGPU.makeTexelCopyTextureInfo(srcPtr),WebGPU.makeTexelCopyBufferInfo(dstPtr),copySize)};var _wgpuCommandEncoderCopyTextureToTexture=(encoderPtr,srcPtr,dstPtr,copySizePtr)=>{var commandEncoder=WebGPU.getJsObject(encoderPtr);var copySize=WebGPU.makeExtent3D(copySizePtr);commandEncoder.copyTextureToTexture(WebGPU.makeTexelCopyTextureInfo(srcPtr),WebGPU.makeTexelCopyTextureInfo(dstPtr),copySize)};var _wgpuCommandEncoderFinish=encoderPtr=>{var commandEncoder=WebGPU.getJsObject(encoderPtr);var ptr=_emwgpuCreateCommandBuffer(0);WebGPU.Internals.jsObjectInsert(ptr,commandEncoder.finish());return ptr};var _wgpuComputePassEncoderDispatchWorkgroups=(passPtr,x,y,z)=>{var pass=WebGPU.getJsObject(passPtr);pass.dispatchWorkgroups(x,y,z)};var _wgpuComputePassEncoderEnd=passPtr=>{var pass=WebGPU.getJsObject(passPtr);pass.end()};var _wgpuComputePassEncoderSetBindGroup=(passPtr,groupIndex,groupPtr,dynamicOffsetCount,dynamicOffsetsPtr)=>{var pass=WebGPU.getJsObject(passPtr);var group=WebGPU.getJsObject(groupPtr);if(dynamicOffsetCount==0)pass.setBindGroup(groupIndex,group);else pass.setBindGroup(groupIndex,group,HEAPU32,dynamicOffsetsPtr>>2,dynamicOffsetCount)};var _wgpuComputePassEncoderSetPipeline=(passPtr,pipelinePtr)=>{var pass=WebGPU.getJsObject(passPtr);var pipeline=WebGPU.getJsObject(pipelinePtr);pass.setPipeline(pipeline)};var _wgpuComputePipelineGetBindGroupLayout=(pipelinePtr,groupIndex)=>{var pipeline=WebGPU.getJsObject(pipelinePtr);var ptr=_emwgpuCreateBindGroupLayout(0);WebGPU.Internals.jsObjectInsert(ptr,pipeline.getBindGroupLayout(groupIndex));return ptr};var _wgpuDeviceCreateBindGroup=(devicePtr,descriptor)=>{function makeEntry(entryPtr){var bufferPtr=HEAPU32[entryPtr+8>>2];var samplerPtr=HEAPU32[entryPtr+32>>2];var textureViewPtr=HEAPU32[entryPtr+36>>2];var externalTexturePtr=0;WebGPU.iterateExtensions(entryPtr,{14:ptr=>{externalTexturePtr=HEAPU32[ptr+8>>2]}});var resource;if(bufferPtr){var size=readI53FromI64(entryPtr+24);if(size==-1)size=void 0;resource={buffer:WebGPU.getJsObject(bufferPtr),offset:readI53FromI64(entryPtr+16),size}}else resource=WebGPU.getJsObject(samplerPtr||textureViewPtr||externalTexturePtr);return{binding:HEAPU32[entryPtr+4>>2],resource}}var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),layout:WebGPU.getJsObject(HEAPU32[descriptor+12>>2]),entries:function(count,entriesPtrs){var entries=[];for(var i=0;i<count;++i)entries.push(makeEntry(entriesPtrs+40*i));return entries}(HEAPU32[descriptor+16>>2],HEAPU32[descriptor+20>>2])};var device=WebGPU.getJsObject(devicePtr);var ptr=_emwgpuCreateBindGroup(0);WebGPU.Internals.jsObjectInsert(ptr,device.createBindGroup(desc));return ptr};var _wgpuDeviceCreateBindGroupLayout=(devicePtr,descriptor)=>{function makeBufferEntry(substructPtr){var typeInt=HEAPU32[substructPtr+4>>2];if(!typeInt)return;return{type:WebGPU.BufferBindingType[typeInt],hasDynamicOffset:!!HEAPU32[substructPtr+8>>2],minBindingSize:readI53FromI64(substructPtr+16)}}function makeSamplerEntry(substructPtr){var typeInt=HEAPU32[substructPtr+4>>2];if(!typeInt)return;return{type:WebGPU.SamplerBindingType[typeInt]}}function makeTextureEntry(substructPtr){var sampleTypeInt=HEAPU32[substructPtr+4>>2];if(!sampleTypeInt)return;return{sampleType:WebGPU.TextureSampleType[sampleTypeInt],viewDimension:WebGPU.TextureViewDimension[HEAP32[substructPtr+8>>2]],multisampled:!!HEAPU32[substructPtr+12>>2]}}function makeStorageTextureEntry(substructPtr){var accessInt=HEAPU32[substructPtr+4>>2];if(!accessInt)return;return{access:WebGPU.StorageTextureAccess[accessInt],format:WebGPU.TextureFormat[HEAP32[substructPtr+8>>2]],viewDimension:WebGPU.TextureViewDimension[HEAP32[substructPtr+12>>2]]}}function makeEntry(entryPtr){var entry={binding:HEAPU32[entryPtr+4>>2],visibility:HEAPU32[entryPtr+8>>2],buffer:makeBufferEntry(entryPtr+24),sampler:makeSamplerEntry(entryPtr+48),texture:makeTextureEntry(entryPtr+56),storageTexture:makeStorageTextureEntry(entryPtr+72)};WebGPU.iterateExtensions(entryPtr,{13:()=>{entry["externalTexture"]={}}});return entry}var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),entries:function(count,entriesPtrs){var entries=[];for(var i=0;i<count;++i)entries.push(makeEntry(entriesPtrs+88*i));return entries}(HEAPU32[descriptor+12>>2],HEAPU32[descriptor+16>>2])};var device=WebGPU.getJsObject(devicePtr);var ptr=_emwgpuCreateBindGroupLayout(0);WebGPU.Internals.jsObjectInsert(ptr,device.createBindGroupLayout(desc));return ptr};var _wgpuDeviceCreateCommandEncoder=(devicePtr,descriptor)=>{var desc;if(descriptor)desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4)};var device=WebGPU.getJsObject(devicePtr);var ptr=_emwgpuCreateCommandEncoder(0);WebGPU.Internals.jsObjectInsert(ptr,device.createCommandEncoder(desc));return ptr};var _wgpuDeviceCreateComputePipeline=(devicePtr,descriptor)=>{var desc=WebGPU.makeComputePipelineDesc(descriptor);var device=WebGPU.getJsObject(devicePtr);var ptr=_emwgpuCreateComputePipeline(0);WebGPU.Internals.jsObjectInsert(ptr,device.createComputePipeline(desc));return ptr};var _wgpuDeviceCreatePipelineLayout=(devicePtr,descriptor)=>{var bglCount=HEAPU32[descriptor+12>>2];var bglPtr=HEAPU32[descriptor+16>>2];var bgls=[];for(var i=0;i<bglCount;++i)bgls.push(WebGPU.getJsObject(HEAPU32[bglPtr+4*i>>2]));var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),bindGroupLayouts:bgls,immediateSize:HEAPU32[descriptor+20>>2]};var device=WebGPU.getJsObject(devicePtr);var ptr=_emwgpuCreatePipelineLayout(0);WebGPU.Internals.jsObjectInsert(ptr,device.createPipelineLayout(desc));return ptr};var _wgpuDeviceCreateRenderPipeline=(devicePtr,descriptor)=>{var desc=WebGPU.makeRenderPipelineDesc(descriptor);var device=WebGPU.getJsObject(devicePtr);var ptr=_emwgpuCreateRenderPipeline(0);WebGPU.Internals.jsObjectInsert(ptr,device.createRenderPipeline(desc));return ptr};var HEAPU16;var _wgpuDeviceCreateSampler=(devicePtr,descriptor)=>{var desc;if(descriptor)desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),addressModeU:WebGPU.AddressMode[HEAP32[descriptor+12>>2]],addressModeV:WebGPU.AddressMode[HEAP32[descriptor+16>>2]],addressModeW:WebGPU.AddressMode[HEAP32[descriptor+20>>2]],magFilter:WebGPU.FilterMode[HEAP32[descriptor+24>>2]],minFilter:WebGPU.FilterMode[HEAP32[descriptor+28>>2]],mipmapFilter:WebGPU.MipmapFilterMode[HEAP32[descriptor+32>>2]],lodMinClamp:HEAPF32[descriptor+36>>2],lodMaxClamp:HEAPF32[descriptor+40>>2],compare:WebGPU.CompareFunction[HEAP32[descriptor+44>>2]],maxAnisotropy:HEAPU16[descriptor+48>>1]};var device=WebGPU.getJsObject(devicePtr);var ptr=_emwgpuCreateSampler(0);WebGPU.Internals.jsObjectInsert(ptr,device.createSampler(desc));return ptr};var _wgpuDeviceCreateTexture=(devicePtr,descriptor)=>{var nextInChainPtr=HEAPU32[descriptor>>2];var textureBindingViewDimension;if(nextInChainPtr!==0){HEAP32[nextInChainPtr+4>>2];var textureBindingViewDimensionDescriptor=nextInChainPtr;textureBindingViewDimension=WebGPU.TextureViewDimension[HEAP32[textureBindingViewDimensionDescriptor+8>>2]]}var desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),size:WebGPU.makeExtent3D(descriptor+28),mipLevelCount:HEAPU32[descriptor+44>>2],sampleCount:HEAPU32[descriptor+48>>2],dimension:WebGPU.TextureDimension[HEAP32[descriptor+24>>2]],format:WebGPU.TextureFormat[HEAP32[descriptor+40>>2]],usage:HEAPU32[descriptor+16>>2],textureBindingViewDimension};var viewFormatCount=HEAPU32[descriptor+52>>2];if(viewFormatCount){var viewFormatsPtr=HEAPU32[descriptor+56>>2];desc["viewFormats"]=Array.from(HEAP32.subarray(viewFormatsPtr>>2,viewFormatsPtr+viewFormatCount*4>>2),format=>WebGPU.TextureFormat[format])}var device=WebGPU.getJsObject(devicePtr);var ptr=_emwgpuCreateTexture(0);const create=()=>{WebGPU.Internals.jsObjectInsert(ptr,device.createTexture(desc));return pcQueueGuard?.texture(desc,ptr)??ptr};const wait=pcQueueGuard?.beforeTexture(desc);return wait?wait.then(create):create()};_wgpuDeviceCreateTexture.isAsync=true;var _wgpuInstanceCreateSurface=(instancePtr,descriptor)=>{var nextInChainPtr=HEAPU32[descriptor>>2];var sourceCanvasHTMLSelector=nextInChainPtr;var selectorPtr=HEAPU32[sourceCanvasHTMLSelector+8>>2];var canvas=findCanvasEventTarget(selectorPtr);if(canvas.offscreenCanvas)canvas=canvas.offscreenCanvas;var context=canvas.getContext("webgpu");if(!context)return 0;context.surfaceLabelWebGPU=WebGPU.makeStringFromOptionalStringView(descriptor+4);var ptr=_emwgpuCreateSurface(0);WebGPU.Internals.jsObjectInsert(ptr,context);return ptr};var _wgpuQueueSubmit=(queuePtr,commandCount,commands)=>{var queue=WebGPU.getJsObject(queuePtr);var cmds=Array.from(HEAP32.subarray(commands>>2,commands+commandCount*4>>2),id=>WebGPU.getJsObject(id));queue.submit(cmds)};function _wgpuQueueWriteBuffer(queuePtr,bufferPtr,bufferOffset,data,size){bufferOffset=bigintToI53Checked(bufferOffset);var queue=WebGPU.getJsObject(queuePtr);var buffer=WebGPU.getJsObject(bufferPtr);var subarray=HEAPU8.subarray(data,data+size);queue.writeBuffer(buffer,bufferOffset,subarray,0,size)}var _wgpuQueueWriteTexture=(queuePtr,destinationPtr,data,dataSize,dataLayoutPtr,writeSizePtr)=>{var queue=WebGPU.getJsObject(queuePtr);var destination=WebGPU.makeTexelCopyTextureInfo(destinationPtr);var dataLayout=WebGPU.makeTexelCopyBufferLayout(dataLayoutPtr);var writeSize=WebGPU.makeExtent3D(writeSizePtr);var subarray=HEAPU8.subarray(data,data+dataSize);queue.writeTexture(destination,subarray,dataLayout,writeSize)};function _wgpuRenderPassEncoderDraw(passPtr,vertexCount,instanceCount,firstVertex,firstInstance){if(pcQueueGuard?.skipDraw(false))return;firstVertex>>>=0;firstInstance>>>=0;var pass=WebGPU.getJsObject(passPtr);pass.draw(vertexCount,instanceCount,firstVertex,firstInstance)}function _wgpuRenderPassEncoderDrawIndexed(passPtr,indexCount,instanceCount,firstIndex,baseVertex,firstInstance){if(pcQueueGuard?.skipDraw(true))return;firstIndex>>>=0;firstInstance>>>=0;var pass=WebGPU.getJsObject(passPtr);pass.drawIndexed(indexCount,instanceCount,firstIndex,baseVertex,firstInstance)}var _wgpuRenderPassEncoderEnd=encoderPtr=>{var encoder=WebGPU.getJsObject(encoderPtr);encoder.end()};var _wgpuRenderPassEncoderSetBindGroup=(passPtr,groupIndex,groupPtr,dynamicOffsetCount,dynamicOffsetsPtr)=>{var pass=WebGPU.getJsObject(passPtr);var group=WebGPU.getJsObject(groupPtr);if(dynamicOffsetCount==0)pass.setBindGroup(groupIndex,group);else pass.setBindGroup(groupIndex,group,HEAPU32,dynamicOffsetsPtr>>2,dynamicOffsetCount)};function _wgpuRenderPassEncoderSetIndexBuffer(passPtr,bufferPtr,format,offset,size){offset=bigintToI53Checked(offset);size=bigintToI53Checked(size);var pass=WebGPU.getJsObject(passPtr);var buffer=WebGPU.getJsObject(bufferPtr);if(size==-1)size=void 0;pass.setIndexBuffer(buffer,WebGPU.IndexFormat[format],offset,size)}var _wgpuRenderPassEncoderSetPipeline=(passPtr,pipelinePtr)=>{var pass=WebGPU.getJsObject(passPtr);var pipeline=WebGPU.getJsObject(pipelinePtr);pass.setPipeline(pipeline)};var _wgpuRenderPassEncoderSetScissorRect=(passPtr,x,y,w,h)=>{var pass=WebGPU.getJsObject(passPtr);pass.setScissorRect(x,y,w,h)};var _wgpuRenderPassEncoderSetViewport=(passPtr,x,y,w,h,minDepth,maxDepth)=>{var pass=WebGPU.getJsObject(passPtr);pass.setViewport(x,y,w,h,minDepth,maxDepth)};var _wgpuSurfaceConfigure=(surfacePtr,config)=>{var context=WebGPU.getJsObject(surfacePtr);var canvasSize=[HEAPU32[config+24>>2],HEAPU32[config+28>>2]];if(canvasSize[0]!==0)context["canvas"]["width"]=canvasSize[0];if(canvasSize[1]!==0)context["canvas"]["height"]=canvasSize[1];var configuration={device:WebGPU.getJsObject(HEAPU32[config+4>>2]),format:WebGPU.TextureFormat[HEAP32[config+8>>2]],usage:HEAPU32[config+16>>2],alphaMode:WebGPU.CompositeAlphaMode[HEAP32[config+40>>2]]};var viewFormatCount=HEAPU32[config+32>>2];if(viewFormatCount){var viewFormatsPtr=HEAPU32[config+36>>2];configuration["viewFormats"]=Array.from(HEAP32.subarray(viewFormatsPtr>>2,viewFormatsPtr+viewFormatCount*4>>2),format=>WebGPU.TextureFormat[format])}var nextInChainPtr=HEAPU32[config>>2];if(nextInChainPtr!==0){HEAP32[nextInChainPtr+4>>2];var surfaceColorManagement=nextInChainPtr;configuration.colorSpace=WebGPU.PredefinedColorSpace[HEAP32[surfaceColorManagement+8>>2]];configuration.toneMapping={mode:WebGPU.ToneMappingMode[HEAP32[surfaceColorManagement+12>>2]]}}(pcPresenter?pcPresenter.configure(context,configuration):context.configure(configuration))};var _wgpuSurfaceGetCurrentTexture=(surfacePtr,surfaceTexturePtr)=>{var context=WebGPU.getJsObject(surfacePtr);try{var texturePtr=_emwgpuCreateTexture(0);WebGPU.Internals.jsObjectInsert(texturePtr,(pcPresenter?pcPresenter.acquire(context,texturePtr):context.getCurrentTexture()));pcQueueGuard?.acquire();HEAPU32[surfaceTexturePtr+4>>2]=texturePtr;HEAP32[surfaceTexturePtr+8>>2]=1}catch(ex){HEAPU32[surfaceTexturePtr+4>>2]=0;HEAP32[surfaceTexturePtr+8>>2]=6}};var _wgpuSurfaceUnconfigure=surfacePtr=>{var context=WebGPU.getJsObject(surfacePtr);pcPresenter?.close(context);context.unconfigure()};var _wgpuTextureCreateView=(texturePtr,descriptor)=>{var desc;if(descriptor){var swizzle;var nextInChainPtr=HEAPU32[descriptor>>2];if(nextInChainPtr!==0){HEAP32[nextInChainPtr+4>>2];var swizzleDescriptor=nextInChainPtr;var swizzlePtr=swizzleDescriptor+8;var r=WebGPU.ComponentSwizzle[HEAP32[swizzlePtr>>2]]||"r";var g=WebGPU.ComponentSwizzle[HEAP32[swizzlePtr+4>>2]]||"g";var b=WebGPU.ComponentSwizzle[HEAP32[swizzlePtr+8>>2]]||"b";var a=WebGPU.ComponentSwizzle[HEAP32[swizzlePtr+12>>2]]||"a";swizzle=`${r}${g}${b}${a}`}var mipLevelCount=HEAPU32[descriptor+24>>2];var arrayLayerCount=HEAPU32[descriptor+32>>2];desc={label:WebGPU.makeStringFromOptionalStringView(descriptor+4),format:WebGPU.TextureFormat[HEAP32[descriptor+12>>2]],dimension:WebGPU.TextureViewDimension[HEAP32[descriptor+16>>2]],baseMipLevel:HEAPU32[descriptor+20>>2],mipLevelCount:mipLevelCount===4294967295?void 0:mipLevelCount,baseArrayLayer:HEAPU32[descriptor+28>>2],arrayLayerCount:arrayLayerCount===4294967295?void 0:arrayLayerCount,aspect:WebGPU.TextureAspect[HEAP32[descriptor+36>>2]],usage:HEAPU32[descriptor+40>>2],swizzle}}var texture=WebGPU.getJsObject(texturePtr);var ptr=_emwgpuCreateTextureView(0);WebGPU.Internals.jsObjectInsert(ptr,texture.createView(desc));return ptr};var _wgpuTextureDestroy=texturePtr=>{WebGPU.getJsObject(texturePtr).destroy()};var _wgpuTextureGetDimension=texturePtr=>{var texture=WebGPU.getJsObject(texturePtr);return WebGPU.TextureDimension.indexOf(texture.dimension)};var _wgpuTextureGetHeight=texturePtr=>{var texture=WebGPU.getJsObject(texturePtr);return texture.height};var _wgpuTextureGetMipLevelCount=texturePtr=>{var texture=WebGPU.getJsObject(texturePtr);return texture.mipLevelCount};function _wgpuTextureGetUsage(texturePtr){var ret=(()=>{var texture=WebGPU.getJsObject(texturePtr);return texture.usage})();return BigInt(ret)}var _wgpuTextureGetWidth=texturePtr=>{var texture=WebGPU.getJsObject(texturePtr);return texture.width};var FS_mknod=(path,mode,dev)=>FS.handleError(withStackSave(()=>{var pathBuffer=stringToUTF8OnStack(path);return __wasmfs_mknod(pathBuffer,mode,dev)}));var FS_create=(path,mode=438)=>{mode&=4095;mode|=32768;return FS_mknod(path,mode,0)};var FS_getMode=(canRead,canWrite)=>{var mode=0;if(canRead)mode|=365;if(canWrite)mode|=146;return mode};var FS_fileDataToTypedArray=data=>{if(typeof data==="string")data=intArrayFromString(data,true);if(!data.subarray)data=new Uint8Array(data);return data};var FS_writeFile=(path,data)=>{var sp=stackSave();var pathBuffer=stringToUTF8OnStack(path);data=FS_fileDataToTypedArray(data);var len=data.length;var dataBuffer=_malloc(len);HEAPU8.set(data,dataBuffer);var ret=__wasmfs_write_file(pathBuffer,dataBuffer,len);_free(dataBuffer);stackRestore(sp);return ret};var FS_createDataFile=(parent,name,fileData,canRead,canWrite)=>{var pathName=name?parent+"/"+name:parent;var mode=FS_getMode(canRead,canWrite);if(!wasmFSPreloadingFlushed)wasmFSPreloadedFiles.push({pathName,fileData,mode});else{FS_create(pathName,mode);FS_writeFile(pathName,fileData)}};var preloadPlugins=[];var FS_handledByPreloadPlugin=async(byteArray,fullname)=>{if(typeof Browser!=="undefined")Browser.init();for(var plugin of preloadPlugins)if(plugin["canHandle"](fullname))return plugin["handle"](byteArray,fullname);return byteArray};var PATH={isAbs:path=>path.charAt(0)==="/",splitPath:filename=>/^(\/?|)([\s\S]*?)((?:\.{1,2}|[^\/]+?|)(\.[^.\/]*|))(?:[\/]*)$/.exec(filename).slice(1),normalizeArray:(parts,allowAboveRoot)=>{var up=0;for(var i=parts.length-1;i>=0;i--){var last=parts[i];if(last===".")parts.splice(i,1);else if(last===".."){parts.splice(i,1);up++}else if(up){parts.splice(i,1);up--}}if(allowAboveRoot)for(;up;up--)parts.unshift("..");return parts},normalize:path=>{var isAbsolute=PATH.isAbs(path),trailingSlash=path.slice(-1)==="/";path=PATH.normalizeArray(path.split("/").filter(p=>!!p),!isAbsolute).join("/");if(!path&&!isAbsolute)path=".";if(path&&trailingSlash)path+="/";return(isAbsolute?"/":"")+path},dirname:path=>{var result=PATH.splitPath(path),root=result[0],dir=result[1];if(!root&&!dir)return".";if(dir)dir=dir.slice(0,-1);return root+dir},basename:path=>path&&path.match(/([^\/]+|\/)\/*$/)[1],join:(...paths)=>PATH.normalize(paths.join("/")),join2:(l,r)=>PATH.normalize(l+"/"+r)};var PATH_FS={resolve:(...args)=>{var resolvedPath="",resolvedAbsolute=false;for(var i=args.length-1;i>=-1&&!resolvedAbsolute;i--){var path=i>=0?args[i]:FS.cwd();if(typeof path!=="string")throw new TypeError("Arguments to path.resolve must be strings");else if(!path)return"";resolvedPath=path+"/"+resolvedPath;resolvedAbsolute=PATH.isAbs(path)}resolvedPath=PATH.normalizeArray(resolvedPath.split("/").filter(p=>!!p),!resolvedAbsolute).join("/");return(resolvedAbsolute?"/":"")+resolvedPath||"."},relative:(from,to)=>{from=PATH_FS.resolve(from).slice(1);to=PATH_FS.resolve(to).slice(1);function trim(arr){var start=0;for(;start<arr.length;start++)if(arr[start]!=="")break;var end=arr.length-1;for(;end>=0;end--)if(arr[end]!=="")break;if(start>end)return[];return arr.slice(start,end-start+1)}var fromParts=trim(from.split("/"));var toParts=trim(to.split("/"));var length=Math.min(fromParts.length,toParts.length);var samePartsLength=length;for(var i=0;i<length;i++)if(fromParts[i]!==toParts[i]){samePartsLength=i;break}var outputParts=[];for(i=samePartsLength;i<fromParts.length;i++)outputParts.push("..");outputParts=outputParts.concat(toParts.slice(samePartsLength));return outputParts.join("/")}};var asyncLoad=async url=>{var arrayBuffer=await readAsync(url);return new Uint8Array(arrayBuffer)};var getUniqueRunDependency=id=>id;var FS_preloadFile=async(parent,name,url,canRead,canWrite,dontCreateFile,canOwn,preFinish)=>{var fullname=name?PATH_FS.resolve(PATH.join2(parent,name)):parent;getUniqueRunDependency(`cp ${fullname}`);addRunDependency();try{var byteArray=url;if(typeof url==="string")byteArray=await asyncLoad(url);byteArray=await FS_handledByPreloadPlugin(byteArray,fullname);preFinish?.();if(!dontCreateFile)FS_createDataFile(parent,name,byteArray,canRead,canWrite)}finally{removeRunDependency()}};var FS_createPreloadedFile=(parent,name,url,canRead,canWrite,onload,onerror,dontCreateFile,canOwn,preFinish)=>{FS_preloadFile(parent,name,url,canRead,canWrite,dontCreateFile,0,preFinish).then(onload).catch(onerror)};var FS_mkdir=(path,mode=511)=>FS.handleError(withStackSave(()=>{var buffer=stringToUTF8OnStack(path);return __wasmfs_mkdir(buffer,mode)}));var FS_mkdirTree=(path,mode=511)=>{var dirs=path.split("/");var d="";for(var dir of dirs){if(!dir)continue;if(d||PATH.isAbs(path))d+="/";d+=dir;try{FS_mkdir(d,mode)}catch(e){if(e.errno!=20)throw e}}};var FS_modeStringToFlags=str=>{if(typeof str!=="string")return str;var flagModes={r:0,"r+":2,w:577,"w+":578,a:1089,"a+":1090};var flags=flagModes[str];if(typeof flags==="undefined")throw new Error(`Unknown file open mode: ${str}`);return flags};var FS_unlink=path=>withStackSave(()=>{var buffer=stringToUTF8OnStack(path);return __wasmfs_unlink(buffer)});var HEAP8;var readI53FromU64=ptr=>HEAPU32[ptr>>2]+HEAPU32[ptr+4>>2]*4294967296;var wasmFSDeviceStreams={};var wasmFSDevices={};var FS={ErrnoError:class extends Error{name="ErrnoError";message="FS error";constructor(code){super();this.errno=code}},handleError(returnValue){if(returnValue<0)throw new FS.ErrnoError(-returnValue);return returnValue},createDataFile(parent,name,fileData,canRead,canWrite,canOwn){FS_createDataFile(parent,name,fileData,canRead,canWrite)},createPath(parent,path,canRead,canWrite){var parts=path.split("/").reverse();while(parts.length){var part=parts.pop();if(!part)continue;var current=PATH.join2(parent,part);if(!wasmFSPreloadingFlushed)wasmFSPreloadedDirs.push({parentPath:parent,childName:part});else try{FS.mkdir(current)}catch(e){if(e.errno!=20)throw e}parent=current}return current},createPreloadedFile(parent,name,url,canRead,canWrite,onload,onerror,dontCreateFile,canOwn,preFinish){return FS_createPreloadedFile(parent,name,url,canRead,canWrite,onload,onerror,dontCreateFile,0,preFinish)},async preloadFile(parent,name,url,canRead,canWrite,dontCreateFile,canOwn,preFinish){return FS_preloadFile(parent,name,url,canRead,canWrite,dontCreateFile,0,preFinish)},readFile(path,opts={}){opts.encoding??="binary";if(opts.encoding!=="utf8"&&opts.encoding!=="binary")throw new Error(`Invalid encoding type "${opts.encoding}"`);var buf,length;withStackSave(()=>{var bufPtr=stackAlloc(4);var sizePtr=stackAlloc(4);FS.handleError(-__wasmfs_read_file(stringToUTF8OnStack(path),bufPtr,sizePtr));buf=HEAPU32[bufPtr>>2];length=readI53FromI64(sizePtr)});return opts.encoding==="utf8"?UTF8ToString(buf,length):HEAPU8.slice(buf,buf+length)},cwd:()=>UTF8ToString(__wasmfs_get_cwd()),mkdir:(path,mode=511)=>FS_mkdir(path,mode),mkdirTree:(path,mode=511)=>FS_mkdirTree(path,mode),rmdir:path=>FS.handleError(withStackSave(()=>__wasmfs_rmdir(stringToUTF8OnStack(path)))),open:(path,flags,mode=438)=>withStackSave(()=>{flags=FS_modeStringToFlags(flags);var buffer=stringToUTF8OnStack(path);var fd=FS.handleError(__wasmfs_open(buffer,flags,mode));return{fd}}),create:(path,mode=438)=>FS_create(path,mode),close:stream=>FS.handleError(-__wasmfs_close(stream.fd)),unlink:path=>FS_unlink(path),chdir:path=>withStackSave(()=>__wasmfs_chdir(stringToUTF8OnStack(path))),read(stream,buffer,offset,length,position){var seeking=typeof position!=="undefined";var dataBuffer=_malloc(length);var bytesRead;if(seeking)bytesRead=__wasmfs_pread(stream.fd,dataBuffer,length,BigInt(position));else bytesRead=__wasmfs_read(stream.fd,dataBuffer,length);if(bytesRead>0)buffer.set(HEAPU8.subarray(dataBuffer,dataBuffer+bytesRead),offset);_free(dataBuffer);return FS.handleError(bytesRead)},write(stream,buffer,offset,length,position,canOwn){var seeking=typeof position!=="undefined";var dataBuffer=_malloc(length);for(var i=0;i<length;i++)HEAP8[dataBuffer+i]=buffer[offset+i];var bytesRead;if(seeking)bytesRead=__wasmfs_pwrite(stream.fd,dataBuffer,length,BigInt(position));else bytesRead=__wasmfs_write(stream.fd,dataBuffer,length);_free(dataBuffer);return FS.handleError(bytesRead)},writeFile:(path,data)=>FS_writeFile(path,data),mmap:(stream,length,offset,prot,flags)=>{var buf=FS.handleError(__wasmfs_mmap(length,prot,flags,stream.fd,BigInt(offset)));return{ptr:buf,allocated:true}},msync:(stream,bufferPtr,offset,length,mmapFlags)=>FS.handleError(__wasmfs_msync(bufferPtr,length,mmapFlags)),munmap:(addr,length)=>FS.handleError(__wasmfs_munmap(addr,length)),symlink:(target,linkpath)=>withStackSave(()=>__wasmfs_symlink(stringToUTF8OnStack(target),stringToUTF8OnStack(linkpath))),readlink(path){return withStackSave(()=>{var bufPtr=stackAlloc(4);FS.handleError(__wasmfs_readlink(stringToUTF8OnStack(path),bufPtr));var readBuffer=HEAPU32[bufPtr>>2];return UTF8ToString(readBuffer)})},statBufToObject(statBuf){return{dev:HEAPU32[statBuf>>2],mode:HEAPU32[statBuf+4>>2],nlink:HEAPU32[statBuf+8>>2],uid:HEAPU32[statBuf+12>>2],gid:HEAPU32[statBuf+16>>2],rdev:HEAPU32[statBuf+20>>2],size:readI53FromI64(statBuf+24),blksize:HEAP32[statBuf+32>>2],blocks:HEAP32[statBuf+36>>2],atime:readI53FromI64(statBuf+40),mtime:readI53FromI64(statBuf+56),ctime:readI53FromI64(statBuf+72),ino:readI53FromU64(statBuf+88)}},stat(path){return withStackSave(()=>{var statBuf=stackAlloc(96);FS.handleError(__wasmfs_stat(stringToUTF8OnStack(path),statBuf));return FS.statBufToObject(statBuf)})},lstat(path){return withStackSave(()=>{var statBuf=stackAlloc(96);FS.handleError(__wasmfs_lstat(stringToUTF8OnStack(path),statBuf));return FS.statBufToObject(statBuf)})},chmod(path,mode){return FS.handleError(withStackSave(()=>{var buffer=stringToUTF8OnStack(path);return __wasmfs_chmod(buffer,mode)}))},lchmod(path,mode){return FS.handleError(withStackSave(()=>{var buffer=stringToUTF8OnStack(path);return __wasmfs_lchmod(buffer,mode)}))},fchmod(fd,mode){return FS.handleError(__wasmfs_fchmod(fd,mode))},utime:(path,atime,mtime)=>FS.handleError(withStackSave(()=>__wasmfs_utime(stringToUTF8OnStack(path),atime,mtime))),truncate(path,len){return FS.handleError(withStackSave(()=>__wasmfs_truncate(stringToUTF8OnStack(path),BigInt(len))))},ftruncate(fd,len){return FS.handleError(__wasmfs_ftruncate(fd,BigInt(len)))},readdir:path=>withStackSave(()=>{var pathBuffer=stringToUTF8OnStack(path);var entries=[];var state=__wasmfs_readdir_start(pathBuffer);if(!state)throw new Error("No such directory");var entry;while(entry=__wasmfs_readdir_get(state))entries.push(UTF8ToString(entry));__wasmfs_readdir_finish(state);return entries}),mount:(type,opts,mountpoint)=>{var backendPointer=type.createBackend(opts);return FS.handleError(withStackSave(()=>__wasmfs_mount(stringToUTF8OnStack(mountpoint),backendPointer)))},unmount:mountpoint=>FS.handleError(withStackSave(()=>_wasmfs_unmount(stringToUTF8OnStack(mountpoint)))),mknod:(path,mode,dev)=>FS_mknod(path,mode,dev),makedev:(ma,mi)=>ma<<8|mi,registerDevice(dev,ops){var backendPointer=_wasmfs_create_jsimpl_backend();var definedOps={userRead:ops.read,userWrite:ops.write,allocFile:file=>{wasmFSDeviceStreams[file]={}},freeFile:file=>{wasmFSDeviceStreams[file]=void 0},getSize:()=>{},setSize:()=>0,read:(file,buffer,length,offset)=>{var bufferArray=HEAP8.subarray(buffer,buffer+length);try{var bytesRead=definedOps.userRead(wasmFSDeviceStreams[file],bufferArray,0,length,offset)}catch(e){return-e.errno}HEAP8.set(bufferArray,buffer);return bytesRead},write:(file,buffer,length,offset)=>{var bufferArray=HEAP8.subarray(buffer,buffer+length);try{var bytesWritten=definedOps.userWrite(wasmFSDeviceStreams[file],bufferArray,0,length,offset)}catch(e){return-e.errno}HEAP8.set(bufferArray,buffer);return bytesWritten}};wasmFS$backends[backendPointer]=definedOps;wasmFSDevices[dev]=backendPointer},createDevice(parent,name,input,output){if(typeof parent!=="string")throw new Error("Only string paths are accepted");var path=PATH.join2(parent,name);var mode=FS_getMode(!!input,!!output);FS.createDevice.major??=64;var dev=FS.makedev(FS.createDevice.major++,0);FS.registerDevice(dev,{read(stream,buffer,offset,length,pos){var bytesRead=0;for(var i=0;i<length;i++){var result;try{result=input()}catch(e){throw new FS.ErrnoError(EIO)}if(result===void 0&&!bytesRead)throw new FS.ErrnoError(6);if(result===null||result===void 0)break;bytesRead++;buffer[offset+i]=result}return bytesRead},write(stream,buffer,offset,length,pos){for(var i=0;i<length;i++)try{output(buffer[offset+i])}catch(e){throw new FS.ErrnoError(EIO)}return i}});return FS.mkdev(path,mode,dev)},mkdev(path,mode,dev){if(typeof dev==="undefined"){dev=mode;mode=438}var deviceBackend=wasmFSDevices[dev];if(!deviceBackend)throw new Error("Invalid device ID.");return FS.handleError(withStackSave(()=>_wasmfs_create_file(stringToUTF8OnStack(path),mode,deviceBackend)))},rename(oldPath,newPath){return FS.handleError(withStackSave(()=>{var oldPathBuffer=stringToUTF8OnStack(oldPath);var newPathBuffer=stringToUTF8OnStack(newPath);return __wasmfs_rename(oldPathBuffer,newPathBuffer)}))},llseek(stream,offset,whence){return FS.handleError(__wasmfs_llseek(stream.fd,BigInt(offset),whence))}};var FS_createPath=FS.createPath;var _exit=exitJS;var _emscripten_runtime_keepalive_check=keepRuntimeAlive;PThread.init();(function(){if(ENVIRONMENT_IS_PTHREAD)return;wasmMemory=new WebAssembly.Memory({initial:26368,maximum:26368,shared:true});updateMemoryViews()})();if(Module["noExitRuntime"])noExitRuntime=Module["noExitRuntime"];if(Module["print"])out=Module["print"];if(Module["printErr"])err=Module["printErr"];if(Module["arguments"])programArgs=Module["arguments"];if(Module["thisProgram"])thisProgram=Module["thisProgram"];var preInit=Module["preInit"];if(preInit){if(typeof preInit==="function")Module["preInit"]=preInit=[preInit];while(preInit.length>0)preInit.shift()()}Module["callMain"]=callMain;Module["ENV"]=ENV;Module["addRunDependency"]=addRunDependency;Module["removeRunDependency"]=removeRunDependency;Module["FS_preloadFile"]=FS_preloadFile;Module["FS_unlink"]=FS_unlink;Module["FS_createPath"]=FS_createPath;Module["FS_createDataFile"]=FS_createDataFile;var proxiedFunctionTable=[exitOnMainThread,_proc_exit,pthreadCreateProxied,__setitimer_js,setCanvasElementSizeMainThread,_environ_get,_environ_sizes_get];var ASM_CONSTS={1810680:()=>{if(window.__cemuNetFlush)window.__cemuNetFlush()}};function wasmjit_table_length(){return wasmTable.length}wasmjit_table_length.sig="i";function wasmjit_compile_and_share(modId,epoch,p,len){try{var bytes=HEAPU8.slice(p,p+len);if(globalThis.__wasmJitPublishMod){var mod=new WebAssembly.Module(bytes);globalThis.__wasmJitPublishMod(modId,epoch,mod);return 2}return WebAssembly.validate(bytes)?1:0}catch(e){return 0}}wasmjit_compile_and_share.sig="iiiii";function __asyncjs__wasmjit_instantiate(modId,epoch,p,len,slotBase,n,failStub,unloadedStub,minTableLen){return Asyncify.handleAsync(async()=>{var need=slotBase+n;if(need<minTableLen)need=minTableLen;if(wasmTable.length<need)wasmTable.grow(need-wasmTable.length,wasmTable.get(unloadedStub));try{var mod=globalThis.__wasmJitGetMod?await globalThis.__wasmJitGetMod(modId,epoch):null;var shared=mod?1:0;if(!mod){if(len<=0)throw new Error("missing shared module "+modId);mod=new WebAssembly.Module(HEAPU8.slice(p,p+len));if(globalThis.__wasmJitPublishMod)globalThis.__wasmJitPublishMod(modId,epoch,mod)}new WebAssembly.Instance(mod,{e:{m:wasmMemory,t:wasmTable}});return shared?2:1}catch(e){if(!globalThis.__wasmjitErrs)globalThis.__wasmjitErrs=0;if(globalThis.__wasmjitErrs++<10)err("[wasmjit] instantiate failed: "+e);var stub=wasmTable.get(failStub);for(var i=0;i<n;i++)wasmTable.set(slotBase+i,stub);return 0}})}__asyncjs__wasmjit_instantiate.sig="iiiiiiiiii";function httpfs_js_read(url,buf,len,offset){var urlStr=UTF8ToString(url);var pf=globalThis.__pcLocalFile;if(pf&&urlStr.indexOf("/pc-local/")!==-1&&typeof FileReaderSync!=="undefined")try{if(offset>=pf.size||len===0)return 0;var end0=Math.min(pf.size,offset+len);var frs0=globalThis.__cemuFRS||(globalThis.__cemuFRS=new FileReaderSync);var ab0=frs0.readAsArrayBuffer(pf.slice(offset,end0));var src0=new Uint8Array(ab0);var n00=Math.min(src0.length,len);HEAPU8.set(src0.subarray(0,n00),buf>>>0);return n00}catch(e){}var xhr=new XMLHttpRequest;xhr.open("GET",urlStr,false);xhr.responseType="arraybuffer";xhr.setRequestHeader("Range","bytes="+offset+"-"+(offset+len-1));try{xhr.send(null)}catch(e){return-5}if(xhr.status!==206&&xhr.status!==200)return-5;var data=new Uint8Array(xhr.response);if(xhr.status===200)data=data.subarray(offset,offset+len);var n=Math.min(data.length,len);HEAPU8.set(data.subarray(0,n),buf);return n}httpfs_js_read.sig="iiiid";function httpfs_js_get_text(url){var urlStr=UTF8ToString(url);var pf=globalThis.__pcLocalFile;if(pf&&urlStr.indexOf("/pc-local/")!==-1)return stringToNewUTF8(JSON.stringify({files:[{path:"game.wua",size:pf.size}]}));var xhr=new XMLHttpRequest;xhr.open("GET",urlStr,false);try{xhr.send(null)}catch(e){return 0}if(xhr.status!==200)return 0;return stringToNewUTF8(xhr.responseText)}httpfs_js_get_text.sig="ii";function pcRenderYield(vsync) {
      return Asyncify.handleAsync(async () => {
        const start = performance.now();
        const pending = pcQueueGuard?.renderDrain();
        if (pending) await pending;
        const queueDone = performance.now();
        if (vsync && typeof requestAnimationFrame === "function") {
          await new Promise(resolve => requestAnimationFrame(resolve));
        } else {
          await Promise.resolve();
        }
        const yEnd = performance.now();
        pcPresenter?.addWait(queueDone - start, yEnd - queueDone);
        const ya = globalThis.pcYieldAcc ??= {n:0,q:0,b:0};
        ya.n++; ya.q += queueDone - start; ya.b += yEnd - queueDone;
        if (ya.n >= 200) { (typeof Module !== "undefined" && Module.print || console.log)("[Cemu] yieldstats: calls " + ya.n + " queueMsAvg " + (ya.q/ya.n).toFixed(2) + " browserMsAvg " + (ya.b/ya.n).toFixed(2)); ya.n=0; ya.q=0; ya.b=0; }
      });
    }
function __asyncjs__wgr_yield(){return pcRenderYield(false)}__asyncjs__wgr_yield.sig="v";function __asyncjs__wgr_yield_vsync(){return pcRenderYield(true)}__asyncjs__wgr_yield_vsync.sig="v";function wgr_flush_pass_cmds(passPtr,ptr,wordCount){var objs=WebGPU.Internals.jsObjects;var pass=objs[passPtr>>>0];if(!pass)return;var u32=HEAPU32;var i32=HEAP32;var f32=HEAPF32;var i=ptr>>>2;var end=i+(wordCount>>>0);var lastBufPtr=0;var lastBuf=null;var bc=self._wgrBlendColor||(self._wgrBlendColor={r:0,g:0,b:0,a:0});while(i<end){var op=u32[i++];switch(op){case 1:pass.setPipeline(objs[u32[i++]]);break;case 2:var g=u32[i++];var bg=objs[u32[i++]];var n=u32[i++];if(n===0)pass.setBindGroup(g,bg);else{pass.setBindGroup(g,bg,u32,i,n);i+=n}break;case 3:var slot=u32[i++];var bp=u32[i++];if(bp!==lastBufPtr){lastBufPtr=bp;lastBuf=objs[bp]}pass.setVertexBuffer(slot,lastBuf,u32[i++],u32[i++]);break;case 4:var ibp=u32[i++];var fmt=u32[i++]?"uint32":"uint16";pass.setIndexBuffer(objs[ibp],fmt,u32[i++]);break;case 5:pass.setViewport(f32[i],f32[i+1],f32[i+2],f32[i+3],f32[i+4],f32[i+5]);i+=6;break;case 6:pass.setScissorRect(u32[i],u32[i+1],u32[i+2],u32[i+3]);i+=4;break;case 7:pass.setStencilReference(u32[i++]);break;case 8:bc.r=f32[i];bc.g=f32[i+1];bc.b=f32[i+2];bc.a=f32[i+3];i+=4;pass.setBlendConstant(bc);break;case 9:pass.drawIndexed(u32[i],u32[i+1],u32[i+2],i32[i+3],u32[i+4]);i+=5;break;case 10:pass.draw(u32[i],u32[i+1],u32[i+2],u32[i+3]);i+=4;break}}}wgr_flush_pass_cmds.sig="viii";function wgr_naga_translate(src,len,stage,isError){return pcTranslateShader(src,len,stage,isError)}function pcTranslateUncached(src,len,stage,isError){if(!self.cemuNaga){var url=new URL("naga_shim.wasm",self.location.href).toString();var xhr=new XMLHttpRequest;xhr.open("GET",url,false);xhr.responseType="arraybuffer";xhr.send(null);var mod=new WebAssembly.Module(xhr.response);self.cemuNaga=new WebAssembly.Instance(mod,{}).exports}var e=self.cemuNaga;var p=e.shim_alloc(len);new Uint8Array(e.memory.buffer,p,len).set(HEAPU8.subarray(src,src+len));var rc=e.shim_translate(p,len,stage);e.shim_free(p,len);var out=new Uint8Array(e.memory.buffer,e.shim_result_ptr(),e.shim_result_len());var outPtr=_malloc(out.length+1);HEAPU8.set(out,outPtr);HEAPU8[outPtr+out.length]=0;HEAP32[isError>>2]=rc;return outPtr}wgr_naga_translate.sig="iiiii";var _free,_malloc,_pthread_self,_emwgpuCreateBindGroup,_emwgpuCreateBindGroupLayout,_emwgpuCreateCommandBuffer,_emwgpuCreateCommandEncoder,_emwgpuCreateComputePassEncoder,_emwgpuCreateComputePipeline,_emwgpuCreateExternalTexture,_emwgpuCreatePipelineLayout,_emwgpuCreateQuerySet,_emwgpuCreateRenderBundle,_emwgpuCreateRenderBundleEncoder,_emwgpuCreateRenderPassEncoder,_emwgpuCreateRenderPipeline,_emwgpuCreateSampler,_emwgpuCreateSurface,_emwgpuCreateTexture,_emwgpuCreateTextureView,_emwgpuCreateAdapter,_emwgpuImportBuffer,_emwgpuCreateDevice,_emwgpuCreateQueue,_emwgpuCreateShaderModule,_emwgpuOnCreateRenderPipelineCompleted,_emwgpuOnDeviceLostCompleted,_emwgpuOnMapAsyncCompleted,_emwgpuOnRequestAdapterCompleted,_emwgpuOnRequestDeviceCompleted,_emwgpuOnUncapturedError,__emscripten_proxy_main,__emscripten_set_offscreencanvas_size_on_thread,__emscripten_thread_init,___set_thread_state,__emscripten_thread_crashed,_emscripten_proxy_execute_queue,_emscripten_proxy_finish,__emscripten_run_js_on_main_thread_done,__emscripten_run_js_on_main_thread,__emscripten_thread_free_data,__emscripten_thread_exit,__emscripten_timeout,__emscripten_check_mailbox,_memalign,___trap,_emscripten_stack_set_limits,__emscripten_stack_restore,__emscripten_stack_alloc,_emscripten_stack_get_current,__wasmfs_read_file,__wasmfs_write_file,__wasmfs_mkdir,__wasmfs_rmdir,__wasmfs_open,__wasmfs_mknod,__wasmfs_unlink,__wasmfs_chdir,__wasmfs_symlink,__wasmfs_readlink,__wasmfs_write,__wasmfs_pwrite,__wasmfs_chmod,__wasmfs_fchmod,__wasmfs_lchmod,__wasmfs_llseek,__wasmfs_rename,__wasmfs_read,__wasmfs_pread,__wasmfs_truncate,__wasmfs_ftruncate,__wasmfs_close,__wasmfs_mmap,__wasmfs_msync,__wasmfs_munmap,__wasmfs_utime,__wasmfs_stat,__wasmfs_lstat,__wasmfs_mount,__wasmfs_readdir_start,__wasmfs_readdir_get,__wasmfs_readdir_finish,__wasmfs_get_cwd,_wasmfs_create_jsimpl_backend,__wasmfs_opfs_record_entry,_wasmfs_create_file,_wasmfs_unmount,wasmTable;function assignWasmExports(wasmExports){Module["_cemu_web_net_shm"]=wasmExports["cemu_web_net_shm"];_free=wasmExports["free"];_malloc=wasmExports["malloc"];Module["_cemu_web_zone_addr"]=wasmExports["cemu_web_zone_addr"];_pthread_self=wasmExports["pthread_self"];Module["_cemu_web_audio_ring"]=wasmExports["cemu_web_audio_ring"];Module["_cemu_web_set_volume"]=wasmExports["cemu_web_set_volume"];Module["_cemu_web_set_audio_delay"]=wasmExports["cemu_web_set_audio_delay"];Module["_cemu_web_set_pad_open"]=wasmExports["cemu_web_set_pad_open"];Module["_cemu_web_dump_threads"]=wasmExports["cemu_web_dump_threads"];Module["_cemu_web_set_key"]=wasmExports["cemu_web_set_key"];Module["_cemu_web_set_analog"]=wasmExports["cemu_web_set_analog"];Module["_cemu_web_set_mouse"]=wasmExports["cemu_web_set_mouse"];Module["_cemu_web_set_pad_mouse"]=wasmExports["cemu_web_set_pad_mouse"];Module["_cemu_web_set_mouse_right"]=wasmExports["cemu_web_set_mouse_right"];Module["_cemu_web_add_mouse_wheel"]=wasmExports["cemu_web_add_mouse_wheel"];Module["_cemu_web_release_all"]=wasmExports["cemu_web_release_all"];Module["_cemu_web_set_controller"]=wasmExports["cemu_web_set_controller"];Module["_cemu_web_set_controller_type"]=wasmExports["cemu_web_set_controller_type"];Module["_cemu_web_get_rumble"]=wasmExports["cemu_web_get_rumble"];Module["_cemu_web_set_timer_shift"]=wasmExports["cemu_web_set_timer_shift"];Module["_cemu_web_nfc_path_buf"]=wasmExports["cemu_web_nfc_path_buf"];Module["_cemu_web_touch_nfc"]=wasmExports["cemu_web_touch_nfc"];Module["_cemu_web_set_log_flags"]=wasmExports["cemu_web_set_log_flags"];Module["_cemu_web_set_upside_down"]=wasmExports["cemu_web_set_upside_down"];Module["_cemu_web_set_vsync"]=wasmExports["cemu_web_set_vsync"];Module["_cemu_web_set_gamma"]=wasmExports["cemu_web_set_gamma"];Module["_cemu_web_set_scale_filter"]=wasmExports["cemu_web_set_scale_filter"];Module["_cemu_web_get_mem_mb"]=wasmExports["cemu_web_get_mem_mb"];Module["_main"]=wasmExports["__main_argc_argv"];Module["_cemu_web_request_screenshot"]=wasmExports["cemu_web_request_screenshot"];Module["_cemu_web_screenshot_seq"]=wasmExports["cemu_web_screenshot_seq"];Module["_cemu_web_screenshot_w"]=wasmExports["cemu_web_screenshot_w"];Module["_cemu_web_screenshot_h"]=wasmExports["cemu_web_screenshot_h"];Module["_cemu_web_screenshot_ptr"]=wasmExports["cemu_web_screenshot_ptr"];Module["_cemu_web_trace_frame"]=wasmExports["cemu_web_trace_frame"];Module["_cemu_web_debug_skip_ps"]=wasmExports["cemu_web_debug_skip_ps"];Module["_cemu_web_debug_read_tex"]=wasmExports["cemu_web_debug_read_tex"];Module["_cemu_web_debug_show_tex"]=wasmExports["cemu_web_debug_show_tex"];Module["_cemu_web_debug_show_sub"]=wasmExports["cemu_web_debug_show_sub"];Module["_cemu_web_debug_show_rect"]=wasmExports["cemu_web_debug_show_rect"];Module["_cemu_web_debug_dump_ps"]=wasmExports["cemu_web_debug_dump_ps"];Module["_cemu_web_debug_dump_ps_skip"]=wasmExports["cemu_web_debug_dump_ps_skip"];Module["_cemu_web_debug_dump_uf"]=wasmExports["cemu_web_debug_dump_uf"];Module["_cemu_web_debug_skip_draws"]=wasmExports["cemu_web_debug_skip_draws"];Module["_cemu_web_debug_tex_draws"]=wasmExports["cemu_web_debug_tex_draws"];Module["_cemu_web_debug_dump_draw"]=wasmExports["cemu_web_debug_dump_draw"];Module["_cemu_web_debug_xfb_read"]=wasmExports["cemu_web_debug_xfb_read"];Module["_cemu_web_debug_identity_lut"]=wasmExports["cemu_web_debug_identity_lut"];Module["_cemu_web_debug_dump_uf_rt"]=wasmExports["cemu_web_debug_dump_uf_rt"];Module["_cemu_web_debug_dump_upload"]=wasmExports["cemu_web_debug_dump_upload"];Module["_cemu_web_debug_flags"]=wasmExports["cemu_web_debug_flags"];Module["_cemu_web_debug_null_tex"]=wasmExports["cemu_web_debug_null_tex"];Module["_cemu_web_debug_list_tex"]=wasmExports["cemu_web_debug_list_tex"];Module["_cemu_web_debug_phys_ptr"]=wasmExports["cemu_web_debug_phys_ptr"];Module["_cemu_web_debug_psovr_buf"]=wasmExports["cemu_web_debug_psovr_buf"];Module["_cemu_web_debug_set_psovr"]=wasmExports["cemu_web_debug_set_psovr"];_emwgpuCreateBindGroup=wasmExports["emwgpuCreateBindGroup"];_emwgpuCreateBindGroupLayout=wasmExports["emwgpuCreateBindGroupLayout"];_emwgpuCreateCommandBuffer=wasmExports["emwgpuCreateCommandBuffer"];_emwgpuCreateCommandEncoder=wasmExports["emwgpuCreateCommandEncoder"];_emwgpuCreateComputePassEncoder=wasmExports["emwgpuCreateComputePassEncoder"];_emwgpuCreateComputePipeline=wasmExports["emwgpuCreateComputePipeline"];_emwgpuCreateExternalTexture=wasmExports["emwgpuCreateExternalTexture"];_emwgpuCreatePipelineLayout=wasmExports["emwgpuCreatePipelineLayout"];_emwgpuCreateQuerySet=wasmExports["emwgpuCreateQuerySet"];_emwgpuCreateRenderBundle=wasmExports["emwgpuCreateRenderBundle"];_emwgpuCreateRenderBundleEncoder=wasmExports["emwgpuCreateRenderBundleEncoder"];_emwgpuCreateRenderPassEncoder=wasmExports["emwgpuCreateRenderPassEncoder"];_emwgpuCreateRenderPipeline=wasmExports["emwgpuCreateRenderPipeline"];_emwgpuCreateSampler=wasmExports["emwgpuCreateSampler"];_emwgpuCreateSurface=wasmExports["emwgpuCreateSurface"];_emwgpuCreateTexture=wasmExports["emwgpuCreateTexture"];_emwgpuCreateTextureView=wasmExports["emwgpuCreateTextureView"];_emwgpuCreateAdapter=wasmExports["emwgpuCreateAdapter"];_emwgpuImportBuffer=wasmExports["emwgpuImportBuffer"];_emwgpuCreateDevice=wasmExports["emwgpuCreateDevice"];_emwgpuCreateQueue=wasmExports["emwgpuCreateQueue"];_emwgpuCreateShaderModule=wasmExports["emwgpuCreateShaderModule"];_emwgpuOnCreateRenderPipelineCompleted=wasmExports["emwgpuOnCreateRenderPipelineCompleted"];_emwgpuOnDeviceLostCompleted=wasmExports["emwgpuOnDeviceLostCompleted"];_emwgpuOnMapAsyncCompleted=wasmExports["emwgpuOnMapAsyncCompleted"];_emwgpuOnRequestAdapterCompleted=wasmExports["emwgpuOnRequestAdapterCompleted"];_emwgpuOnRequestDeviceCompleted=wasmExports["emwgpuOnRequestDeviceCompleted"];_emwgpuOnUncapturedError=wasmExports["emwgpuOnUncapturedError"];wasmExports["_emscripten_tls_init"];__emscripten_proxy_main=Module["__emscripten_proxy_main"]=wasmExports["_emscripten_proxy_main"];__emscripten_set_offscreencanvas_size_on_thread=wasmExports["_emscripten_set_offscreencanvas_size_on_thread"];__emscripten_thread_init=wasmExports["_emscripten_thread_init"];___set_thread_state=wasmExports["__set_thread_state"];__emscripten_thread_crashed=wasmExports["_emscripten_thread_crashed"];_emscripten_proxy_execute_queue=wasmExports["emscripten_proxy_execute_queue"];_emscripten_proxy_finish=wasmExports["emscripten_proxy_finish"];__emscripten_run_js_on_main_thread_done=wasmExports["_emscripten_run_js_on_main_thread_done"];__emscripten_run_js_on_main_thread=wasmExports["_emscripten_run_js_on_main_thread"];__emscripten_thread_free_data=wasmExports["_emscripten_thread_free_data"];__emscripten_thread_exit=wasmExports["_emscripten_thread_exit"];__emscripten_timeout=wasmExports["_emscripten_timeout"];__emscripten_check_mailbox=wasmExports["_emscripten_check_mailbox"];_memalign=wasmExports["memalign"];___trap=wasmExports["__trap"];_emscripten_stack_set_limits=wasmExports["emscripten_stack_set_limits"];__emscripten_stack_restore=wasmExports["_emscripten_stack_restore"];__emscripten_stack_alloc=wasmExports["_emscripten_stack_alloc"];_emscripten_stack_get_current=wasmExports["emscripten_stack_get_current"];__wasmfs_read_file=wasmExports["_wasmfs_read_file"];__wasmfs_write_file=wasmExports["_wasmfs_write_file"];__wasmfs_mkdir=wasmExports["_wasmfs_mkdir"];__wasmfs_rmdir=wasmExports["_wasmfs_rmdir"];__wasmfs_open=wasmExports["_wasmfs_open"];__wasmfs_mknod=wasmExports["_wasmfs_mknod"];__wasmfs_unlink=wasmExports["_wasmfs_unlink"];__wasmfs_chdir=wasmExports["_wasmfs_chdir"];__wasmfs_symlink=wasmExports["_wasmfs_symlink"];__wasmfs_readlink=wasmExports["_wasmfs_readlink"];__wasmfs_write=wasmExports["_wasmfs_write"];__wasmfs_pwrite=wasmExports["_wasmfs_pwrite"];__wasmfs_chmod=wasmExports["_wasmfs_chmod"];__wasmfs_fchmod=wasmExports["_wasmfs_fchmod"];__wasmfs_lchmod=wasmExports["_wasmfs_lchmod"];__wasmfs_llseek=wasmExports["_wasmfs_llseek"];__wasmfs_rename=wasmExports["_wasmfs_rename"];__wasmfs_read=wasmExports["_wasmfs_read"];__wasmfs_pread=wasmExports["_wasmfs_pread"];__wasmfs_truncate=wasmExports["_wasmfs_truncate"];__wasmfs_ftruncate=wasmExports["_wasmfs_ftruncate"];__wasmfs_close=wasmExports["_wasmfs_close"];__wasmfs_mmap=wasmExports["_wasmfs_mmap"];__wasmfs_msync=wasmExports["_wasmfs_msync"];__wasmfs_munmap=wasmExports["_wasmfs_munmap"];__wasmfs_utime=wasmExports["_wasmfs_utime"];__wasmfs_stat=wasmExports["_wasmfs_stat"];__wasmfs_lstat=wasmExports["_wasmfs_lstat"];__wasmfs_mount=wasmExports["_wasmfs_mount"];__wasmfs_readdir_start=wasmExports["_wasmfs_readdir_start"];__wasmfs_readdir_get=wasmExports["_wasmfs_readdir_get"];__wasmfs_readdir_finish=wasmExports["_wasmfs_readdir_finish"];__wasmfs_get_cwd=wasmExports["_wasmfs_get_cwd"];_wasmfs_create_jsimpl_backend=wasmExports["wasmfs_create_jsimpl_backend"];__wasmfs_opfs_record_entry=wasmExports["_wasmfs_opfs_record_entry"];_wasmfs_create_file=wasmExports["wasmfs_create_file"];_wasmfs_unmount=wasmExports["wasmfs_unmount"];wasmTable=wasmExports["__indirect_function_table"]}var wasmImports;function assignWasmImports(){wasmImports={__assert_fail:___assert_fail,__asyncjs__wasmjit_instantiate,__asyncjs__wgr_yield,__asyncjs__wgr_yield_vsync,__call_sighandler:___call_sighandler,__pthread_create_js:___pthread_create_js,__syscall_getegid32:___syscall_getegid32,__syscall_geteuid32:___syscall_geteuid32,__syscall_getgid32:___syscall_getgid32,__syscall_getuid32:___syscall_getuid32,_abort_js:__abort_js,_emscripten_init_main_thread_js:__emscripten_init_main_thread_js,_emscripten_notify_mailbox_postmessage:__emscripten_notify_mailbox_postmessage,_emscripten_receive_on_main_thread_js:__emscripten_receive_on_main_thread_js,_emscripten_runtime_keepalive_clear:__emscripten_runtime_keepalive_clear,_emscripten_thread_cleanup:__emscripten_thread_cleanup,_emscripten_thread_mailbox_await:__emscripten_thread_mailbox_await,_emscripten_thread_set_strongref:__emscripten_thread_set_strongref,_gmtime_js:__gmtime_js,_localtime_js:__localtime_js,_setitimer_js:__setitimer_js,_timegm_js:__timegm_js,_tzset_js:__tzset_js,_wasmfs_copy_preloaded_file_data:__wasmfs_copy_preloaded_file_data,_wasmfs_get_num_preloaded_dirs:__wasmfs_get_num_preloaded_dirs,_wasmfs_get_num_preloaded_files:__wasmfs_get_num_preloaded_files,_wasmfs_get_preloaded_child_path:__wasmfs_get_preloaded_child_path,_wasmfs_get_preloaded_file_mode:__wasmfs_get_preloaded_file_mode,_wasmfs_get_preloaded_file_size:__wasmfs_get_preloaded_file_size,_wasmfs_get_preloaded_parent_path:__wasmfs_get_preloaded_parent_path,_wasmfs_get_preloaded_path_name:__wasmfs_get_preloaded_path_name,_wasmfs_jsimpl_alloc_file:__wasmfs_jsimpl_alloc_file,_wasmfs_jsimpl_free_file:__wasmfs_jsimpl_free_file,_wasmfs_jsimpl_get_size:__wasmfs_jsimpl_get_size,_wasmfs_jsimpl_read:__wasmfs_jsimpl_read,_wasmfs_jsimpl_set_size:__wasmfs_jsimpl_set_size,_wasmfs_jsimpl_write:__wasmfs_jsimpl_write,_wasmfs_opfs_close_access:__wasmfs_opfs_close_access,_wasmfs_opfs_close_blob:__wasmfs_opfs_close_blob,_wasmfs_opfs_flush_access:__wasmfs_opfs_flush_access,_wasmfs_opfs_free_directory:__wasmfs_opfs_free_directory,_wasmfs_opfs_free_file:__wasmfs_opfs_free_file,_wasmfs_opfs_get_child:__wasmfs_opfs_get_child,_wasmfs_opfs_get_entries:__wasmfs_opfs_get_entries,_wasmfs_opfs_get_size_access:__wasmfs_opfs_get_size_access,_wasmfs_opfs_get_size_blob:__wasmfs_opfs_get_size_blob,_wasmfs_opfs_get_size_file:__wasmfs_opfs_get_size_file,_wasmfs_opfs_init_root_directory:__wasmfs_opfs_init_root_directory,_wasmfs_opfs_insert_directory:__wasmfs_opfs_insert_directory,_wasmfs_opfs_insert_file:__wasmfs_opfs_insert_file,_wasmfs_opfs_move_file:__wasmfs_opfs_move_file,_wasmfs_opfs_open_access:__wasmfs_opfs_open_access,_wasmfs_opfs_open_blob:__wasmfs_opfs_open_blob,_wasmfs_opfs_open_shared_access:__wasmfs_opfs_open_shared_access,_wasmfs_opfs_read_access:__wasmfs_opfs_read_access,_wasmfs_opfs_read_blob:__wasmfs_opfs_read_blob,_wasmfs_opfs_remove_child:__wasmfs_opfs_remove_child,_wasmfs_opfs_set_size_access:__wasmfs_opfs_set_size_access,_wasmfs_opfs_set_size_file:__wasmfs_opfs_set_size_file,_wasmfs_opfs_write_access:__wasmfs_opfs_write_access,_wasmfs_stdin_get_char:__wasmfs_stdin_get_char,_wasmfs_thread_utils_heartbeat:__wasmfs_thread_utils_heartbeat,clock_time_get:_clock_time_get,emscripten_asm_const_async_on_main_thread:_emscripten_asm_const_async_on_main_thread,emscripten_check_blocking_allowed:_emscripten_check_blocking_allowed,emscripten_date_now:_emscripten_date_now,emscripten_err:_emscripten_err,emscripten_exit_with_live_runtime:_emscripten_exit_with_live_runtime,emscripten_get_callstack:_emscripten_get_callstack,emscripten_get_heap_max:_emscripten_get_heap_max,emscripten_get_now:_emscripten_get_now,emscripten_has_asyncify:_emscripten_has_asyncify,emscripten_num_logical_cores:_emscripten_num_logical_cores,emscripten_out:_emscripten_out,emscripten_resize_heap:_emscripten_resize_heap,emscripten_runtime_keepalive_check:_emscripten_runtime_keepalive_check,emscripten_set_canvas_element_size:_emscripten_set_canvas_element_size,emscripten_unwind_to_js_event_loop:_emscripten_unwind_to_js_event_loop,emwgpuAdapterRequestDevice:_emwgpuAdapterRequestDevice,emwgpuBufferDestroy:_emwgpuBufferDestroy,emwgpuBufferGetConstMappedRange:_emwgpuBufferGetConstMappedRange,emwgpuBufferMapAsync:_emwgpuBufferMapAsync,emwgpuBufferUnmap:_emwgpuBufferUnmap,emwgpuDelete:_emwgpuDelete,emwgpuDeviceCreateBuffer:_emwgpuDeviceCreateBuffer,emwgpuDeviceCreateRenderPipelineAsync:_emwgpuDeviceCreateRenderPipelineAsync,emwgpuDeviceCreateShaderModule:_emwgpuDeviceCreateShaderModule,emwgpuDeviceDestroy:_emwgpuDeviceDestroy,emwgpuGetPreferredFormat:_emwgpuGetPreferredFormat,emwgpuInstanceRequestAdapter:_emwgpuInstanceRequestAdapter,emwgpuWaitAny:_emwgpuWaitAny,environ_get:_environ_get,environ_sizes_get:_environ_sizes_get,exit:_exit,httpfs_js_get_text,httpfs_js_read,memory:wasmMemory,proc_exit:_proc_exit,random_get:_random_get,wasmjit_compile_and_share,wasmjit_table_length,wgpuAdapterGetLimits:_wgpuAdapterGetLimits,wgpuAdapterHasFeature:_wgpuAdapterHasFeature,wgpuCommandEncoderBeginComputePass:_wgpuCommandEncoderBeginComputePass,wgpuCommandEncoderBeginRenderPass:_wgpuCommandEncoderBeginRenderPass,wgpuCommandEncoderCopyBufferToBuffer:_wgpuCommandEncoderCopyBufferToBuffer,wgpuCommandEncoderCopyBufferToTexture:_wgpuCommandEncoderCopyBufferToTexture,wgpuCommandEncoderCopyTextureToBuffer:_wgpuCommandEncoderCopyTextureToBuffer,wgpuCommandEncoderCopyTextureToTexture:_wgpuCommandEncoderCopyTextureToTexture,wgpuCommandEncoderFinish:_wgpuCommandEncoderFinish,wgpuComputePassEncoderDispatchWorkgroups:_wgpuComputePassEncoderDispatchWorkgroups,wgpuComputePassEncoderEnd:_wgpuComputePassEncoderEnd,wgpuComputePassEncoderSetBindGroup:_wgpuComputePassEncoderSetBindGroup,wgpuComputePassEncoderSetPipeline:_wgpuComputePassEncoderSetPipeline,wgpuComputePipelineGetBindGroupLayout:_wgpuComputePipelineGetBindGroupLayout,wgpuDeviceCreateBindGroup:_wgpuDeviceCreateBindGroup,wgpuDeviceCreateBindGroupLayout:_wgpuDeviceCreateBindGroupLayout,wgpuDeviceCreateCommandEncoder:_wgpuDeviceCreateCommandEncoder,wgpuDeviceCreateComputePipeline:_wgpuDeviceCreateComputePipeline,wgpuDeviceCreatePipelineLayout:_wgpuDeviceCreatePipelineLayout,wgpuDeviceCreateRenderPipeline:_wgpuDeviceCreateRenderPipeline,wgpuDeviceCreateSampler:_wgpuDeviceCreateSampler,wgpuDeviceCreateTexture:_wgpuDeviceCreateTexture,wgpuInstanceCreateSurface:_wgpuInstanceCreateSurface,wgpuQueueSubmit:_wgpuQueueSubmit,wgpuQueueWriteBuffer:_wgpuQueueWriteBuffer,wgpuQueueWriteTexture:_wgpuQueueWriteTexture,wgpuRenderPassEncoderDraw:_wgpuRenderPassEncoderDraw,wgpuRenderPassEncoderDrawIndexed:_wgpuRenderPassEncoderDrawIndexed,wgpuRenderPassEncoderEnd:_wgpuRenderPassEncoderEnd,wgpuRenderPassEncoderSetBindGroup:_wgpuRenderPassEncoderSetBindGroup,wgpuRenderPassEncoderSetIndexBuffer:_wgpuRenderPassEncoderSetIndexBuffer,wgpuRenderPassEncoderSetPipeline:_wgpuRenderPassEncoderSetPipeline,wgpuRenderPassEncoderSetScissorRect:_wgpuRenderPassEncoderSetScissorRect,wgpuRenderPassEncoderSetViewport:_wgpuRenderPassEncoderSetViewport,wgpuSurfaceConfigure:_wgpuSurfaceConfigure,wgpuSurfaceGetCurrentTexture:_wgpuSurfaceGetCurrentTexture,wgpuSurfaceUnconfigure:_wgpuSurfaceUnconfigure,wgpuTextureCreateView:_wgpuTextureCreateView,wgpuTextureDestroy:_wgpuTextureDestroy,wgpuTextureGetDimension:_wgpuTextureGetDimension,wgpuTextureGetHeight:_wgpuTextureGetHeight,wgpuTextureGetMipLevelCount:_wgpuTextureGetMipLevelCount,wgpuTextureGetUsage:_wgpuTextureGetUsage,wgpuTextureGetWidth:_wgpuTextureGetWidth,wgr_flush_pass_cmds,wgr_naga_translate}}var startWorker;if(ENVIRONMENT_IS_PTHREAD){var initializedJS=false;self.onunhandledrejection=e=>{throw e.reason||e};self.onmessage=async function handleMessage(e){try{var msgData=e.data;var cmd=msgData.cmd;if(cmd==1){if(msgData.pcLocalFile)globalThis.__pcLocalFile=msgData.pcLocalFile;Module["pcSmoothGate"]=msgData.pcSmoothGate;Module["pcGrandPrixPacing"]=!!msgData.pcGrandPrixPacing;Module["pcShaderTitle"]=msgData.pcShaderTitle;Module["pcSmooth"]=!!msgData.pcSmooth;Module["pcGpuTrace"]=!!msgData.pcGpuTrace;Module["pcAlignmentTest"]=!!msgData.pcAlignmentTest;Module["pcReplayProfile"]=msgData.pcReplayProfile;Module["pcMobileLimits"]=!!msgData.pcMobileLimits;Module["pcSoftSwizzle"]=!!msgData.pcSoftSwizzle;Module["pcLowMem"]=!!msgData.pcLowMem;Module["pcLazyShader"]=!!msgData.pcLazyShader;Module["pcLoadPace"]=!!msgData.pcLoadPace;Module["pcPresent30"]=!!msgData.pcPresent30;Module["pcReusePipelines"]=!!msgData.pcReusePipelines;Module["pcIsolatedPace"]=!!msgData.pcIsolatedPace;Module["pcPacedGpu"]=!!msgData.pcPacedGpu;Module["pcCompactShaderCache"]=!!msgData.pcCompactShaderCache;Module["pcLeanShaders"]=!!msgData.pcLeanShaders;Module["pcShaderTrace"]=!!msgData.pcShaderTrace;Module["pcAttachmentFix"]=!!msgData.pcAttachmentFix;Module["pcRaceLoadSerial"]=!!msgData.pcRaceLoadSerial;Module["pcSerialCompile"]=!!msgData.pcSerialCompile;Module["pcBindingFix"]=!!msgData.pcBindingFix;Module["pcViewless"]=!!msgData.pcViewless;Module["pcSurface"]=!!msgData.pcSurface;Module["pcTexPool"]=!!msgData.pcTexPool;Module["pcMipDrop"]=!!msgData.pcMipDrop;Module["pcColorProbe"]=!!msgData.pcColorProbe;Module["pcNoRg11"]=!!msgData.pcNoRg11;Module["pcTransfer"]=!!msgData.pcTransfer;Module["pcDrawProbe"]=!!msgData.pcDrawProbe;Module["pcQueueGuard"]=!!msgData.pcQueueGuard;Module["pcRetireAfterFence"]=!!msgData.pcRetireAfterFence;Module["pcFrameProbe"]=msgData.pcFrameProbe;Module["pcFreezeShared"]=msgData.pcFreezeShared;Module["pcCaptureOps"]=!!msgData.pcCaptureOps;Module["pcBurstGuard"]=!!msgData.pcBurstGuard;let messageQueue=[];self.onmessage=e=>messageQueue.push(e);startWorker=()=>{postMessage({cmd:3});for(let msg of messageQueue)handleMessage(msg);self.onmessage=handleMessage};for(const handler of msgData.handlers)if(!Module[handler]||Module[handler].proxy){Module[handler]=(...args)=>{postMessage({cmd:9,handler,args})};if(handler=="print")out=Module[handler];if(handler=="printErr")err=Module[handler]}wasmMemory=msgData.wasmMemory;updateMemoryViews();wasmModule=msgData.wasmModule;createWasm();run();startWorker()}else if(cmd==2){establishStackSpace(msgData.pthread_ptr);__emscripten_thread_init(msgData.pthread_ptr,0,0,1,0,0);PThread.receiveOffscreenCanvases(msgData);PThread.threadInitTLS();__emscripten_thread_mailbox_await(msgData.pthread_ptr);if(!initializedJS)initializedJS=true;try{await invokeEntryPoint(msgData.start_routine,msgData.arg)}catch(ex){if(ex!="unwind")throw ex}}else if(cmd==4){if(initializedJS)checkMailbox()}else if(cmd){err(`worker: received unknown command ${cmd}`);err(msgData)}}catch(ex){if(runtimeInitialized)__emscripten_thread_crashed();throw ex}}}async function callMain(args=[]){var entryFunction=__emscripten_proxy_main;runtimeKeepalivePush();args.unshift(thisProgram);var argc=args.length;var argv=stackAlloc((argc+1)*4);var argv_ptr=argv;for(var arg of args){HEAPU32[argv_ptr>>2]=stringToUTF8OnStack(arg);argv_ptr+=4}HEAPU32[argv_ptr>>2]=0;try{var ret=entryFunction(argc,argv);exitJS(ret);return ret}catch(e){return handleException(e)}}async function run(args=programArgs){if(ENVIRONMENT_IS_PTHREAD){initRuntime();return}preRun();if(runDependencies)await resolveRunDependencies();var setStatus=Module["setStatus"];if(setStatus){setStatus("Running...");await new Promise(resolve=>setTimeout(resolve,1));setTimeout(setStatus,1,"")}if(ABORT)return;initRuntime();Module["onRuntimeInitialized"]?.();var noInitialRun=Module["noInitialRun"]||true;if(!noInitialRun)await callMain(args);postRun()}var wasmExports;if(!ENVIRONMENT_IS_PTHREAD){wasmExports=await createWasm();await run()}if(!ENVIRONMENT_IS_PTHREAD&&typeof PThread!=="undefined"){var __wjMods=Object.create(null);var __wjWaiters=Object.create(null);var __wjEpoch=-1;var __wjHooked=new WeakSet;var __wjAttach=function(w){if(!w||__wjHooked.has(w))return;__wjHooked.add(w);var lfs=globalThis.__cemuLocalFsInit;if(lfs&&lfs.sab&&lfs.worker)try{var ch=new MessageChannel;lfs.worker.postMessage({type:"attach",port:ch.port1},[ch.port1]);w.postMessage({_lfs:"init",sab:lfs.sab,port:ch.port2,files:lfs.preloadedFiles||null},[ch.port2])}catch(err){}w.addEventListener("message",function(e){var d=e.data;if(!d||!d._wj)return;if(d._wj==="put"){if(d.epoch!==__wjEpoch){for(var k in __wjWaiters){var wl=__wjWaiters[k];for(var i=0;i<wl.length;i++)wl[i].w.postMessage({_wj:"res",reqId:wl[i].reqId,mod:null})}__wjMods=Object.create(null);__wjWaiters=Object.create(null);__wjEpoch=d.epoch}if(d.mod){__wjMods[d.id]=d.mod;var list=__wjWaiters[d.id];if(list){delete __wjWaiters[d.id];for(var j=0;j<list.length;j++)list[j].w.postMessage({_wj:"res",reqId:list[j].reqId,mod:d.mod})}}}else if(d._wj==="get")if(d.epoch===__wjEpoch&&__wjMods[d.id])w.postMessage({_wj:"res",reqId:d.reqId,mod:__wjMods[d.id]});else if(d.epoch>=__wjEpoch){var q=__wjWaiters[d.id]||(__wjWaiters[d.id]=[]);q.push({w,reqId:d.reqId})}else w.postMessage({_wj:"res",reqId:d.reqId,mod:null})})};if(PThread.unusedWorkers)PThread.unusedWorkers.forEach(__wjAttach);if(PThread.runningWorkers)PThread.runningWorkers.forEach(__wjAttach);var __origLoadWasm=PThread.loadWasmModuleToWorker;if(__origLoadWasm)PThread.loadWasmModuleToWorker=function(worker){__wjAttach(worker);return __origLoadWasm.call(PThread,worker)}}else if(ENVIRONMENT_IS_PTHREAD){var __wjPending=Object.create(null);var __wjNextReq=1;self.addEventListener("message",function(e){var d=e.data;if(!d)return;if(d._lfs==="init"){globalThis.__cemuLfs={sab:d.sab,ctrl:new Int32Array(d.sab,0,64),u8:new Uint8Array(d.sab),port:d.port,files:d.files||Object.create(null)};return}if(d._wj!=="res")return;var cb=__wjPending[d.reqId];if(cb){delete __wjPending[d.reqId];cb(d.mod)}});globalThis.__wasmJitPublishMod=function(id,epoch,mod){self.postMessage({_wj:"put",id,epoch,mod})};globalThis.__wasmJitGetMod=function(id,epoch){return new Promise(function(resolve){var reqId=__wjNextReq++;__wjPending[reqId]=function(mod){resolve(mod)};self.postMessage({_wj:"get",id,epoch,reqId})})}}
;return Module}})();if(typeof exports==="object"&&typeof module==="object"){module.exports=CemuModule;module.exports.default=CemuModule}else if(typeof define==="function"&&define["amd"])define([],()=>CemuModule);var isPthread=globalThis.name=="em-pthread";isPthread&&CemuModule();
