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
