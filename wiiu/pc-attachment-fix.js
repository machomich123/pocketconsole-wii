// WebKit #329399: avoid long-lived view tracking for equivalent color attachments.
function pcInstallAttachmentFix(device){
 const eligible=new WeakMap(),sampled=new WeakMap();
 const bindFix=!!Module.pcBindingFix;let bindMode=false,bindCount=0;
 let mode="unknown",count=0;
 const log=msg=>Module["print"]?.("[PCGPU] attachment shorthand "+msg);
 function wrap(obj,name,fn){const orig=obj[name];if(typeof orig!=="function")return;Object.defineProperty(obj,name,{configurable:true,writable:true,value:function(...args){return fn.call(this,orig,args)}});}
 function tag(tex){
  wrap(tex,"createView",function(orig,[d]){
   const v=orig.call(this,d);
   if(tex.dimension==="2d"&&tex.mipLevelCount===1&&tex.depthOrArrayLayers===1&&
    (!d||((!d.dimension||d.dimension==="2d")&&(!d.format||d.format===tex.format)&&
    (d.baseMipLevel??0)===0&&(d.mipLevelCount??1)===1&&(d.baseArrayLayer??0)===0&&(d.arrayLayerCount??1)===1&&
    (!d.aspect||d.aspect==="all")&&(!d.swizzle||d.swizzle==="rgba")&&(!d.usage||d.usage===tex.usage)))){
    if(tex.usage&16)eligible.set(v,tex);
    if(bindFix&&(tex.usage&4)&&!/depth|stencil/.test(tex.format))sampled.set(v,tex);
   }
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
  wrap(device,"createBindGroup",function(orig,[d]){
   if(!bindMode)return orig.call(this,d);
   let n=0;const entries=Array.from(d.entries,e=>{const t=sampled.get(e.resource);if(!t)return e;n++;return {...e,resource:t};});
   const result=orig.call(this,n?{...d,entries}:d);bindCount+=n;
   if(n&&(bindCount===n||Math.floor(bindCount/1000)!==Math.floor((bindCount-n)/1000)))log("binding converted="+bindCount);
   return result;
  });
 }
 wrap(device,"createCommandEncoder",function(orig,args){
  const enc=orig.apply(this,args);
  wrap(enc,"beginRenderPass",function(f,[d]){
   if(mode!=="supported"||!d?.colorAttachments)return f.call(this,d);
   let changed=0;
   const at=d.colorAttachments.map(a=>{
    if(!a||a.depthSlice!==undefined)return a;
    const t=eligible.get(a.view);
    if(!t)return a;
    changed++;return {...a,view:t};
   });
   if(!changed)return f.call(this,d);
   const result=f.call(this,{...d,colorAttachments:at});count+=changed;
   if(count===1||Math.floor(count/1000)!==Math.floor((count-changed)/1000))log("converted="+count);
   return result;
  });return enc;
 });
}
