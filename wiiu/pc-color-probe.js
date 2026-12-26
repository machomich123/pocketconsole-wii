// Opt-in (&colorprobe) read-only live WebGPU pipeline X-ray for diagnosing iOS Metal
// color/texture bugs directly on the real device with <16 KiB overhead and 0 FPS impact.
// Captures sampled pixels from live 3D LUTs and 1280x720 render targets (rg11b10ufloat,
// rgb10a2unorm, rgba8unorm, rgba16float, bgra8unorm) + unique swizzle strings into PCLOG 1.
function pcInstallColorProbe(device, report) {
  const rawCreateTex = device.createTexture.bind(device);
  const rawCreateEnc = device.createCommandEncoder.bind(device);
  const rawCreatePipe = device.createRenderPipeline.bind(device);
  const rawCreateMod = device.createShaderModule.bind(device);
  const rawCreateBg = device.createBindGroup.bind(device);
  const rawCreateBuf = device.createBuffer.bind(device);
  const rawCreateSamp = device.createSampler.bind(device);
  const q = device.queue;
  const rawSubmit = q.submit.bind(q);

  const tracked = new Map(); // tex -> meta
  const viewToTex = new WeakMap();
  const swizzleByFmt = new Map(); // fmt -> Set of swizzles
  let submits = 0, running = false, snapshots = 0;

  function recordSwz(fmt, sw) {
    if (!sw) return;
    let s = swizzleByFmt.get(fmt);
    if (!s) { s = new Set(); swizzleByFmt.set(fmt, s); }
    if (s.size < 12) s.add(sw);
  }

  function isInteresting(d) {
    if (!d || !d.size) return false;
    const dim = d.dimension || "2d";
    const w = d.size.width ?? d.size[0] ?? 0;
    const h = d.size.height ?? d.size[1] ?? 0;
    const z = d.size.depthOrArrayLayers ?? d.size[2] ?? 1;
    const fmt = String(d.format || "");
    const u = d.usage || 0;
    if (dim === "3d" && (u & 4) && w >= 4 && h >= 4 && z >= 4) return true;
    if (dim === "2d" && (u & 16) && (u & 4) && w >= 640 && h >= 360 && !/depth|stencil|uint|sint/.test(fmt)) return true;
    if (dim === "2d" && /snorm/.test(fmt) && (u & 16) && (u & 4) && w >= 64) return true;
    return false;
  }

  const origCreateTex = device.createTexture.bind(device);
  device.createTexture = function(d) {
    const t = origCreateTex(d);
    const fmt = String(d?.format || "");
    const interesting = isInteresting(d);
    if (interesting) {
      const w = d.size.width ?? d.size[0] ?? 0;
      const h = d.size.height ?? d.size[1] ?? 0;
      const z = d.size.depthOrArrayLayers ?? d.size[2] ?? 1;
      tracked.set(t, {
        dim: d.dimension || "2d", fmt, w, h, z, mips: d.mipLevelCount || 1, usage: d.usage || 0,
        rp: 0, lastSubmit: 0, slices: new Set(), b2t: 0, t2t: 0, wt: 0, swz: new Set(), destroyed: false
      });
    }
    const origView = t.createView.bind(t);
    t.createView = function(vd) {
      if (vd?.swizzle) {
        recordSwz(fmt, vd.swizzle);
        const m = tracked.get(t);
        if (m && m.swz.size < 8) m.swz.add(vd.swizzle);
      }
      const v = origView(vd);
      if (interesting && v && typeof v === "object") viewToTex.set(v, t);
      return v;
    };
    const origDestroy = t.destroy.bind(t);
    t.destroy = function() {
      const m = tracked.get(t);
      if (m) { m.destroyed = true; tracked.delete(t); }
      return origDestroy();
    };
    return t;
  };

  const origWriteTex = q.writeTexture.bind(q);
  q.writeTexture = function(dst, ...rest) {
    const m = dst && tracked.get(dst.texture);
    if (m) m.wt++;
    return origWriteTex(dst, ...rest);
  };

  const origCreateEnc = device.createCommandEncoder.bind(device);
  device.createCommandEncoder = function(...args) {
    const enc = origCreateEnc(...args);
    const origRP = enc.beginRenderPass.bind(enc);
    enc.beginRenderPass = function(desc) {
      if (desc?.colorAttachments) {
        for (const ca of desc.colorAttachments) {
          if (!ca?.view) continue;
          const tex = tracked.has(ca.view) ? ca.view : viewToTex.get(ca.view);
          const m = tex && tracked.get(tex);
          if (m) {
            m.rp++;
            m.lastSubmit = submits;
            if (ca.depthSlice !== undefined && m.slices.size < 64) m.slices.add(ca.depthSlice);
          }
        }
      }
      return origRP(desc);
    };
    const origB2T = enc.copyBufferToTexture.bind(enc);
    enc.copyBufferToTexture = function(src, dst, size) {
      const m = dst && tracked.get(dst.texture);
      if (m) m.b2t++;
      return origB2T(src, dst, size);
    };
    const origT2T = enc.copyTextureToTexture.bind(enc);
    enc.copyTextureToTexture = function(src, dst, size) {
      const m = dst && tracked.get(dst.texture);
      if (m) m.t2t++;
      return origT2T(src, dst, size);
    };
    return enc;
  };

  let vsMod = null, sampNear = null, sampLin = null;
  const pipeCache = new Map();
  function getPipe(kind) {
    if (pipeCache.has(kind)) return pipeCache.get(kind);
    if (!vsMod) {
      vsMod = rawCreateMod({ code: `
        @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
          var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
          return vec4f(p[i], 0.0, 1.0);
        }` });
      sampNear = rawCreateSamp({ magFilter: "nearest", minFilter: "nearest" });
      sampLin = rawCreateSamp({ magFilter: "linear", minFilter: "linear" });
    }
    let fsCode;
    if (kind === "3d") {
      // Output 5 pixels horizontally: x=0:(0,0,0), x=1:(1,0,0), x=2:(0,1,0), x=3:(0,0,1), x=4:(1,1,1)
      fsCode = `
        @group(0) @binding(0) var s: sampler;
        @group(0) @binding(1) var t: texture_3d<f32>;
        @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
          let idx = u32(p.x);
          var uv = vec3f(0.03, 0.03, 0.03);
          if (idx == 1u) { uv = vec3f(0.97, 0.03, 0.03); }
          else if (idx == 2u) { uv = vec3f(0.03, 0.97, 0.03); }
          else if (idx == 3u) { uv = vec3f(0.03, 0.03, 0.97); }
          else if (idx == 4u) { uv = vec3f(0.97, 0.97, 0.97); }
          else if (idx == 5u) { uv = vec3f(0.50, 0.50, 0.97); }
          let c = textureSampleLevel(t, s, uv, 0.0);
          return vec4f(clamp(c.rgb, vec3f(0.0), vec3f(1.0)), 1.0);
        }`;
    } else if (kind === "2d-array") {
      // Sample sky(0.5,0.12), mid(0.5,0.45), road(0.5,0.85) on layer 0 (x=0..2) and layer 1 (x=3..5)
      fsCode = `
        @group(0) @binding(0) var s: sampler;
        @group(0) @binding(1) var t: texture_2d_array<f32>;
        @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
          let idx = u32(p.x);
          let layer = select(0i, 1i, idx >= 3u);
          let k = idx % 3u;
          var uv = vec2f(0.5, 0.12);
          if (k == 1u) { uv = vec2f(0.5, 0.45); }
          else if (k == 2u) { uv = vec2f(0.5, 0.85); }
          let c = textureSampleLevel(t, s, uv, layer, 0.0);
          return vec4f(clamp(c.rgb, vec3f(0.0), vec3f(1.0)), 1.0);
        }`;
    } else {
      // 2D RT: x=0:sky(0.5,0.12), x=1:leftSky(0.2,0.15), x=2:mid(0.5,0.45), x=3:road(0.5,0.85), x=4:roadL(0.35,0.88), x=5:roadR(0.65,0.88)
      fsCode = `
        @group(0) @binding(0) var s: sampler;
        @group(0) @binding(1) var t: texture_2d<f32>;
        @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
          let idx = u32(p.x);
          var uv = vec2f(0.5, 0.12);
          if (idx == 1u) { uv = vec2f(0.2, 0.15); }
          else if (idx == 2u) { uv = vec2f(0.5, 0.45); }
          else if (idx == 3u) { uv = vec2f(0.5, 0.85); }
          else if (idx == 4u) { uv = vec2f(0.35, 0.88); }
          else if (idx == 5u) { uv = vec2f(0.65, 0.88); }
          let c = textureSampleLevel(t, s, uv, 0.0);
          return vec4f(clamp(c.rgb, vec3f(0.0), vec3f(1.0)), 1.0);
        }`;
    }
    const fsMod = rawCreateMod({ code: fsCode });
    const pipe = rawCreatePipe({
      layout: "auto",
      vertex: { module: vsMod, entryPoint: "vs" },
      fragment: { module: fsMod, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }
    });
    pipeCache.set(kind, pipe);
    return pipe;
  }

  async function sampleTex(tex, m) {
    if (m.destroyed) return null;
    const kind = m.dim === "3d" ? "3d" : (m.z > 1 ? "2d-array" : "2d");
    const outTex = rawCreateTex({ size: [8, 1, 1], format: "rgba8unorm", usage: 16 | 1 });
    const readBuf = rawCreateBuf({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      device.pushErrorScope("validation");
      const pipe = getPipe(kind);
      const viewDesc = kind === "3d" ? { dimension: "3d" }
        : kind === "2d-array" ? { dimension: "2d-array", baseMipLevel: 0, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: m.z }
        : { dimension: "2d", baseMipLevel: 0, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1 };
      // Bypass wrapped createView to sample true underlying texture without swizzle side effects
      const view = GPUTexture.prototype.createView.call(tex, viewDesc);
      const bg = rawCreateBg({
        layout: pipe.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: kind === "3d" ? sampLin : sampNear }, { binding: 1, resource: view }]
      });
      const enc = rawCreateEnc();
      const rp = enc.beginRenderPass({ colorAttachments: [{ view: GPUTexture.prototype.createView.call(outTex), loadOp: "clear", storeOp: "store", clearValue: [0,0,0,1] }] });
      rp.setPipeline(pipe); rp.setBindGroup(0, bg); rp.draw(3); rp.end();
      enc.copyTextureToBuffer({ texture: outTex }, { buffer: readBuf, bytesPerRow: 256 }, [6, 1, 1]);
      rawSubmit([enc.finish()]);
      const err = await device.popErrorScope();
      if (err) return { err: err.message.slice(0, 120) };
      await readBuf.mapAsync(GPUMapMode.READ);
      const raw = new Uint8Array(readBuf.getMappedRange()).slice(0, 24);
      readBuf.unmap();
      const px = [];
      for (let i = 0; i < 6; i++) px.push([raw[i*4], raw[i*4+1], raw[i*4+2]]);
      return px;
    } catch (e) {
      return { err: String(e?.message || e).slice(0, 120) };
    } finally {
      try { outTex.destroy(); } catch {}
      try { readBuf.destroy(); } catch {}
    }
  }

  async function capture(tag) {
    if (running) return;
    running = true;
    try {
      const luts = [], rts = [];
      const entries = [...tracked.entries()].filter(([, m]) => !m.destroyed);
      // Sample all 3D LUTs first (up to 6)
      for (const [tex, m] of entries) {
        if (m.dim === "3d" && luts.length < 6) {
          const px = await sampleTex(tex, m);
          luts.push({
            s: `${m.fmt}:${m.w}x${m.h}x${m.z}`,
            rp: m.rp, sl: m.slices.size, b2t: m.b2t, t2t: m.t2t, wt: m.wt,
            swz: [...m.swz],
            px // [000, R, G, B, W, midB]
          });
        }
      }
      // Sort 2D RTs by most recently rendered so active in-race RTs always appear ahead of menu RTs
      const rts2d = entries
        .filter(([, m]) => m.dim === "2d" && m.rp > 0)
        .sort((a, b) => (b[1].lastSubmit - a[1].lastSubmit) || (b[1].rp - a[1].rp));
      for (const [tex, m] of rts2d) {
        if (rts.length >= 10) break;
        const px = await sampleTex(tex, m);
        const nonZero = Array.isArray(px) && px.some(c => c[0] > 2 || c[1] > 2 || c[2] > 2);
        if (nonZero || /snorm|rg11/.test(m.fmt)) {
          rts.push({
            s: `${m.fmt}:${m.w}x${m.h}x${m.z}`,
            rp: m.rp, swz: [...m.swz], px
          });
        }
      }
      const swzSummary = {};
      for (const [k, v] of swizzleByFmt.entries()) {
        if (/rg11|rgb10|bc5|bc4|snorm/.test(k)) swzSummary[k] = [...v].slice(0, 8);
      }
      snapshots++;
      report?.({ tag, submits, luts, rts, swz: swzSummary });
    } finally {
      running = false;
    }
  }

  // Zero overhead during menu & track loading (menu already proved healthy blue [17,179,239]):
  // only capture cleanly once inside the race!
  const triggerPoints = [9200, 10200, 11200, 12400, 13600, 15000];
  let nextIdx = 0;
  const origSubmit = q.submit.bind(q);
  q.submit = function(cbs) {
    const r = origSubmit(cbs);
    submits++;
    if (nextIdx < triggerPoints.length && submits >= triggerPoints[nextIdx] && !running) {
      const tag = "s" + triggerPoints[nextIdx];
      nextIdx++;
      setTimeout(() => { capture(tag); }, 10);
    }
    return r;
  };

  return { capture, stats: () => ({ submits, snapshots, tracked: tracked.size }) };
}
