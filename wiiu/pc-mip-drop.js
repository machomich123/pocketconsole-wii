// Drop top 1-2 mip levels of large non-render-target BC textures (mips>=2, >=256px)
// to cut ~100+ MiB of live GPU texture memory on iOS Safari/Metal.
function pcInstallMipDrop(device, report = null) {
  const makeTexture = device.createTexture.bind(device);
  const makeEncoder = device.createCommandEncoder.bind(device);
  const q = device.queue;
  const origWriteTexture = q.writeTexture.bind(q);
  const dropped = new WeakMap();
  const stats = { count: 0, skippedUploads: 0, savedBytes: 0 };

  function bcBytes(w, h, z, fmt, mips) {
    const bpp = /^bc[14]/.test(fmt) ? 8 : 16;
    let tot = 0;
    for (let i = 0; i < mips; i++) {
      const mw = Math.max(1, w >> i), mh = Math.max(1, h >> i);
      tot += Math.ceil(mw / 4) * Math.ceil(mh / 4) * z * bpp;
    }
    return tot;
  }

  device.createTexture = d => {
    const fmt = String(d?.format || "");
    const mips = d?.mipLevelCount ?? 1;
    const usage = d?.usage ?? 0;
    const dim = d?.dimension ?? "2d";
    const samples = d?.sampleCount ?? 1;
    if (/^bc[1-7]/.test(fmt) && mips >= 2 && (usage & 16) === 0 && dim === "2d" && samples === 1 && d.size) {
      const sz = d.size;
      const w = sz.width ?? sz[0] ?? 0;
      const h = sz.height ?? sz[1] ?? 0;
      const z = sz.depthOrArrayLayers ?? sz[2] ?? 1;
      let drop = 0;
      if ((w >= 512 || h >= 512) && mips >= 3 && w >= 16 && h >= 16 && (w % 16 === 0) && (h % 16 === 0)) {
        drop = 2;
      } else if ((w >= 256 || h >= 256) && w >= 8 && h >= 8 && (w % 8 === 0) && (h % 8 === 0)) {
        drop = 1;
      }
      if (drop > 0) {
        const nw = w >> drop, nh = h >> drop, nm = mips - drop;
        const newSize = Array.isArray(sz) ? [nw, nh, z] : { ...sz, width: nw, height: nh };
        const tex = makeTexture({ ...d, size: newSize, mipLevelCount: nm });
        const info = { drop, origMips: mips, newMips: nm };
        dropped.set(tex, info);
        const origCreateView = tex.createView.bind(tex);
        tex.createView = vd => {
          if (!vd || (vd.baseMipLevel === undefined && vd.mipLevelCount === undefined)) {
            return origCreateView(vd);
          }
          const base = vd.baseMipLevel ?? 0;
          const newBase = Math.max(0, Math.min(nm - 1, base - drop));
          let next = { ...vd, baseMipLevel: newBase };
          if (vd.mipLevelCount !== undefined) {
            const end = base + vd.mipLevelCount;
            const newEnd = Math.max(newBase + 1, Math.min(nm, end - drop));
            next.mipLevelCount = newEnd - newBase;
          }
          return origCreateView(next);
        };
        stats.count++;
        stats.savedBytes += bcBytes(w, h, z, fmt, mips) - bcBytes(nw, nh, z, fmt, nm);
        if (report && (stats.count <= 5 || stats.count % 32 === 0)) report({ ...stats });
        return tex;
      }
    }
    return makeTexture(d);
  };

  q.writeTexture = (dst, data, layout, size) => {
    const info = dst && dropped.get(dst.texture);
    if (info) {
      const lvl = dst.mipLevel || 0;
      if (lvl < info.drop) { stats.skippedUploads++; return; }
      return origWriteTexture({ ...dst, mipLevel: lvl - info.drop }, data, layout, size);
    }
    return origWriteTexture(dst, data, layout, size);
  };

  device.createCommandEncoder = (...args) => {
    const enc = makeEncoder(...args);
    const origB2T = enc.copyBufferToTexture.bind(enc);
    const origT2T = enc.copyTextureToTexture.bind(enc);
    enc.copyBufferToTexture = (src, dst, size) => {
      const info = dst && dropped.get(dst.texture);
      if (info) {
        const lvl = dst.mipLevel || 0;
        if (lvl < info.drop) { stats.skippedUploads++; return; }
        return origB2T(src, { ...dst, mipLevel: lvl - info.drop }, size);
      }
      return origB2T(src, dst, size);
    };
    enc.copyTextureToTexture = (src, dst, size) => {
      const sInfo = src && dropped.get(src.texture);
      const dInfo = dst && dropped.get(dst.texture);
      if (sInfo || dInfo) {
        const sLvl = (src.mipLevel || 0) - (sInfo ? sInfo.drop : 0);
        const dLvl = (dst.mipLevel || 0) - (dInfo ? dInfo.drop : 0);
        if (sLvl < 0 || dLvl < 0) { stats.skippedUploads++; return; }
        const nSrc = sInfo ? { ...src, mipLevel: sLvl } : src;
        const nDst = dInfo ? { ...dst, mipLevel: dLvl } : dst;
        return origT2T(nSrc, nDst, size);
      }
      return origT2T(src, dst, size);
    };
    return enc;
  };

  return { stats: () => ({ ...stats }) };
}
