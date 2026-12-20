// Safely drop top mip levels of non-render-target BC1-BC7 textures to cut ~100+ MiB
// of live GPU texture memory on iOS Safari/Metal WITHOUT touching render targets,
// RGBA8 UI/fonts, or lighting/LUT formats, while preserving small BC4/BC5 eye/smoke maps.
function pcInstallMipDrop(device, report = null) {
  const makeTexture = device.createTexture.bind(device);
  const makeEncoder = device.createCommandEncoder.bind(device);
  const q = device.queue;
  const origWriteTexture = q.writeTexture.bind(q);
  const dropped = new WeakMap();
  const stats = { count: 0, liveCount: 0, skippedUploads: 0, savedBytes: 0, liveSavedBytes: 0 };

  function texBytes(w, h, z, fmt, mips) {
    let block = 1, bpp = 4;
    if (/^bc[14]/.test(fmt)) { block = 4; bpp = 8; }
    else if (/^bc/.test(fmt)) { block = 4; bpp = 16; }
    else if (/^rgba16|^rg32/.test(fmt)) { bpp = 8; }
    else if (/^rgba32/.test(fmt)) { bpp = 16; }
    else if (/^r8/.test(fmt)) { bpp = 1; }
    else if (/^rg8|^r16/.test(fmt)) { bpp = 2; }
    let tot = 0;
    for (let i = 0; i < mips; i++) {
      const mw = Math.max(1, w >> i), mh = Math.max(1, h >> i);
      tot += Math.ceil(mw / block) * Math.ceil(mh / block) * z * bpp;
    }
    return tot;
  }

  device.createTexture = d => {
    const fmt = String(d?.format || "");
    const mips = d?.mipLevelCount ?? 1;
    const usage = d?.usage ?? 0;
    const dim = d?.dimension ?? "2d";
    const samples = d?.sampleCount ?? 1;
    // Strict safety: ONLY non-render-target 2D single-sample BC1-BC7 textures (never RGBA/UI/RT/LUT).
    const isBC = /^bc[1-7]/.test(fmt);
    if (isBC && mips >= 2 && (usage & 16) === 0 && dim === "2d" && samples === 1 && d.size) {
      const sz = d.size;
      const w = sz.width ?? sz[0] ?? 0;
      const h = sz.height ?? sz[1] ?? 0;
      const z = sz.depthOrArrayLayers ?? sz[2] ?? 1;
      const align = 4;
      const maxDim = Math.max(w, h);
      const isMaskOrNormal = /^bc[45]/.test(fmt);
      let want = 0;
      if (isMaskOrNormal) {
        // Large BC4/BC5 normal/mask maps: keep >=128px crisp, protect <=128px eyes/smoke/decals!
        if (maxDim >= 512 && mips >= 3) want = 2;
        else if (maxDim >= 256 && mips >= 2) want = 1;
      } else {
        // Proven V46 BC1/BC2/BC3/BC7 curve (reaches MK8 race on iPhone): cuts 75-98.4% VRAM
        if (maxDim >= 1024 && mips >= 4) want = 3;
        else if (maxDim >= 256 && mips >= 3) want = 2;
        else if (maxDim >= 128 && mips >= 2) want = 1;
      }
      const minFloor = isMaskOrNormal ? 128 : 64;
      let drop = 0;
      for (let k = want; k >= 1; k--) {
        const div = align * (1 << k);
        const nw = w >> k, nh = h >> k;
        if (w >= div && h >= div && (w % div === 0) && (h % div === 0) && Math.max(nw, nh) >= minFloor) {
          drop = k;
          break;
        }
      }
      if (drop > 0) {
        const nw = w >> drop, nh = h >> drop, nm = mips - drop;
        const newSize = Array.isArray(sz) ? [nw, nh, z] : { ...sz, width: nw, height: nh };
        const tex = makeTexture({ ...d, size: newSize, mipLevelCount: nm });
        const saved = texBytes(w, h, z, fmt, mips) - texBytes(nw, nh, z, fmt, nm);
        const info = { drop, origMips: mips, newMips: nm, saved, destroyed: false };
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
        const origDestroy = tex.destroy.bind(tex);
        tex.destroy = () => {
          if (!info.destroyed) {
            info.destroyed = true;
            stats.liveCount = Math.max(0, stats.liveCount - 1);
            stats.liveSavedBytes = Math.max(0, stats.liveSavedBytes - saved);
          }
          return origDestroy();
        };
        stats.count++;
        stats.liveCount++;
        stats.savedBytes += saved;
        stats.liveSavedBytes += saved;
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
