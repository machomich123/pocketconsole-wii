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
