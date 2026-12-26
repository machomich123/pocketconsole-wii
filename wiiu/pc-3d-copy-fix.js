// Universal workaround for iOS WebKit/Metal WebGPU bug (verified on iPhone OS 27_3_0):
// GPUCommandEncoder.copyTextureToTexture(2D -> 3D) silently drops writes when dst.origin.z > 0
// (corrupting 3D color-grading LUTs such as MK8's 8x8x8 rg11b10ufloat LUT -> yellow-green 3D
// world + black asphalt/blue/white speckles, while z=0 stays intact).
//
// Fix:
// - Path A (renderable float/unorm/snorm 3D dst + sampleable 2D src): bit-exact textureLoad
//   render-pass blit into dst with depthSlice = dstZ + k (zero staging buffers, verified PASS
//   on iPhone OS 27_3_0 in color-check v7 tests 21a/21b).
// - Path B (non-renderable 3D dst fallback): copyTextureToBuffer -> copyBufferToTexture per slice
//   (verified PASS on iPhone OS 27_3_0 in color-check v7 tests 18a/18b).
function pcInstall3DCopyFix(device, report = null) {
  const rawCreateMod = device.createShaderModule.bind(device);
  const rawCreatePipe = device.createRenderPipeline.bind(device);
  const rawCreateBg = device.createBindGroup.bind(device);
  const rawCreateBuf = device.createBuffer.bind(device);
  const rawCreateEnc = device.createCommandEncoder.bind(device);
  const rawCreateView = GPUTexture.prototype.createView;

  let vsMod = null;
  let fsZeroMod = null;
  let fsOffMod = null;
  const zeroPipes = new Map();
  const offPipes = new Map();
  const stats = { blits: 0, bufCopies: 0, c3d3d: 0, b2t3d: 0, wt3d: 0, raw3d: 0, pass: 0, slices: 0, recent: [] };
  const texIds = new WeakMap();
  let nextTexId = 1;
  function texId(t) {
    if (!t) return 0;
    let id = texIds.get(t);
    if (!id) { id = nextTexId++; texIds.set(t, id); }
    return id;
  }
  function logOp(op) {
    stats.recent.push(op);
    if (stats.recent.length > 80) stats.recent.shift();
  }

  function ensureModules() {
    if (vsMod) return;
    vsMod = rawCreateMod({
      code: `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
        var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
        return vec4f(p[i], 0.0, 1.0);
      }`
    });
    fsZeroMod = rawCreateMod({
      code: `@group(0) @binding(0) var t: texture_2d<f32>;
      @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
        return textureLoad(t, vec2i(i32(p.x), i32(p.y)), 0);
      }`
    });
    fsOffMod = rawCreateMod({
      code: `struct Off { d: vec4i }
      @group(0) @binding(0) var t: texture_2d<f32>;
      @group(0) @binding(1) var<uniform> u: Off;
      @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
        return textureLoad(t, vec2i(i32(p.x) + u.d.x, i32(p.y) + u.d.y), 0);
      }`
    });
  }

  function getPipe(fmt, withOffset) {
    const cache = withOffset ? offPipes : zeroPipes;
    let pipe = cache.get(fmt);
    if (pipe) return pipe;
    ensureModules();
    pipe = rawCreatePipe({
      layout: "auto",
      vertex: { module: vsMod, entryPoint: "vs" },
      fragment: { module: withOffset ? fsOffMod : fsZeroMod, entryPoint: "fs", targets: [{ format: fmt }] }
    });
    cache.set(fmt, pipe);
    return pipe;
  }

  function isFloatOrNormRenderable(fmt) {
    return !/depth|stencil|uint|sint|^bc|^etc2|^eac|^astc/.test(fmt);
  }

  function bytesPerBlockFor(fmt) {
    if (/^r8/.test(fmt)) return [1, 1];
    if (/^rg8|^r16/.test(fmt)) return [1, 2];
    if (/^rgba8|^bgra8|^rgb10a2|^rg11b10|^rgb9e5|^r32|^rg16/.test(fmt)) return [1, 4];
    if (/^rgba16|^rg32/.test(fmt)) return [1, 8];
    if (/^rgba32/.test(fmt)) return [1, 16];
    if (/^bc[14]/.test(fmt)) return [4, 8];
    if (/^bc[23567]/.test(fmt)) return [4, 16];
    return [0, 0];
  }

  function readOrigin(o) {
    if (!o) return [0, 0, 0];
    if (Array.isArray(o)) return [o[0] || 0, o[1] || 0, o[2] || 0];
    return [o.x || 0, o.y || 0, o.z || 0];
  }

  function readSize(s) {
    if (!s) return [1, 1, 1];
    if (Array.isArray(s)) return [s[0] || 1, s[1] || 1, s[2] ?? 1];
    return [s.width || 1, s.height || 1, s.depthOrArrayLayers ?? 1];
  }

  const q = device.queue;
  const rawSubmit = q.submit.bind(q);
  const rawWriteTexture = q.writeTexture.bind(q);
  q.writeTexture = function(dst, data, layout, size) {
    const dTex = dst?.texture;
    if (dTex && dTex.dimension === "3d") {
      const [dx, dy, dz] = readOrigin(dst.origin);
      const [w, h, d] = readSize(size);
      logOp(`W:${dTex.format}:${w}x${h}x${d}@z${dz}/${dTex.depthOrArrayLayers}`);
      if (report) report({ ...stats });
      if (d > 1 && layout?.bytesPerRow && layout?.rowsPerImage) {
        const sliceBytes = layout.bytesPerRow * layout.rowsPerImage;
        const baseOff = layout.offset || 0;
        for (let k = 0; k < d; k++) {
          rawWriteTexture(
            { ...dst, origin: [dx, dy, dz + k] },
            data,
            { ...layout, offset: baseOff + k * sliceBytes },
            [w, h, 1]
          );
        }
        stats.wt3d++;
        stats.slices += d;
        if (report) report({ ...stats });
        return;
      }
    }
    return rawWriteTexture(dst, data, layout, size);
  };
  const cbDeferred = new WeakMap();
  q.submit = function(cbs) {
    const res = rawSubmit(cbs);
    if (Array.isArray(cbs)) {
      for (const cb of cbs) {
        const list = cb && cbDeferred.get(cb);
        if (list) {
          cbDeferred.delete(cb);
          for (const b of list) { try { b.destroy(); } catch {} }
        }
      }
    }
    return res;
  };

  device.createCommandEncoder = function(...args) {
    const enc = rawCreateEnc(...args);
    const rawT2T = enc.copyTextureToTexture.bind(enc);
    const rawT2B = enc.copyTextureToBuffer.bind(enc);
    const rawB2T = enc.copyBufferToTexture.bind(enc);
    const rawRP = enc.beginRenderPass.bind(enc);
    const rawFinish = enc.finish.bind(enc);
    let pending = null;
    const defer = b => { if (!pending) pending = []; pending.push(b); };

    enc.finish = function(...fArgs) {
      const cb = rawFinish(...fArgs);
      if (pending && cb) { cbDeferred.set(cb, pending); pending = null; }
      return cb;
    };

    enc.copyBufferToTexture = function(src, dst, copySize) {
      const dTex = dst?.texture;
      if (dTex && dTex.dimension === "3d") {
        const [dx, dy, dz] = readOrigin(dst.origin);
        const [w, h, d] = readSize(copySize);
        logOp(`B2T:${dTex.format}:${w}x${h}x${d}@z${dz}/${dTex.depthOrArrayLayers} id${texId(dTex)}`);
        if (report) report({ ...stats });
        if (d > 1 && src?.bytesPerRow && src?.rowsPerImage) {
          const sliceBytes = src.bytesPerRow * src.rowsPerImage;
          const baseOff = src.offset || 0;
          for (let k = 0; k < d; k++) {
            rawB2T(
              { ...src, offset: baseOff + k * sliceBytes },
              { ...dst, origin: [dx, dy, dz + k] },
              [w, h, 1]
            );
          }
          stats.b2t3d++;
          stats.slices += d;
          if (report) report({ ...stats });
          return;
        }
      }
      return rawB2T(src, dst, copySize);
    };

    enc.copyTextureToTexture = function(src, dst, copySize) {
      const sTex = src?.texture;
      const dTex = dst?.texture;
      if (sTex && dTex && (sTex.dimension === "2d" || sTex.dimension === "3d") && dTex.dimension === "3d") {
        const [sx, sy, sz] = readOrigin(src.origin);
        const [dx, dy, dz] = readOrigin(dst.origin);
        const [w, h, d] = readSize(copySize);
        const sMip = src.mipLevel || 0;
        const dMip = dst.mipLevel || 0;
        const fmt = String(dTex.format || "");

        // Path A: Render-pass textureLoad blit into 3D depthSlice (2D -> 3D, zero staging buffers, bit-exact)
        if (sTex.dimension === "2d" && (dTex.usage & 16) && (sTex.usage & 4) && (sTex.sampleCount || 1) === 1 &&
            sTex.format === dTex.format && isFloatOrNormRenderable(fmt)) {
          const ox = sx - dx, oy = sy - dy;
          const withOffset = ox !== 0 || oy !== 0;
          const pipe = getPipe(fmt, withOffset);
          let uBuf = null;
          if (withOffset) {
            uBuf = rawCreateBuf({ size: 16, usage: 64, mappedAtCreation: true }); // UNIFORM
            new Int32Array(uBuf.getMappedRange()).set([ox, oy, 0, 0]);
            uBuf.unmap();
            defer(uBuf);
          }
          const dView = rawCreateView.call(dTex, {
            dimension: "3d", baseMipLevel: dMip, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1
          });
          const fullSlice = dx === 0 && dy === 0 && w === dTex.width && h === dTex.height;
          for (let k = 0; k < d; k++) {
            const sView = rawCreateView.call(sTex, {
              dimension: "2d", baseMipLevel: sMip, mipLevelCount: 1, baseArrayLayer: sz + k, arrayLayerCount: 1
            });
            const entries = withOffset
              ? [{ binding: 0, resource: sView }, { binding: 1, resource: { buffer: uBuf } }]
              : [{ binding: 0, resource: sView }];
            const bg = rawCreateBg({ layout: pipe.getBindGroupLayout(0), entries });
            const rp = rawRP({
              colorAttachments: [{ view: dView, depthSlice: dz + k, loadOp: fullSlice ? "clear" : "load", storeOp: "store" }]
            });
            rp.setViewport(dx, dy, w, h, 0, 1);
            rp.setScissorRect(dx, dy, w, h);
            rp.setPipeline(pipe);
            rp.setBindGroup(0, bg);
            rp.draw(3);
            rp.end();
          }
          stats.blits++;
          stats.slices += d;
          logOp(`A:${fmt}:${w}x${h}x${d}@s${sx},${sy},${sz}(${sTex.width}x${sTex.height})->z${dz}/${dTex.depthOrArrayLayers}`);
          if (report) report({ ...stats });
          return;
        }

        // Path B: Fallback for non-renderable 3D textures (copyTextureToBuffer -> copyBufferToTexture per slice)
        const [bs, bpb] = bytesPerBlockFor(fmt);
        if (bs > 0 && (sTex.usage & 1) && (dTex.usage & 2)) {
          const bw = Math.ceil(w / bs), bh = Math.ceil(h / bs);
          const rowPitch = ((bw * bpb) + 255) & ~255;
          const sliceBytes = rowPitch * bh;
          const tmp = rawCreateBuf({ size: Math.max(256, sliceBytes * d), usage: 12 }); // COPY_SRC | COPY_DST
          defer(tmp);
          for (let k = 0; k < d; k++) {
            const off = k * sliceBytes;
            rawT2B(
              { texture: sTex, mipLevel: sMip, origin: [sx, sy, sz + k], aspect: src.aspect || "all" },
              { buffer: tmp, offset: off, bytesPerRow: rowPitch, rowsPerImage: bh },
              [w, h, 1]
            );
            rawB2T(
              { buffer: tmp, offset: off, bytesPerRow: rowPitch, rowsPerImage: bh },
              { texture: dTex, mipLevel: dMip, origin: [dx, dy, dz + k], aspect: dst.aspect || "all" },
              [w, h, 1]
            );
          }
          if (sTex.dimension === "3d") stats.c3d3d++;
          else stats.bufCopies++;
          stats.slices += d;
          logOp(`B:${sTex.dimension}:${fmt}:${w}x${h}x${d}@z${dz}/${dTex.depthOrArrayLayers}`);
          if (report) report({ ...stats });
          return;
        }
        stats.raw3d++;
        logOp(`R:${sTex.dimension}:${fmt}:${w}x${h}x${d}@z${dz}/u${sTex.usage},${dTex.usage}`);
        if (report) report({ ...stats });
      }
      if (sTex && dTex) {
        const [sx, sy, sz] = readOrigin(src.origin);
        const [dx, dy, dz] = readOrigin(dst.origin);
        const [w, h, d] = readSize(copySize);
        const sl = sTex.depthOrArrayLayers || 1, dl = dTex.depthOrArrayLayers || 1;
        if (d > 1 || sz > 0 || dz > 0 || sl > 1 || dl > 1) {
          stats.pass++;
          logOp(`P:${sTex.dimension}:${sTex.format}:${sTex.width}x${sTex.height}x${sl}(s${sx},${sy},${sz})->${dTex.dimension}:${dTex.format}:${dTex.width}x${dTex.height}x${dl}(d${dx},${dy},${dz}) copy:${w}x${h}x${d} id${texId(sTex)}->${texId(dTex)}`);
          if (report) report({ ...stats });
        }
      }
      return rawT2T(src, dst, copySize);
    };

    return enc;
  };

  return { stats: () => ({ ...stats }) };
}
