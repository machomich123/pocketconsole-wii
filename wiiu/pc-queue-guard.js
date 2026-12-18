// JSPI may suspend at texture creation only outside an acquired canvas frame.
function pcInstallQueueGuard(device, emit = () => {}, limit = 8, timeoutMs = 750) {
  const queue = device.queue, submit = queue.submit.bind(queue);
  let submitted = 0, completed = 0, waits = 0, maxAhead = 0, pending = null;
  let lost = false, disabled = false, timeouts = 0, acquired = false, skipped = 0;
  let checkpoints = 0, waitDrains = 0, taskYields = 0, lastYield = 0;
  let candidates = 0, batch = 0, pauses = 0, batchStart = 0, peakBatch = 0;
  let allocationYields = 0, canvasSkips = 0;
  function texture(desc, handle) {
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

  queue.submit = function(...args) {
    const result = submit(...args);
    submitted++;
    maxAhead = Math.max(maxAhead, submitted - completed);
    acquired = false;
    return result;
  };

  function drain() {
    if (disabled || submitted - completed < limit) return;
    if (acquired) { skipped++; return; }
    if (pending) return pending.promise;
    const serial = submitted;
    waits++;
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    pending = {promise, release};
    const timer = setTimeout(() => {
      timeouts++;
      disable("timeout at " + serial);
    }, timeoutMs);
    promise.then(() => { clearTimeout(timer); pending = null; });
    try {
      queue.onSubmittedWorkDone().then(() => {
        completed = serial;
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
    texture,
    drain,
    afterWait() {
      checkpoints++;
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
    stats: () => ({submitted, completed, waits, maxAhead, lost, disabled, timeouts, skipped, checkpoints, waitDrains, taskYields, candidates, peakBatch, pauses, allocationYields, canvasSkips, presentation:typeof pcPresenter==="undefined"?null:{...pcPresenter?.stats}, retirement:typeof pcRetire==="undefined"?null:pcRetire?.stats()})
  };
}
