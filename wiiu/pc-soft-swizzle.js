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
