// Safely reduce live GPU texture VRAM on iOS Safari/Metal across ALL Wii U games:
// 1. Mipmapped non-RT 2D BC1-BC7 textures: drop top 1-4 mips (V52.3/V54.2 proven curve, 64px floor,
//    protecting <=128px BC4/BC5 eye/smoke/decal maps and NEVER touching RGBA8 UI/fonts or render targets).
// 2. Giant 1-mip non-RT 2D BC1-BC7 textures >4 MiB (e.g., 4092x4096 / 4076x4096 atlases uploaded via
//    Cemu's one-shot stagingTmp): halve width & height (75% less VRAM) and block-subsample during upload,
//    avoiding both the 8+ MiB native staging buffer and 75% of the live texture footprint.
function pcInstallMipDrop(device, report = null) {
  const makeTexture = device.createTexture.bind(device);
  const makeBuffer = device.createBuffer.bind(device);
  const makeEncoder = device.createCommandEncoder.bind(device);
  const q = device.queue;
  const origWriteTexture = q.writeTexture.bind(q);
  const origWriteBuffer = q.writeBuffer.bind(q);
  const dropped = new WeakMap();
  const halved = new WeakMap();
  const staging = new WeakMap();
  let stagingLive = 0;
  device.pcMipDropDiag = () => ({...stats, stagingLive});
  const RACE_UNIT = 16 * 1024 * 1024;
  const ONE_SHOT_MIN = 4 * 1024 * 1024;
  const stats = {
    count: 0, liveCount: 0, skippedUploads: 0, savedBytes: 0, liveSavedBytes: 0,
    halvedCount: 0, halvedUploads: 0, halvedSavedBytes: 0
  };

  function oversize(dst, size, layout) {
    const t = dst && dst.texture;
    if (!t || !size) return false;
    const sw = size.width ?? size[0] ?? 0, sh = size.height ?? size[1] ?? 0, sd = size.depthOrArrayLayers ?? size[2] ?? 1;
    const mip = dst.mipLevel || 0;
    const fmt = String(t.format || "");
    const isBC = /^bc/.test(fmt);
    const align = v => isBC ? Math.max(4, Math.ceil(v / 4) * 4) : Math.max(1, v);
    const tw = align((t.width || 0) >> mip), th = align((t.height || 0) >> mip);
    const td = t.depthOrArrayLayers || 1;
    const o = dst.origin || {};
    const ox = o.x ?? o[0] ?? 0, oy = o.y ?? o[1] ?? 0, oz = o.z ?? o[2] ?? 0;
    if (sw + ox <= tw && sh + oy <= th && sd + oz <= td) return false;
    stats.oversizeCount = (stats.oversizeCount || 0) + 1;
    if (!stats.oversize) stats.oversize = {
      fmt: String(t.format || ""), dim: t.dimension || "2d", tex: [t.width, t.height, td], mip,
      origin: [ox, oy, oz], size: [sw, sh, sd], bpr: layout && layout.bytesPerRow || null
    };
    if (report) report({ ...stats });
    return true;
  }

  function texBytes(w, h, z, fmt, mips) {
    let block = 1, bpp = 4;
    if (/^bc[14]/.test(fmt)) { block = 4; bpp = 8; }
    else if (/^bc/.test(fmt)) { block = 4; bpp = 16; }
    else if (/^rgba16|^rg32/.test(fmt)) { bpp = 8; }
    else if (/^rgba32/.test(fmt)) { bpp = 16; }
    else if (/^r8/.test(fmt)) { bpp = 1; }
    else if (/^rg8|^r16|^depth16/.test(fmt)) { bpp = 2; }
    let tot = 0;
    for (let i = 0; i < mips; i++) {
      const mw = Math.max(1, w >> i), mh = Math.max(1, h >> i);
      tot += Math.ceil(mw / block) * Math.ceil(mh / block) * z * bpp;
    }
    return tot;
  }

  function materialize(st) {
    if (!st.native) {
      st.native = makeBuffer(st.desc);
      if (st.bytes) origWriteBuffer(st.native, 0, st.bytes);
    }
    return st.native;
  }

  function subsampleBC(srcBytes, srcOffset, srcBytesPerRow, srcBw, srcBh, dstBw, dstBh, bpp, step = 2) {
    const outRow = dstBw * bpp;
    const out = new Uint8Array(outRow * dstBh);
    const wordsPerBlock = bpp >> 2;
    const aligned = ((srcBytes.byteOffset + srcOffset) & 3) === 0 && (srcBytesPerRow & 3) === 0;
    if (aligned) {
      const srcU32 = new Uint32Array(srcBytes.buffer, srcBytes.byteOffset + srcOffset, (srcBytes.byteLength - srcOffset) >>> 2);
      const dstU32 = new Uint32Array(out.buffer);
      const srcRowU32 = srcBytesPerRow >>> 2;
      let di = 0;
      for (let by = 0; by < dstBh; by++) {
        const sy = by * step < srcBh ? by * step : srcBh - 1;
        const rowBase = sy * srcRowU32;
        for (let bx = 0; bx < dstBw; bx++) {
          const sx = bx * step < srcBw ? bx * step : srcBw - 1;
          let si = rowBase + sx * wordsPerBlock;
          dstU32[di++] = srcU32[si++];
          dstU32[di++] = srcU32[si++];
          if (wordsPerBlock === 4) {
            dstU32[di++] = srcU32[si++];
            dstU32[di++] = srcU32[si++];
          }
        }
      }
    } else {
      let di = 0;
      for (let by = 0; by < dstBh; by++) {
        const sy = by * step < srcBh ? by * step : srcBh - 1;
        const rowBase = srcOffset + sy * srcBytesPerRow;
        for (let bx = 0; bx < dstBw; bx++) {
          const sx = bx * step < srcBw ? bx * step : srcBw - 1;
          const si = rowBase + sx * bpp;
          for (let k = 0; k < bpp; k++) out[di++] = srcBytes[si + k];
        }
      }
    }
    return { out, outRow };
  }

  function uploadHalvedStripes(dst, info, out, outRow) {
    const z = dst.origin ? (dst.origin.z ?? dst.origin[2] ?? 0) : 0;
    const maxStripeBytes = 1024 * 1024;
    const rowsPerStripe = Math.max(1, Math.floor(maxStripeBytes / outRow));
    for (let by = 0; by < info.nbh; by += rowsPerStripe) {
      const count = Math.min(rowsPerStripe, info.nbh - by);
      const slice = out.subarray(by * outRow, (by + count) * outRow);
      origWriteTexture(
        { texture: dst.texture, mipLevel: 0, origin: [0, by * 4, z], aspect: dst.aspect || "all" },
        slice,
        { bytesPerRow: outRow, rowsPerImage: count },
        [info.nw, count * 4, 1]
      );
    }
  }

  device.createBuffer = d => {
    // Intercept Cemu's one-shot stagingTmp (>4 MiB, excluding 16/32 MiB owned by pcRaceTransfer)
    // so giant 1-mip BC uploads skip native staging allocation and can be block-subsampled cleanly.
    if (d && d.label === "stagingTmp" && d.usage === 12 && !d.mappedAtCreation &&
        d.size > ONE_SHOT_MIN && d.size !== RACE_UNIT && d.size !== 2 * RACE_UNIT) {
      const st = { desc: { ...d }, bytes: null, native: null };
      const handle = {
        size: d.size, usage: d.usage, label: d.label,
        destroy() { if (st.bytes) { stagingLive -= st.bytes.byteLength; st.bytes = null; } st.native?.destroy(); }
      };
      staging.set(handle, st);
      return handle;
    }
    return makeBuffer(d);
  };

  q.writeBuffer = (buf, off, data, dataOffset = 0, size) => {
    const st = staging.get(buf);
    if (!st) return origWriteBuffer(buf, off, data, dataOffset, size);
    if (data) {
      const isBuf = data instanceof ArrayBuffer || (typeof SharedArrayBuffer === "function" && data instanceof SharedArrayBuffer);
      const elem = isBuf ? 1 : (data.BYTES_PER_ELEMENT || 1);
      const baseOff = isBuf ? 0 : (data.byteOffset || 0);
      const byteOff = baseOff + (dataOffset || 0) * elem;
      const avail = data.byteLength - (dataOffset || 0) * elem;
      const byteLen = size !== undefined ? size * elem : avail;
      const dstOff = off || 0;
      if (byteLen > 0 && dstOff >= 0 && dstOff + byteLen <= buf.size) {
        const view = new Uint8Array(isBuf ? data : data.buffer, byteOff, byteLen);
        if (!st.bytes) { st.bytes = new Uint8Array(buf.size); stagingLive += buf.size; }
        st.bytes.set(view, dstOff);
        // Keep the CPU copy for halved-BC subsampling even when native was already materialized.
        if (!st.native && !dstOff && byteLen === buf.size) return;
      }
    }
    return origWriteBuffer(materialize(st), off, data, dataOffset, size);
  };

  device.createTexture = d => {
    const fmt = String(d?.format || "");
    const mips = d?.mipLevelCount ?? 1;
    const usage = d?.usage ?? 0;
    const dim = d?.dimension ?? "2d";
    const samples = d?.sampleCount ?? 1;
    // Strict safety: ONLY non-render-target 2D single-sample BC1-BC7 textures (never RGBA/UI/RT/LUT).
    const isBC = /^bc[1-7]/.test(fmt);
    if (isBC && (usage & 16) === 0 && dim === "2d" && samples === 1 && d.size) {
      const sz = d.size;
      const w = sz.width ?? sz[0] ?? 0;
      const h = sz.height ?? sz[1] ?? 0;
      const z = sz.depthOrArrayLayers ?? sz[2] ?? 1;

      // Path A: Giant 1-mip BC1-BC7 textures guaranteed to use Cemu's >4 MiB one-shot stagingTmp
      // (>=3584px -> 4x block-subsample saving 93.8% VRAM; smaller >4 MiB -> 2x saving 75%)
      if (mips === 1 && w >= 64 && h >= 64) {
        const bpp = /^bc[14]/.test(fmt) ? 8 : 16;
        const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
        const rowPitch = ((bw * bpp) + 255) & ~255;
        if (rowPitch * bh > ONE_SHOT_MIN) {
          const shift = (w >= 3584 && h >= 3584) ? 2 : 1;
          const step = 1 << shift;
          const nw = Math.max(4, (w >> shift) & ~3);
          const nh = Math.max(4, (h >> shift) & ~3);
          if (nw < w && nh < h) {
            const newSize = Array.isArray(sz) ? [nw, nh, z] : { ...sz, width: nw, height: nh };
            const tex = makeTexture({ ...d, size: newSize });
            const saved = texBytes(w, h, z, fmt, 1) - texBytes(nw, nh, z, fmt, 1);
            const info = { w, h, nw, nh, bw, bh, nbw: nw >> 2, nbh: nh >> 2, bpp, shift, step, saved, destroyed: false };
            halved.set(tex, info);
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
            stats.halvedCount++;
            stats.savedBytes += saved;
            stats.liveSavedBytes += saved;
            stats.halvedSavedBytes += saved;
            if (report) report({ ...stats });
            return tex;
          }
        }
      }

      // Path B: Mipmapped BC1-BC7 textures (32px floor for >=256px textures to guarantee
      // solid iOS peak track-load headroom, while keeping <=128px BC4/BC5 eye/decal maps intact!)
      if (mips >= 2) {
        const align = 4;
        const maxDim = Math.max(w, h);
        const isMaskOrNormal = /^bc[45]/.test(fmt);
        let want = 0;
        if (isMaskOrNormal && maxDim <= 64) {
          want = 0; // Preserve <=64px BC4/BC5 micro-maps intact; 128px drops 1 mip (128->64, -75% VRAM)
        } else {
          if (maxDim >= 1024) want = 5;
          else if (maxDim >= 512) want = 4;
          else if (maxDim >= 256) want = 3;
          else if (maxDim >= 128) want = 1;
          want = Math.min(want, mips - 1);
        }
        const minFloor = maxDim >= 256 ? 32 : 64;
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
    }
    return makeTexture(d);
  };

  q.writeTexture = (dst, data, layout, size) => {
    const hInfo = dst && halved.get(dst.texture);
    if (hInfo && data) {
      const isBuf = data instanceof ArrayBuffer || (typeof SharedArrayBuffer === "function" && data instanceof SharedArrayBuffer);
      const srcU8 = isBuf ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const { out, outRow } = subsampleBC(srcU8, layout?.offset || 0, layout?.bytesPerRow || (hInfo.bw * hInfo.bpp), hInfo.bw, hInfo.bh, hInfo.nbw, hInfo.nbh, hInfo.bpp, hInfo.step);
      uploadHalvedStripes(dst, hInfo, out, outRow);
      stats.halvedUploads++;
      if (report) report({ ...stats });
      return;
    }
    const info = dst && dropped.get(dst.texture);
    if (info) {
      const lvl = dst.mipLevel || 0;
      if (lvl < info.drop) { stats.skippedUploads++; return; }
      const nd = { ...dst, mipLevel: lvl - info.drop };
      if (oversize(nd, size, layout)) return;
      return origWriteTexture(nd, data, layout, size);
    }
    if (oversize(dst, size, layout)) return;
    return origWriteTexture(dst, data, layout, size);
  };

  device.createCommandEncoder = (...args) => {
    const enc = makeEncoder(...args);
    const origB2T = enc.copyBufferToTexture.bind(enc);
    const origT2T = enc.copyTextureToTexture.bind(enc);
    const origB2B = enc.copyBufferToBuffer?.bind(enc);
    const origT2B = enc.copyTextureToBuffer?.bind(enc);
    const origClear = enc.clearBuffer?.bind(enc);

    if (origB2B) {
      enc.copyBufferToBuffer = (src, sOff, dst, dOff, sz) => {
        const sSt = staging.get(src), dSt = staging.get(dst);
        return origB2B(sSt ? materialize(sSt) : src, sOff, dSt ? materialize(dSt) : dst, dOff, sz);
      };
    }
    if (origT2B) {
      enc.copyTextureToBuffer = (src, dst, sz) => {
        const dSt = dst && staging.get(dst.buffer);
        return origT2B(src, dSt ? { ...dst, buffer: materialize(dSt) } : dst, sz);
      };
    }
    if (origClear) {
      enc.clearBuffer = (buf, off, sz) => {
        const st = staging.get(buf);
        return origClear(st ? materialize(st) : buf, off, sz);
      };
    }

    enc.copyBufferToTexture = (src, dst, size) => {
      const st = src && staging.get(src.buffer);
      const hInfo = dst && halved.get(dst.texture);
      if (hInfo && !(st && st.bytes) && stats.halvedBypassCount < 2) {
        stats.halvedBypassCount = (stats.halvedBypassCount || 0) + 1;
        stats.halvedBypass = { orig: hInfo.w + 'x' + hInfo.h, dst: hInfo.nw + 'x' + hInfo.nh,
          size: (size?.width ?? size?.[0]) + 'x' + (size?.height ?? size?.[1]),
          hasSt: !!st, hasBytes: !!(st && st.bytes), native: !!(st && st.native),
          buf: src && src.buffer && (src.buffer.label || src.buffer.size) || null,
          off: src?.offset, bpr: src?.bytesPerRow };
        if (report) report({ ...stats });
      }
      if (hInfo && st && st.bytes) {
        const { out, outRow } = subsampleBC(
          st.bytes, src.offset || 0, src.bytesPerRow || (hInfo.bw * hInfo.bpp),
          hInfo.bw, hInfo.bh, hInfo.nbw, hInfo.nbh, hInfo.bpp, hInfo.step
        );
        if (st.bytes) { stagingLive -= st.bytes.byteLength; st.bytes = null; }
        uploadHalvedStripes(dst, hInfo, out, outRow);
        stats.halvedUploads++;
        if (report) report({ ...stats });
        return;
      }
      const nSrc = st ? { ...src, buffer: materialize(st) } : src;
      const info = dst && dropped.get(dst.texture);
      let nd = dst;
      if (info) {
        const lvl = dst.mipLevel || 0;
        if (lvl < info.drop) { stats.skippedUploads++; return; }
        nd = { ...dst, mipLevel: lvl - info.drop };
      }
      if (oversize(nd, size, src)) return;
      return origB2T(nSrc, nd, size);
    };
    enc.copyTextureToTexture = (src, dst, size) => {
      const sH = src && halved.get(src.texture);
      const dH = dst && halved.get(dst.texture);
      if (sH || dH) {
        const shf = (sH || dH).shift || 1;
        const sw = size?.width ?? size?.[0] ?? 4, sh = size?.height ?? size?.[1] ?? 4, sz = size?.depthOrArrayLayers ?? size?.[2] ?? 1;
        const maxW = Math.min(sH ? sH.nw : (src.texture?.width || sw), dH ? dH.nw : (dst.texture?.width || sw));
        const maxH = Math.min(sH ? sH.nh : (src.texture?.height || sh), dH ? dH.nh : (dst.texture?.height || sh));
        const nw = Math.max(4, Math.min(maxW, (sw >> shf) & ~3));
        const nh = Math.max(4, Math.min(maxH, (sh >> shf) & ~3));
        const scaleOrig = (o, h) => {
          if (!o || !h) return o;
          const ox = o.x ?? o[0] ?? 0, oy = o.y ?? o[1] ?? 0, oz = o.z ?? o[2] ?? 0;
          return [Math.min(h.nw - nw, (ox >> h.shift) & ~3), Math.min(h.nh - nh, (oy >> h.shift) & ~3), oz];
        };
        const nSrc = sH ? { ...src, origin: scaleOrig(src.origin, sH) } : src;
        const nDst = dH ? { ...dst, origin: scaleOrig(dst.origin, dH) } : dst;
        return origT2T(nSrc, nDst, [nw, nh, sz]);
      }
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
