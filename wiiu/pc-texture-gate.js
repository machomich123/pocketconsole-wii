// Resource creation pacing: the renderer already uses JSPI on this pthread.
function pcTextureGate(create, getDevice, enabled, clock=()=>performance.now(), sleep=ms=>new Promise(r=>setTimeout(r,ms)), report=()=>{}){
 if(!enabled)return create;
 let start=clock(),count=0,batches=0,total=0;
 function gated(devicePtr,descriptor){
  const now=clock();
  if(now-start>=40){start=now;count=0;}
  if(count<16){count++;return create(devicePtr,descriptor);}
  const n=++batches,t=clock();total+=count;
  if(n<=3||n%10===0)report("begin "+n+" completed="+total);
  // Yield to WebKit's GPU IPC. Do not finish an open encoder, destroy live
  // resources, reorder writes, or wait for work that has not been submitted.
  return (async()=>{
   await sleep(Math.max(12,40-(clock()-start)));
   start=clock();count=1;
   const result=create(devicePtr,descriptor);
   if(n<=3||n%10===0)report("end "+n+" ms="+Math.round(clock()-t));
   return result;
  })();
 }
 gated.isAsync=true;
 return gated;
}
