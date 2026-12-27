// JSPI may suspend at texture creation only outside an acquired canvas frame.
function pcInstallQueueGuard(device, emit = () => {}, limit = 8, timeoutMs = 750) {
  // Opt-in, once per session. Keep transfers, clears and synchronization intact.
  const probe = typeof Module !== "undefined" && Module.pcDrawProbe
    ? {phase:"armed", skipped:0, indexed:0} : null;
  const frameProbe = typeof Module !== "undefined" && Module.pcFrameProbe?.byteLength >= 60
    ? new Int32Array(Module.pcFrameProbe) : null;
  const steadyGate = typeof Module !== "undefined" && Module.pcGrandPrixPacing && Module.pcSmoothGate
    ? new Int32Array(Module.pcSmoothGate) : null;
  const frames = () => typeof pcPresenter === "undefined" ? 0 : pcPresenter?.stats.presented || 0;
  function record(phase, now) {
    probe.phase = phase;
    probe.frame = frames();
    probe.elapsed = Math.round(now - probe.start);
    Module["print"]?.("[PCPROFILE] " + JSON.stringify({kind:"drawProbe",profile:probe}));
  }
  // Limit outstanding submissions before the first render pass draw.
  // Keep the normal budget once the game starts drawing.
  let booting=typeof Module!=="undefined" && !!Module.pcLazyShader;
  let bootWaits=0,firstDrawFrame=null;
  function skipDraw(indexed) {
    if(booting){booting=false;firstDrawFrame=frames();}
    if (probe?.phase !== "active" && probe?.phase !== "skipping") return false;
    const now = performance.now();
    if (frames() - probe.firstFrame >= 3 || now - probe.start >= 8000 || lost) {
      record("resumed", now);
      return false;
    }
    probe.skipped++;
    if (indexed) probe.indexed++;
    if (probe.skipped === 1 || probe.skipped % 512 === 0) record("skipping", now);
    return true;
  }
  const queue = device.queue, submit = queue.submit.bind(queue);
  let submitted = 0, completed = 0, waits = 0, maxAhead = 0, pending = null;
  let lost = false, disabled = false, timeouts = 0, acquired = false, skipped = 0;
  let checkpoints = 0, waitDrains = 0, taskYields = 0, lastYield = 0;
  let candidates = 0, batch = 0, pauses = 0, batchStart = 0, peakBatch = 0;
  let allocationYields = 0, canvasSkips = 0;
  // Use the same estimates as PCLOG. Only pace the loading window following
  // a fast series of small allocations. Never wait on an unsubmitted encoder.
  const bytes=d=>{
  const s=d.size, w=Number(s.width??s[0]??1),h=Number(s.height??s[1]??1),z=Number(s.depthOrArrayLayers??s[2]??1);
  const format=String(d.format||"");let block=1,bpp=4;
  if(/^bc[14]/.test(format)){block=4;bpp=8;}else if(/^bc/.test(format)){block=4;bpp=16;}
  else if(/^r8/.test(format))bpp=1;else if(/^rg8|^r16/.test(format))bpp=2;else if(/^rgba16|^rg32/.test(format))bpp=8;else if(/^rgba32/.test(format))bpp=16;
  let total=0;for(let i=0;i<(d.mipLevelCount||1);i++)total+=Math.ceil(Math.max(1,w>>i)/block)*Math.ceil(Math.max(1,h>>i)/block)*(d.dimension==="3d"?Math.max(1,z>>i):z)*bpp*(d.sampleCount||1);
  return total;
 };
  let until=0, sinceBreak=0, byteBreaks=0, loadFences=0, loadBytes=0;
  let preFences=0, largest=0, lastSerial=0;
  let backgroundFences=0, steadyWaits=0;
  const loading=()=>performance.now()<until;
  function checkpoint(handle) {
    sinceBreak=0;
    lastSerial=submitted;
    const wait=drain();
    if (wait) loadFences++;
    const pause=()=>new Promise(resolve=>setTimeout(resolve,16,handle));
    return wait ? wait.then(pause) : pause();
  }
  function texture(desc, handle) {
    if (until && performance.now()<until && handle!==undefined && !lost) {
      const n=bytes(desc);
      loadBytes+=n;
      sinceBreak+=n;
      largest=Math.max(largest,sinceBreak);
      if (!acquired && sinceBreak>=8388608) {
        byteBreaks++;
        return checkpoint(handle);
      }
    }
    if (desc.format !== "rg11b10ufloat" || desc.dimension !== "2d" ||
        desc.usage !== 23 || desc.size.width > 32 || desc.size.height > 32) return;
    const now = performance.now();
    if (!batch || now - batchStart > 500) {
      batchStart = now;
      batch = 0;
    }
    candidates++;
    peakBatch = Math.max(peakBatch, ++batch);
    // A large load can run thousands of allocations between renderer waits.
    // Return the original Wasm handle after a task break, without waiting for a fence.
    if (handle === undefined || batch < 64 || lost) return;
    if (acquired) { canvasSkips++; return; }
    batch = 0;
    allocationYields++;
    until=now+5000;
    lastSerial=submitted;
    sinceBreak=0;
    return new Promise(resolve => setTimeout(resolve, 16, handle));
  }
  function disable(reason) {
    disabled = true;
    pending?.release();
    emit(reason);
  }
  device.lost.then(info => {
    lost = true;
    disable("lost " + info.reason);
  }, () => disable("device loss notification failed"));

  let progress = null, prefixWaits = 0;
  queue.submit = function(...args) {
    const result = submit(...args);
    const s = ++submitted;
    maxAhead = Math.max(maxAhead, submitted - completed);
    acquired = false;
    if (!progress && !lost) {
      try {
        const signal = queue.onSubmittedWorkDone();
        progress = {serial:s, signal};
        signal.then(() => {
          completed = Math.max(completed, s);
          progress = null;
        }, () => { progress = null; });
      } catch {}
    }
    return result;
  };

  function drain(minimum = booting ? Math.min(4,limit) : limit, checkpoint = null) {
    if (disabled || submitted - completed < minimum) return;
    if (acquired) { skipped++; return; }
    if (pending) return pending.promise;
    const serial = checkpoint?.serial ?? submitted;
    if(booting)bootWaits++;
    waits++;
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    pending = {promise, release};
    if (frameProbe) Atomics.store(frameProbe, 13, serial);
    const timer = setTimeout(() => {
      timeouts++;
      disable("timeout at " + serial);
    }, timeoutMs);
    promise.then(() => {
      clearTimeout(timer);
      pending = null;
      if (frameProbe) Atomics.store(frameProbe, 13, 0);
    });
    try {
      (checkpoint?.signal ?? queue.onSubmittedWorkDone()).then(() => {
        completed = Math.max(completed, serial);
        if (frameProbe) Atomics.store(frameProbe, 14, completed);
        // Resume pacing only after real completion of the overdue fence.
        if (!lost) disabled = false;
        release();
      }, () => disable("rejected at " + serial));
    } catch {
      disable("unavailable at " + serial);
    }
    return promise;
  }
  return {
    texture, skipDraw,
    beforeTexture(desc) {
      // V38's small texture burst also occurs in the menu. Match the large
      // race atlas before allocation, independent of frame rate or menu time.
      if (probe?.phase === "armed" && desc.format === "bc1-rgba-unorm" &&
          desc.usage === 7 && (desc.mipLevelCount ?? 1) === 1) {
        const size = desc.size;
        const width = size.width ?? size[0];
        const height = size.height ?? size[1];
        if (height === 4096 && (width === 4092 || width === 4076)) {
          probe.trigger = [desc.format,width,height,submitted];
          probe.firstFrame = frames();
          probe.start = performance.now();
          record("active", probe.start);
        }
      }
      if (!until || performance.now() >= until || acquired || disabled || lost ||
          bytes(desc) < 4194304 || submitted === completed) return;
      const target = submitted;
      preFences++;
      // An existing fence may cover only an earlier submission.
      return drain(1)?.then(() => {
        if (completed < target && !acquired && !disabled && !lost) return drain(1);
      });
    },
    drain,
    loading,
    renderDrain() {
      if (booting || loading()) return drain();
      const ahead=submitted-completed;
      if (ahead < limit) return;
      // A fence already in flight can release an older prefix without waiting
      // for newly queued work. At twice the budget, drain the full queue.
      const prefix=progress && ahead<limit*2 && progress.serial>completed && progress.serial<submitted
        ? progress : null;
      const wait=drain(limit,prefix);
      if(wait){steadyWaits++;if(prefix)prefixWaits++;}
      return wait;
    },
    afterWait() {
      checkpoints++;
      if (until && !acquired && !lost && submitted-lastSerial>=8 && performance.now()<until) {
        waitDrains++;
        return checkpoint();
      }
      // Keep ordinary frame presentation off the extra wait path.
      if (acquired || lost || batch < 96 || performance.now() - batchStart > 500) return;
      batch = 0;
      pauses++;
      const wait = drain();
      if (wait) {
        waitDrains++;
        return wait.then(() => new Promise(resolve => setTimeout(resolve, 16)));
      }
      // An overdue fence must not prevent the worker from servicing tasks.
      if (disabled && submitted - lastYield >= 4) {
        taskYields++;
        lastYield = submitted;
        return new Promise(resolve => setTimeout(resolve, 16));
      }
      return new Promise(resolve => setTimeout(resolve, 16));
    },
    acquire() { acquired = true; },
    stats: () => ({bootWaits,firstDrawFrame,drawProbe:probe, submitted, completed, waits, maxAhead, lost, disabled, timeouts, skipped, checkpoints, waitDrains, taskYields, candidates, peakBatch, pauses, allocationYields, canvasSkips, preFences, byteBreaks, loadFences, loadBytes, largest, backgroundFences, steadyWaits, prefixWaits, presentation:typeof pcPresenter==="undefined"?null:{...pcPresenter?.stats}, retirement:typeof pcRetire==="undefined"?null:pcRetire?.stats()})
  };
}
