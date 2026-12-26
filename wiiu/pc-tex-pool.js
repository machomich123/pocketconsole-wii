// Pool short-lived small rg11b10ufloat cubemap-growth textures (<=32x32, z<=5, usage=23)
// across GPU submits so iOS Metal does not allocate/destroy 2,400+ render-target textures during slow fences,
// then auto-drain idle pooled Metal render targets back down to idleKeep once the burst finishes.
function pcInstallTexPool(device, report = null, { maxPerKey = 64, maxTotal = 256, maxBytes = 3 * 1024 * 1024, idleKeep = 2, idleMs = 150 } = {}) {
  const makeTexture = device.createTexture.bind(device);
  const q = device.queue;
  const origSubmit = q.submit.bind(q);
  const free = new Map();
  const live = new WeakSet();
  let retiring = [];
  let flushScheduled = false;
  let idleTimer = null;
  let disabled = false;
  let totalHeld = 0;
  let heldBytes = 0;
  const stats = { hits: 0, misses: 0, pooled: 0, evicted: 0, trimmed: 0, peakHeld: 0 };

  function matchInfo(d) {
    if (!d || d.format !== "rg11b10ufloat" || d.usage !== 23) return null;
    if ((d.dimension ?? "2d") !== "2d" || (d.mipLevelCount ?? 1) !== 1 || (d.sampleCount ?? 1) !== 1) return null;
    const sz = d.size;
    if (!sz) return null;
    const w = sz.width ?? sz[0] ?? 0;
    const h = sz.height ?? sz[1] ?? 0;
    const z = sz.depthOrArrayLayers ?? sz[2] ?? 1;
    if (w < 1 || w > 32 || h < 1 || h > 32 || z < 1 || z > 5) return null;
    if (w <= 8 && h <= 8) return null; // Never recycle 8x8 rg11b10ufloat 3D-LUT slice render targets!
    return { key: `${w}x${h}x${z}`, bytes: w * h * z * 4 };
  }

  function isLargeTrackAlloc(d) {
    if (!d || !d.size) return false;
    const w = d.size.width ?? d.size[0] ?? 0;
    const h = d.size.height ?? d.size[1] ?? 0;
    return w * h >= 512 * 512;
  }

  function scheduleIdleTrim() {
    if (disabled || idleMs <= 0) return;
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
    if (stats.pooled > idleKeep) {
      idleTimer = setTimeout(trimIdle, idleMs);
    }
  }

  function trimIdle() {
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
    if (disabled || stats.pooled <= idleKeep) return;
    let freed = 0;
    // Drain largest key buckets first down to idleKeep so Metal frees page-aligned RT allocations
    // before peak race track loading and shader compilation.
    while (stats.pooled > idleKeep) {
      let bestList = null;
      for (const list of free.values()) {
        if (list.length && (!bestList || list.length > bestList.length)) bestList = list;
      }
      if (!bestList) break;
      const item = bestList.pop();
      totalHeld = Math.max(0, totalHeld - 1);
      heldBytes = Math.max(0, heldBytes - item.bytes);
      stats.pooled = Math.max(0, stats.pooled - 1);
      stats.trimmed++;
      freed++;
      try { item.origDestroy(); } catch {}
    }
    if (freed && report) report({ ...stats });
  }

  function destroyAll() {
    disabled = true;
    if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
    for (const item of retiring) {
      try { item.origDestroy(); } catch {}
    }
    retiring = [];
    for (const list of free.values()) {
      for (const item of list) {
        try { item.origDestroy(); } catch {}
      }
    }
    free.clear();
    totalHeld = 0;
    heldBytes = 0;
    stats.pooled = 0;
  }

  function recycleBatch(batch) {
    if (disabled) {
      for (const item of batch) {
        try { item.origDestroy(); } catch {}
      }
      return;
    }
    for (const item of batch) {
      let list = free.get(item.key);
      if (!list) { list = []; free.set(item.key, list); }
      if (list.length >= maxPerKey) {
        totalHeld--;
        heldBytes = Math.max(0, heldBytes - item.bytes);
        stats.evicted++;
        try { item.origDestroy(); } catch {}
      } else {
        list.push(item);
        stats.pooled++;
      }
    }
    scheduleIdleTrim();
    if (report) report({ ...stats });
  }

  function flushRetiring() {
    flushScheduled = false;
    if (disabled || !retiring.length) return;
    const batch = retiring;
    retiring = [];
    q.onSubmittedWorkDone().then(() => {
      recycleBatch(batch);
      if (retiring.length && !flushScheduled) scheduleFlush();
    }, () => {
      for (const item of batch) {
        try { item.origDestroy(); } catch {}
      }
      destroyAll();
    });
  }

  function scheduleFlush() {
    if (disabled || flushScheduled || !retiring.length) return;
    flushScheduled = true;
    q.onSubmittedWorkDone().then(() => {
      flushScheduled = false;
      if (disabled || !retiring.length) return;
      const batch = retiring;
      retiring = [];
      recycleBatch(batch);
    }, () => {
      flushScheduled = false;
      destroyAll();
    });
  }

  // Only recycle textures after the submit that may still reference them has completed on the GPU.
  q.submit = commandBuffers => {
    const res = origSubmit(commandBuffers);
    if (!disabled && retiring.length) flushRetiring();
    return res;
  };

  device.createTexture = d => {
    const info = disabled ? null : matchInfo(d);
    if (info) {
      const list = free.get(info.key);
      if (list && list.length) {
        const item = list.pop();
        totalHeld--;
        heldBytes = Math.max(0, heldBytes - item.bytes);
        stats.pooled--;
        stats.hits++;
        live.add(item.tex);
        scheduleIdleTrim();
        if (report && (stats.hits <= 5 || stats.hits % 64 === 0)) report({ ...stats });
        return item.tex;
      }
    } else if (stats.pooled > idleKeep && isLargeTrackAlloc(d)) {
      // Deterministic drain: as soon as large track/surface allocation starts, free idle cubemap RTs immediately!
      trimIdle();
    }
    const tex = makeTexture(d);
    if (!info) return tex;
    stats.misses++;
    live.add(tex);
    scheduleIdleTrim();
    const origDestroy = tex.destroy.bind(tex);
    tex.destroy = () => {
      if (!live.has(tex)) return;
      live.delete(tex);
      const list = free.get(info.key);
      if (disabled || totalHeld >= maxTotal || heldBytes + info.bytes > maxBytes || (list && list.length >= maxPerKey)) {
        stats.evicted++;
        origDestroy();
        return;
      }
      totalHeld++;
      heldBytes += info.bytes;
      if (totalHeld > stats.peakHeld) stats.peakHeld = totalHeld;
      retiring.push({ tex, key: info.key, bytes: info.bytes, origDestroy });
      if (!flushScheduled) scheduleFlush();
    };
    return tex;
  };

  return { stats: () => ({ ...stats }), trimIdle, destroyAll };
}
