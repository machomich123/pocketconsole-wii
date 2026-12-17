function pcGpuInstrument(device){
 if(!Module["pcGpuTrace"]||!device)return;
 let budget=400,seen=new Set(),ring=[],tracked=new WeakSet(),next=0;
 const report=(where,message)=>{
  const msg=String(message||"").slice(0,230),key=where+":"+msg;
  if(seen.has(key)||seen.size>=8)return;seen.add(key);
  const line="[PCGPU] "+where+": "+msg+" | recent "+ring.slice(-8).join(" > ");
  Module["printErr"]?.(line.slice(0,480));
  // GPU messages already reach the main thread through printErr.
 };
 function wrap(obj,name,scope,after){
  if(!obj||typeof obj[name]!=="function")return;
  const orig=obj[name];try{Object.defineProperty(obj,name,{configurable:true,value:function(...args){
   ring.push(name);if(ring.length>20)ring.shift();
   let scoped=scope&&budget>0&&seen.size<8;
   if(scoped){budget--;device.pushErrorScope("validation");}
   try{let out=orig.apply(this,args);after?.(out,args);return out;}
   catch(e){report(name,e.message);throw e;}
   finally{if(scoped){let at=++next;device.popErrorScope().then(e=>{if(e)report(name+" #"+at,e.message);}).catch(e=>report(name+" scope",e.message));}}
  }});}catch(e){report("instrument "+name,e.message);}
 }
 function pass(p){if(!p||tracked.has(p))return;tracked.add(p);
  for(const n of ["setPipeline","setBindGroup","setVertexBuffer","setIndexBuffer","setViewport","setScissorRect","draw","drawIndexed","dispatchWorkgroups","end"])wrap(p,n, n==="end"||n==="setPipeline"||n==="setBindGroup"||n==="setViewport"||n==="setScissorRect");}
 function enc(e){if(!e||tracked.has(e))return;tracked.add(e);
  for(const n of ["beginRenderPass","beginComputePass"])wrap(e,n,true,pass);
  for(const n of ["copyBufferToBuffer","copyBufferToTexture","copyTextureToBuffer","copyTextureToTexture","clearBuffer","resolveQuerySet","finish"])wrap(e,n,true);
 }
 wrap(device,"createCommandEncoder",true,enc);
 for(const n of ["createTexture","createBuffer","createBindGroup","createBindGroupLayout","createPipelineLayout","createRenderPipeline","createComputePipeline","createShaderModule","createSampler"])wrap(device,n,true);
 for(const n of ["submit","writeBuffer","writeTexture"])wrap(device.queue,n,true);
 device.addEventListener("uncapturederror",e=>report("uncaptured",e.error?.message));
 device.lost.then(e=>report("device lost",e.message)).catch(()=>{});
 Module["printErr"]?.("[PCGPU] GPU trace installed");
}
