// Only pause at renderer yields or completed untimed WebGPU waits, outside canvas acquisition and encoding.
function pcInstallQueueGuard(device, emit = () => {}, limit = 8, timeoutMs = 750) {
  const queue = device.queue, submit = queue.submit.bind(queue);
  let submitted = 0, completed = 0, waits = 0, maxAhead = 0, pending = null;
  let lost = false, disabled = false, timeouts = 0, acquired = false, skipped = 0;
  let checkpoints = 0, waitDrains = 0, taskYields = 0, lastYield = 0;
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
    drain,
    afterWait() {
      checkpoints++;
      if (acquired || lost) return;
      const wait = drain();
      if (wait) {
        waitDrains++;
        return wait;
      }
      // An overdue fence must not prevent the worker from servicing tasks.
      if (disabled && submitted - lastYield >= 4) {
        taskYields++;
        lastYield = submitted;
        return new Promise(resolve => setTimeout(resolve, 0));
      }
    },
    acquire() { acquired = true; },
    stats: () => ({submitted, completed, waits, maxAhead, lost, disabled, timeouts, skipped, checkpoints, waitDrains, taskYields})
  };
}
