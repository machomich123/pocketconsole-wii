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
    const capacity=Math.min(history.length,total);
    if(!capacity)return null;
    const recent=[];
    let elapsed=0,stalls100=0;
    for(let i=0;i<capacity && elapsed<8000;i++){
      const gap=history[(total-1-i)%history.length];
      recent.push(gap);
      elapsed+=gap;
      if(gap>=100)stalls100++;
    }
    const samples=recent.sort((a,b)=>a-b), length=samples.length;
    return {count:length,windowMs:elapsed,avgFps:elapsed?Math.round(length*10000/elapsed)/10:null,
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
