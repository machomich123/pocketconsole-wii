// V35 final 290 ms: +133 textures, ~58 MiB net, 35 pipelines and 16 submits.
// Synthetic descriptors; no copyrighted shaders or game assets.
async function pcLab(report, modes=['textures','pipelines','draw','mixed','paced']) {
 const timerSamples=[];
 for(let i=0;i<16;i++){
   const start=performance.now();
   await new Promise(resolve=>setTimeout(resolve,16));
   timerSamples.push(Math.round(performance.now()-start-16));
 }
 report({type:'workerTiming',timerSamples,cores:navigator.hardwareConcurrency});
 report({type:'start',mode:'adapter'});
 const adapter=await navigator.gpu?.requestAdapter();
 if(!adapter) throw Error('No WebGPU adapter');
 const device=await adapter.requestDevice();
 report({type:'adapter',limits:{
   maxTextureDimension2D:device.limits.maxTextureDimension2D,
   maxBufferSize:device.limits.maxBufferSize,
   bc:adapter.features.has('texture-compression-bc')
 }});
 const code=`
 @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
 return vec4f(f32(i&1u)*4.-1.,f32(i>>1u)*4.-1.,0.,1.);}
 override shade:f32=0.5;
 @fragment fn fs()->@location(0) vec4f{return vec4f(shade,0.,0.,1.);}
 `;
 let lost=false;
 device.lost.then(i=>{lost=true;if(i.reason!=='destroyed')report({type:'lost',reason:i.reason})});
 function pipeline(i) {
   const module=device.createShaderModule({code:code.replace('0.5;',String((i+1)/100)+';')});
   return device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
     fragment:{module,entryPoint:'fs',constants:{shade:i/35},targets:[{format:'rgba16float'}]},
     depthStencil:{format:'depth32float',depthWriteEnabled:true,depthCompare:'always'}});
 }
 async function fence() {
   let timer;
   try{await Promise.race([device.queue.onSubmittedWorkDone(),new Promise((_,reject)=>{
     timer=setTimeout(()=>reject(Error('GPU timeout')),20000);
   })]);}finally{clearTimeout(timer);}
 }
 // Retain a bounded texture set while submitting ordinary draw and copy work.
 // Report in chunks so an interrupted tab keeps the last completed interval.
 async function sustained(){
   const mode='sustained',period=1000/60,frames=384;
   const phaseStart=performance.now();
   const textures=[];
   let last=phaseStart, batch=[], worst=0;
   report({type:'start',mode,frames,textureBudgetMiB:114});
   function texture(label,width,height,format,usage){
     const resource=device.createTexture({label,size:[width,height],format,usage});
     textures.push(resource);
     return resource;
   }
   try{
     const color=texture('Lab frame',1280,720,'rgba16float',17).createView();
     const depth=texture('Lab depth',1280,720,'depth32float',16).createView();
     const output=texture('Lab output',1280,720,'rgba16float',2);
     const pipe=pipeline(0);
     // Explicitly initialize one texture every four frames to exercise native allocation.
     for(let frame=1;frame<=frames;frame++){
       if(lost)throw Error('Device lost');
       const before=performance.now();
       let stagingView=null;
       if(frame%4===1){
         stagingView=texture('Lab retained',512,512,'rgba8unorm',16).createView();
       }
       const enc=device.createCommandEncoder();
       if(stagingView){
         enc.beginRenderPass({colorAttachments:[{view:stagingView,loadOp:'clear',clearValue:{r:0,g:0,b:0,a:1},storeOp:'store'}]}).end();
       }
       const pass=enc.beginRenderPass({colorAttachments:[{view:color,loadOp:'clear',clearValue:{r:0,g:0,b:0,a:1},storeOp:'store'}],
           depthStencilAttachment:{view:depth,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});
       pass.setPipeline(pipe);
       pass.draw(3);
       pass.end();
       enc.copyTextureToTexture({texture:textures[0]},{texture:output},[1280,720,1]);
       device.queue.submit([enc.finish()]);
       const submitted=performance.now();
       if(frame%8===0)await fence();
       const fenced=performance.now();
       const delay=Math.max(0,period-(fenced-before));
       await new Promise(resolve=>setTimeout(resolve,delay));
       const now=performance.now(),gap=Math.round(now-last);
       last=now;
       worst=Math.max(worst,gap);
       batch.push([gap,Math.round(submitted-before),Math.round(fenced-submitted),
         Math.round(now-fenced),Math.round(20*1280*720/1048576+textures.length-3)]);
       if(frame%32===0){
         report({type:'frameBatch',mode,firstFrame:frame-batch.length+1,
           columns:'gapMs encodeSubmitMs fenceMs timerMs estimatedTextureMiB',rows:batch});
         batch=[];
       }
     }
     report({type:'pass',mode,frames,maxGapMs:worst,ms:Math.round(performance.now()-phaseStart)});
   }finally{for(const resource of textures)resource.destroy();}
 }
 async function raceLoad() {
   const mode='race-load',textures=[],pipelines=[];
   const baseMiB=71, targetMiB=145, pipelineCount=379, duration=6847;
   report({type:'start',mode,baseMiB,targetMiB,pipelineCount,duration});
   device.pushErrorScope('validation');
   function allocate(count){
     const encoder=device.createCommandEncoder();
     for(let i=0;i<count;i++){
       const texture=device.createTexture({size:[512,512],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT});
       textures.push(texture);
       encoder.beginRenderPass({colorAttachments:[{view:texture.createView(),loadOp:'clear',storeOp:'store'}]}).end();
     }
     device.queue.submit([encoder.finish()]);
   }
   try{
     for(let i=0;i<baseMiB;i+=8)allocate(Math.min(8,baseMiB-i));
     await fence();
     const start=performance.now(),batches=20;
     for(let i=1;i<=batches;i++){
       if(lost)throw Error('Device lost');
       const target=baseMiB+Math.floor((targetMiB-baseMiB)*i/batches);
       allocate(target-textures.length);
       const count=Math.floor(pipelineCount*i/batches);
       while(pipelines.length<count)pipelines.push(pipeline(pipelines.length));
       report({type:'progress',mode,step:i,liveTextureMiB:textures.length,pipelines:pipelines.length});
       const delay=start+duration*i/batches-performance.now();
       if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
     }
     await fence();
     const error=await device.popErrorScope();
     if(error)throw Error(error.message);
     report({type:'pass',mode,liveTextureMiB:textures.length,pipelines:pipelines.length,ms:Math.round(performance.now()-start)});
   }finally{for(const texture of textures)texture.destroy();}
 }
 try{
 if(modes.includes('race-load')){
   await raceLoad();
   return true;
 }
 for(const mode of modes) {
   report({type:'start',mode});
   const mixed=mode==='mixed'||mode==='paced',draw=mixed||mode==='draw';
   device.pushErrorScope('validation');
   const textures=[],pipes=[];
   let bytes=0,submits=0,maxPipelineMs=0,fenceMs=0;
   function texture(width,height,format){
     const t=device.createTexture({size:[width,height],format,usage:23});
     textures.push(t);bytes+=width*height*(format==='rgba16float'?8:4);return t;
   }
   const color=draw?texture(256,256,'rgba16float').createView():null;
   const depth=draw?texture(256,256,'depth32float').createView():null;
   if(mode==='draw')pipes.push(pipeline(0));
   const start=performance.now();
   try{
    for(let i=0;i<133;i++){
     if(lost)throw Error('Device lost');
     if((mixed||mode==='textures')&&i>= (draw?2:0)){
       const side=i<75?384:256;
       texture(side,side,'rgba8unorm').createView();
     }
     if((mixed||mode==='pipelines')&&(i%4===0||i===131)){
       const before=performance.now();
       pipes.push(pipeline(pipes.length));
       maxPipelineMs=Math.max(maxPipelineMs,performance.now()-before);
     }
     if(i%32===0)report({type:'progress',mode,step:i,textures:textures.length,bytes,pipelines:pipes.length,submits});
     if(draw && i%8===7){
       const enc=device.createCommandEncoder();
       const pass=enc.beginRenderPass({colorAttachments:[{view:color,loadOp:'clear',clearValue:[0,0,0,1],storeOp:'store'}],
          depthStencilAttachment:{view:depth,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});
       pass.setPipeline(pipes.at(-1));pass.draw(3);pass.end();device.queue.submit([enc.finish()]);submits++;
     }
     if(mode==='paced'&&i%16===15){await fence();await new Promise(r=>setTimeout(r,16));}
     else if(i%4===3){const delay=start+290*(i+1)/133-performance.now();if(delay>1)await new Promise(r=>setTimeout(r,delay));}
    }
    const beforeFence=performance.now();
    await fence();
    fenceMs=performance.now()-beforeFence;
    const error=await device.popErrorScope();
    if(error)throw Error(error.message);
    report({type:'pass',mode,textures:textures.length,bytes,pipelines:pipes.length,submits,maxPipelineMs:Math.round(maxPipelineMs),fenceMs:Math.round(fenceMs),ms:Math.round(performance.now()-start)});
   }finally{for(const t of textures)t.destroy();}
 }
 device.pushErrorScope('validation');
 await sustained();
 const error=await device.popErrorScope();
 if(error)throw Error(error.message);
 }finally{device.destroy();}
 return true;
}

onmessage=({data})=>pcLab(x=>postMessage(x),data==='race-load'?['race-load']:undefined).then(()=>postMessage({type:'done'}),e=>postMessage({type:'error',message:String(e).slice(0,300)}));
