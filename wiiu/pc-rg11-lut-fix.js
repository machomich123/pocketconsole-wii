// Work around Apple Metal 3D rg11b10ufloat blue-channel drop (yellow-green tint) across all Wii U games.
// Upgrades ONLY 3D rg11b10ufloat textures (tiny color-grading LUTs, ~16-128 KB) to rgba16float
// while leaving 2D rg11b10ufloat HDR render targets untouched (zero extra framebuffer RAM).
function pcInstallRg11LutFix(device, report = null) {
  const upgradedTex = new WeakSet();
  const upgradedViews = new WeakSet();
  const pipeMeta = new WeakMap();
  const stats = { upgraded3D: 0, cpuUploadsConverted: 0, pipelinesAdapted: 0 };

  const origCreateTexture = device.createTexture.bind(device);
  const origCreateRP = device.createRenderPipeline.bind(device);
  const origCreateRPA = device.createRenderPipelineAsync.bind(device);
  const origCreateEncoder = device.createCommandEncoder.bind(device);
  const q = device.queue;
  const origWriteTexture = q.writeTexture.bind(q);

  function rg11b10ToF16(bits, mantBits) {
    const exp = bits >> mantBits;
    const mant = bits & ((1 << mantBits) - 1);
    return (exp << 10) | (mant << (10 - mantBits));
  }

  function convertRg11ToRgba16f(data, layout, size) {
    const w = Number(size.width ?? size[0] ?? 1);
    const h = Number(size.height ?? size[1] ?? 1);
    const d = Number(size.depthOrArrayLayers ?? size[2] ?? 1);
    const srcBytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    const baseOff = layout?.offset || 0;
    const srcRowBytes = layout?.bytesPerRow || (w * 4);
    const srcRowsPerImg = layout?.rowsPerImage || h;
    const dstRowBytes = w * 8;
    const out = new Uint16Array(w * h * d * 4);
    const dv = new DataView(srcBytes.buffer, srcBytes.byteOffset, srcBytes.byteLength);
    let oi = 0;
    for (let z = 0; z < d; z++) {
      const zOff = baseOff + z * srcRowsPerImg * srcRowBytes;
      for (let y = 0; y < h; y++) {
        const rowOff = zOff + y * srcRowBytes;
        for (let x = 0; x < w; x++) {
          const off = rowOff + x * 4;
          const packed = off + 4 <= srcBytes.byteLength ? dv.getUint32(off, true) : 0;
          out[oi++] = rg11b10ToF16(packed & 0x7FF, 6);
          out[oi++] = rg11b10ToF16((packed >>> 11) & 0x7FF, 6);
          out[oi++] = rg11b10ToF16((packed >>> 22) & 0x3FF, 5);
          out[oi++] = 0x3C00; // 1.0 in IEEE-754 binary16
        }
      }
    }
    return {
      bytes: new Uint8Array(out.buffer),
      layout: { offset: 0, bytesPerRow: dstRowBytes, rowsPerImage: h }
    };
  }

  device.createTexture = function(d) {
    if (d && d.dimension === "3d" && d.format === "rg11b10ufloat") {
      const next = { ...d, format: "rgba16float" };
      if (Array.isArray(d.viewFormats)) {
        next.viewFormats = d.viewFormats.map(f => f === "rg11b10ufloat" ? "rgba16float" : f);
      }
      const tex = origCreateTexture(next);
      upgradedTex.add(tex);
      stats.upgraded3D++;
      const origView = tex.createView.bind(tex);
      tex.createView = function(vd) {
        const clean = vd && vd.format === "rg11b10ufloat" ? { ...vd, format: "rgba16float" } : vd;
        const v = origView(clean);
        upgradedViews.add(v);
        return v;
      };
      if (report) report({ ...stats });
      return tex;
    }
    return origCreateTexture(d);
  };

  q.writeTexture = function(dst, data, layout, size) {
    if (dst && upgradedTex.has(dst.texture)) {
      const conv = convertRg11ToRgba16f(data, layout, size);
      stats.cpuUploadsConverted++;
      return origWriteTexture(dst, conv.bytes, conv.layout, size);
    }
    return origWriteTexture(dst, data, layout, size);
  };

  function hasRg11Target(desc) {
    return !!desc?.fragment?.targets?.some(t => t && t.format === "rg11b10ufloat");
  }

  function rememberPipe(pipe, desc) {
    if (pipe && hasRg11Target(desc)) {
      pipeMeta.set(pipe, { desc, variants: new Map() });
    }
    return pipe;
  }

  device.createRenderPipeline = function(d) {
    return rememberPipe(origCreateRP(d), d);
  };

  device.createRenderPipelineAsync = function(d) {
    return origCreateRPA(d).then(p => rememberPipe(p, d));
  };

  function adaptPipeline(pipe, mask) {
    const meta = pipeMeta.get(pipe);
    if (!meta) return pipe;
    if (meta.variants.has(mask)) return meta.variants.get(mask);
    let changed = false;
    const targets = meta.desc.fragment.targets.map((t, i) => {
      if (t && t.format === "rg11b10ufloat" && (mask & (1 << i))) {
        changed = true;
        return { ...t, format: "rgba16float" };
      }
      return t;
    });
    if (!changed) return pipe;
    const adapted = origCreateRP({
      ...meta.desc,
      fragment: { ...meta.desc.fragment, targets }
    });
    meta.variants.set(mask, adapted);
    stats.pipelinesAdapted++;
    return adapted;
  }

  device.createCommandEncoder = function(...args) {
    const enc = origCreateEncoder(...args);
    const origBeginRP = enc.beginRenderPass.bind(enc);
    enc.beginRenderPass = function(rpDesc) {
      let mask = 0;
      const cas = rpDesc?.colorAttachments || [];
      for (let i = 0; i < cas.length; i++) {
        const v = cas[i]?.view;
        if (v && (upgradedViews.has(v) || upgradedTex.has(v))) mask |= (1 << i);
      }
      const pass = origBeginRP(rpDesc);
      if (mask) {
        const origSetPipe = pass.setPipeline.bind(pass);
        pass.setPipeline = function(p) {
          return origSetPipe(adaptPipeline(p, mask));
        };
      }
      return pass;
    };
    return enc;
  };

  return { stats: () => ({ ...stats }) };
}
