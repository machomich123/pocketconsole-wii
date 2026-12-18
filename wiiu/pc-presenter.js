// Keep the render target valid across JSPI suspension. Cemu releases the
// frame handle in SwapBuffers after submitting the final rendering commands.
function pcCreatePresenter(device) {
  const contexts = new WeakMap(), frames = new Map();
  const stats = { acquired:0, presented:0, resized:0, stale:0, errors:0 };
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
      const enc = device.createCommandEncoder();
      const target = ctx.getCurrentTexture();
      enc.copyTextureToTexture({texture:tex},{texture:target},
        {width:tex.width,height:tex.height,depthOrArrayLayers:1});
      device.queue.submit([enc.finish()]);
      stats.presented++;
    } catch (error) { stats.errors++; throw error; }
  }
  function close(ctx) {
    const state = contexts.get(ctx);
    if (state) state.current = false;
    contexts.delete(ctx);
  }
  return {configure,acquire,release,close,stats};
}
