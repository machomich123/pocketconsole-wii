// Synthetic operation replay based on V27 counters; no game bytes or shaders.
// Runs in a dedicated worker with shared WASM memory and real GPU submissions.
async function pcPressureLab({mode,rounds=2}){
 const report=(type,data)=>postMessage({type,data});
 const adapter=await navigator.gpu.requestAdapter();if(!adapter)throw Error('No worker GPU adapter');
 const features=['rg11b10ufloat-renderable','texture-compression-bc'].filter(x=>adapter.features.has(x));
 const d=await adapter.requestDevice({requiredFeatures:features});const errors=[],lost=[],logs=[];
 d.addEventListener('uncapturederror',e=>{errors.push(e.error.message);report('gpu-error',e.error.message)});d.lost.then(x=>{if(x.reason!=='destroyed'){lost.push(x.reason);report('lost',x.reason)}});
 let nativeViews=0,nativeTex=0,bytes=0,submits=0;const raw=d.createTexture.bind(d);
 const bpt=x=>x.format==='bc1-rgba-unorm'?0.5:x.format==='bc4-r-unorm'?0.5:x.format==='rgba32uint'?16:4;
 d.createTexture=x=>{nativeTex++;bytes+=x.size[0]*x.size[1]*(x.size[2]||1)*bpt(x);const t=raw(x),v=t.createView.bind(t);t.createView=(...a)=>{nativeViews++;return v(...a)};return t;};
 if(mode!=='baseline'){globalThis.Module={pcBindingFix:true,pcViewless:true,print:x=>logs.push(x)};pcInstallAttachmentFix(d);await new Promise(r=>setTimeout(r,100));}
 const wasm=new WebAssembly.Memory({initial:32768,maximum:32768,shared:true});const heap=new Uint8Array(wasm.buffer);for(let i=0;i<158*1048576;i+=4096)heap[i]=i/4096%251;
 const cacheMB=mode==='tinycache'?32:64;
 const gpuBuffers=[];for(const mb of [cacheMB,16,12,8,6,4,3,2,2,2]){const b=d.createBuffer({size:mb*1048576,usage:12});gpuBuffers.push(b);const data=new Uint8Array(1048576);data.fill(7);for(let i=0;i<mb;i++)d.queue.writeBuffer(b,i*1048576,data);}
 const pipelineLayout=d.createPipelineLayout({bindGroupLayouts:[]});const pipes=[];const modules=[];
 function shader(i){let body='var c=vec3f(0.25,0.5,1.0);';for(let j=0;j<72;j++)body+=`c = fract(c * vec3f(${1+(i%11)/100}, ${1+(j%17)/100}, 1.01) + vec3f(${(i+j)%23/100},0.02,0.03));\n`;return `@vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}@fragment fn f()->@location(0) vec4f{${body}return vec4f(c,1);}`;}
 function compile(i){const m=d.createShaderModule({code:shader(i)});modules.push(m);return d.createRenderPipelineAsync({layout:pipelineLayout,vertex:{module:m,entryPoint:'v'},fragment:{module:m,entryPoint:'f',targets:[{format:'rg11b10ufloat'}]}}).then(p=>{pipes.push(p);return p});}
 for(let i=0;i<161;i+=8)await Promise.all(Array.from({length:Math.min(8,161-i)},(_,j)=>compile(i+j)));
 const pinned=[],warmViews=[];let warmDestroyed=0;
 for(let i=0;i<1396;i++){const temporary=i<899;const dim=temporary?128:156;const t=d.createTexture({size:[dim,dim,1],format:'rgba8unorm',usage:23});const v=t.createView();if(temporary){t.destroy();warmDestroyed++;}else{pinned.push(t);warmViews.push(v);}}
 // Warm the pinned render targets; do not count deferred allocation as committed memory.
 let enc=d.createCommandEncoder();for(const v of warmViews){const pass=enc.beginRenderPass({colorAttachments:[{view:v,loadOp:'clear',storeOp:'store',clearValue:[0.2,0.3,0.4,1]}]});pass.end();}d.queue.submit([enc.finish()]);submits++;await d.queue.onSubmittedWorkDone();
 // Match the 5,050 queue submissions and roughly 252k draws before the V27
 // crash. Reuse long-lived attachments, plus rotating ones, with bounded in-flight work.
 const warmMod=d.createShaderModule({code:`@vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{var p=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));return vec4f(p[i],0,1);}@fragment fn f()->@location(0) vec4f{return vec4f(0.2,0.4,0.6,1);}`});
 const warmPipe=await d.createRenderPipelineAsync({layout:'auto',vertex:{module:warmMod,entryPoint:'v'},fragment:{module:warmMod,entryPoint:'f',targets:[{format:'rgba8unorm'}]}});
 const warmStart=performance.now();let warmDraws=0;
 for(let n=0;n<5050;n++){
  const e=d.createCommandEncoder();for(let j=0;j<25;j++){
   const index=j<17?j:17+(n*8+j-17)%(warmViews.length-17);
   const p=e.beginRenderPass({colorAttachments:[{view:warmViews[index],loadOp:'load',storeOp:'store'}]});p.setPipeline(warmPipe);p.setScissorRect(0,0,1,1);p.draw(3);p.draw(3);p.end();warmDraws+=2;
  }
  d.queue.submit([e.finish()]);submits++;
  if(n%64===63)await d.queue.onSubmittedWorkDone();
  if(n%500===499)report('warm-progress',{mode,submits:n+1,draws:warmDraws,elapsed:performance.now()-warmStart,errors:errors.length});
 }
 await d.queue.onSubmittedWorkDone();report('warm-replay',{mode,submits:5050,draws:warmDraws,elapsed:performance.now()-warmStart,errors:errors.length});
 report('warm',{mode,wasmReserved:heap.length,wasmTouched:158*1048576,gpuBufferBytes:gpuBuffers.reduce((n,b)=>n+b.size,0),textures:nativeTex,bytes,warmDestroyed,pipelines:pipes.length,features});
 const result=[];let retainedGroups=[];const layouts=new Map();for(const dim of ['2d','2d-array'])layouts.set(dim,d.createBindGroupLayout({entries:[{binding:0,visibility:2,texture:{sampleType:'float',viewDimension:dim}}]}));
 const packed=((13<<6)|((14<<6)<<11)|((15<<5)<<22))>>>0;
 async function verify(){const t=d.createTexture({size:[16,16,2],format:'rg11b10ufloat',usage:23});const data=new Uint32Array(256).fill(packed);d.queue.writeTexture({texture:t,origin:[0,0,1]},data,{bytesPerRow:64,rowsPerImage:16},[16,16,1]);const out=d.createTexture({size:[16,16,1],format:'rg11b10ufloat',usage:23});const b=d.createBuffer({size:4096,usage:9});const e=d.createCommandEncoder();e.copyTextureToTexture({texture:t,origin:[0,0,1]},{texture:out},[16,16]);e.copyTextureToBuffer({texture:out},{buffer:b,bytesPerRow:256},[16,16]);d.queue.submit([e.finish()]);await b.mapAsync(1);const pixels=new Uint32Array(b.getMappedRange());let mismatch=0;for(let y=0;y<16;y++)for(let x=0;x<16;x++)if(pixels[y*64+x]!==packed)mismatch++;b.unmap();b.destroy();t.destroy();out.destroy();return mismatch;}
 const before=await verify();
 for(let r=0;r<rounds;r++){
  const start=performance.now(),t0=nativeTex,v0=nativeViews,b0=bytes,s0=submits;let destroyed=0,copies=0,draws=0;const large=[],batch=[];const pending=[];
  let e=d.createCommandEncoder();let prev=null;
  for(let i=0;i<2732;i++){
   const small=i<2148,dim=small?(Math.floor(i/6)%2?16:32):192,layers=small?(i%6)+1:1,format=small?'rg11b10ufloat':'rgba8unorm';const t=d.createTexture({size:[dim,dim,layers],format,usage:23});
   const vd=layers>1?'2d-array':'2d',v=t.createView({dimension:vd,baseArrayLayer:0,arrayLayerCount:layers});
   if(small){
    if(i%12<2){const attachment=layers>1?t.createView({dimension:'2d',baseArrayLayer:0,arrayLayerCount:1}):v;const pass=e.beginRenderPass({colorAttachments:[{view:attachment,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});pass.setPipeline(pipes[(i+r)%pipes.length]);for(let k=0;k<4;k++){pass.draw(3);draws++;}pass.end();batch.push(t);if(prev&&prev.width===t.width){e.copyTextureToTexture({texture:prev},{texture:t},[dim,dim,1]);copies++;}prev=t;}
    else{t.destroy();destroyed++;}
   }else{large.push(t);retainedGroups.push(d.createBindGroup({layout:layouts.get(vd),entries:[{binding:0,resource:v}]}));const pass=e.beginRenderPass({colorAttachments:[{view:v,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]});pass.end();}
   if(i%57===0)pending.push(compile(161+r*48+Math.floor(i/57)));
   if(i%96===95||i===2731){d.queue.submit([e.finish()]);submits++;for(const t of batch)t.destroy();destroyed+=batch.length;batch.length=0;prev=null;e=d.createCommandEncoder();}
   if(i%512===0)report('progress',{mode,round:r,i,elapsed:performance.now()-start,errors:errors.length});
  }
  const issued=performance.now()-start;await Promise.all(pending);await d.queue.onSubmittedWorkDone();const row={mode,round:r,created:nativeTex-t0,destroyed,bytes:bytes-b0,views:nativeViews-v0,submits:submits-s0,copies,draws,issueMs:issued,completeMs:performance.now()-start,pipelines:pipes.length,errors:errors.slice(),lost:lost.slice(),pixelMismatch:await verify()};report('round',row);result.push(row);
  retainedGroups=[];for(const t of large)t.destroy();await d.queue.onSubmittedWorkDone();
 }
 for(const t of pinned)t.destroy();for(const b of gpuBuffers)b.destroy();d.destroy();return {mode,before,rounds:result,errors,lost,logs:logs.slice(-8),heapCheck:heap[4096]};
}
