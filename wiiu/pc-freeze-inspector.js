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
