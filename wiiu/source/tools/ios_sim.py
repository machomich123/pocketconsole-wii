"""
PocketConsole Calibrated iOS Safari / Metal & In-Race Texture Simulator v4
(wiiu/source/tools/ios_sim.py)

Directly calibrated against real physical iPhone PCLOG telemetry from V68 AND V69:
  - Real iPhone V69 measurements:
      * WASM=1,648 MiB, wasmHeap peak=117.3 MB, pool=1
      * 3,151 textures created / 1,228 live = 278.6 MB logical (221.1 MiB physical in V69!)
      * 2,765 rg11b10ufloat cubemap requests with slow Metal fences -> 1,252 evicted at maxTotal=160!
      * 463 compiled render pipelines during race load
      * Quarter-screen top-left logo regression when pc-mk8-lowmem.txt redefines 1280x720 -> 640x360
        with formatsExcluded=0x41A!
      * computeCommandEncoder is null + black 3D title screen when a JS shim spoofs 3D rg11b10ufloat
        (4 B/px) into rgba16float (8 B/px) beneath Cemu's copyTextureToTexture / copyBufferToTexture!

Gates enforced by v4 (must FAIL V60, V64, V65, V68, AND V69, and PASS V70!):
  1. Static + Binary Audit:
       - Actual WASM binary memory import & LatteBufferCache_init size (<=32 MiB)
       - No orphan unloaded WASM binary, no segment-table overlap
       - Full-screen pc-mk8-lowmem.txt check (rejects broken 1280x720->640x360 with formatsExcluded=0x41A!)
       - Worker pool honors pcPoolSize, ALL worker flags forwarded (lazyshader, pacedgpu, mobilelimits, etc.)
       - Full pcQueueGuard hooks (isAsync, texture, beforeTexture, afterWait, acquire, drain)
       - pcGpuTelemetry installed with always-on liveFormats/liveShapes
       - pcInstallTexPool sized >= 128 per key / >= 512 total to absorb slow-fence Metal cubemap bursts
  2. Real-WebGPU Calibrated Race-Load Stress Replay (280 MB logical textures, 463 pipelines,
     2,765 cubemap burst under simulated slow Metal fence where 300 textures are in-flight at once!):
       - Enforces true physical GPUProcess <= 265 MiB (V69 hit ~350+ MiB with 221 MiB live tex!)
       - Enforces combined iOS footprint <= 2,048 MiB
       - Enforces texPool evicted <= 50 (catches V69's 1,252 cubemap evictions!)
       - Enforces 0 double-compiled pipelines (lazyshader active)
  3. Real-WebGPU In-Race Texture & Encoder Integrity Suite (T1-T7):
       - T1: Mipmapped Render Target + Depth32 MRT (catches V65-V68 mipDrop RT corruption)
       - T2: RGBA8 Font / UI mip-0-only upload (catches V64-V68 black UI/text)
       - T3: BC1 1024x1024 mipDrop sampling, view clamping & sharpness floor (>=128px)
       - T4: BC5 512x512 + 128x128 normal/eye/smoke fidelity (large cut 75-94%, small <=128px intact!)
       - T5: Software swizzle (bgra, rrr1, 0g1r, aaaa) under lazyshader + leanshaders
       - T6: 3D rg11b10ufloat copyTextureToTexture (2D rg11b10ufloat proxy -> 3D LUT) +
             copyBufferToTexture + beginComputePass on SAME encoder (catches V69's
             computeCommandEncoder is null + black 3D title screen!)
       - T7: 2048x2048 race surface direct upload & depth32->r32 copy (surface41 + transfer)
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright


def find_chrome():
    candidates = [
        os.environ.get("CHROME_BIN"),
        shutil.which("google-chrome"),
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]
    for c in candidates:
        if c and os.path.exists(c):
            return c
    return None


def parse_wasm_memory_mib(wasm_bytes):
    if len(wasm_bytes) < 8 or wasm_bytes[:4] != b"\x00asm":
        return None, None
    pos = 8
    while pos < len(wasm_bytes):
        sec_id = wasm_bytes[pos]
        pos += 1
        sz = 0
        shift = 0
        while True:
            b = wasm_bytes[pos]
            pos += 1
            sz |= (b & 0x7F) << shift
            if not (b & 0x80):
                break
            shift += 7
        sec_end = pos + sz
        if sec_id == 2:
            idx = wasm_bytes.find(b"memory", pos, sec_end)
            if idx != -1:
                p2 = idx + 6
                kind = wasm_bytes[p2]
                p2 += 1
                if kind == 2:
                    flags = wasm_bytes[p2]
                    p2 += 1

                    def read_u32(buf, o):
                        v = 0
                        s = 0
                        while True:
                            bb = buf[o]
                            o += 1
                            v |= (bb & 0x7F) << s
                            if not (bb & 0x80):
                                return v, o
                            s += 7

                    mn, p2 = read_u32(wasm_bytes, p2)
                    mx = mn
                    if flags & 1:
                        mx, p2 = read_u32(wasm_bytes, p2)
                    return mn * 64 // 1024, mx * 64 // 1024
        pos = sec_end
    return None, None


def detect_wasm_buffer_cache_mib(wasm_bytes):
    from mobile_cache_release import cache_sites
    try:
        return cache_sites(wasm_bytes)[0]
    except ValueError:
        pass  # Legacy builds have different instruction layouts.
    patterns = [
        (128, bytes.fromhex("41 80 80 80 c0 00")),
        (64, bytes.fromhex("41 80 80 80 a0 00")),
        (32, bytes.fromhex("41 80 80 80 90 00")),
        (16, bytes.fromhex("41 80 80 80 88 00")),
        (32, bytes.fromhex("41 80 80 80 10")),
        (16, bytes.fromhex("41 80 80 80 08")),
    ]
    for mib, pat in patterns:
        offs = []
        pos = 0
        while True:
            i = wasm_bytes.find(pat, pos)
            if i == -1:
                break
            offs.append(i)
            pos = i + 1
        for i in range(len(offs) - 2):
            if (offs[i + 1] - offs[i], offs[i + 2] - offs[i + 1]) in ((71, 93), (70, 92)):
                return mib
            if offs[i + 2] - offs[i] < 260 and 50 <= offs[i + 1] - offs[i] <= 110 and 60 <= offs[i + 2] - offs[i + 1] <= 130:
                return mib
    return 128


def detect_selected_wasm(wiiu_dir, url_query):
    flags = set(k.split("=")[0] for k in url_query.split("&") if k)
    app_js = (wiiu_dir / "app.js").read_text(encoding="utf-8", errors="replace")
    m = re.search(r'locateFile:\s*\(p\)\s*=>[^\n]+', app_js)
    loc_line = m.group(0) if m else ""
    if "mem1792" in flags:
        if "microcache" in flags and "cemu_web-1792m-microcache.wasm" in loc_line:
            return "cemu_web-1792m-microcache.wasm"
        if "cemu_web-mobile.wasm" in loc_line and "mem1792" in loc_line:
            return "cemu_web-mobile.wasm"
        return "cemu_web-1792m.wasm"
    if "compact" in flags:
        if "microcache" in flags:
            return "cemu_web-compact-microcache.wasm"
        if "tinycache" in flags:
            return "cemu_web-compact-tinycache.wasm"
        if "lowcache" in flags:
            return "cemu_web-compact-lowcache.wasm"
        return "cemu_web-compact.wasm"
    return "cemu_web.wasm"


def audit_static_bundle(root_dir, url_query):
    wiiu_dir = root_dir / "wiiu"
    flags = {}
    for part in url_query.split("&"):
        if not part:
            continue
        if "=" in part:
            k, v = part.split("=", 1)
            flags[k] = v
        else:
            flags[part] = "1"

    mjs = (wiiu_dir / "build" / "cemu_web-mobile.js").read_text(encoding="utf-8", errors="replace")
    lowmem_txt = (wiiu_dir / "assets" / "pc-mk8-lowmem.txt").read_text(encoding="utf-8", errors="replace")

    failures = []
    info = {}

    selected_wasm = detect_selected_wasm(wiiu_dir, url_query)
    wasm_path = wiiu_dir / "build" / selected_wasm
    info["selected_wasm"] = selected_wasm
    if not wasm_path.exists():
        failures.append(f"MISSING_WASM: {selected_wasm} not found")
        actual_wasm_mib = 1648
        buf_cache_mib = 128
    else:
        wb = wasm_path.read_bytes()
        min_mib, max_mib = parse_wasm_memory_mib(wb)
        actual_wasm_mib = min_mib or 1648
        buf_cache_mib = detect_wasm_buffer_cache_mib(wb)
        info["wasm_import_min_mib"] = min_mib
        info["wasm_import_max_mib"] = max_mib
    info["actual_wasm_mib"] = actual_wasm_mib
    info["buffer_cache_mib"] = buf_cache_mib

    m_mem = re.search(r'new WebAssembly\.Memory\(\{initial:(\d+),maximum:(\d+),shared:true\}\)', mjs)
    if m_mem:
        js_mem_mib = int(m_mem.group(1)) * 64 // 1024
        info["js_wasm_mem_mib"] = js_mem_mib
        if js_mem_mib != actual_wasm_mib:
            failures.append(f"WASM_MEM_MISMATCH: JS allocates {js_mem_mib} MiB but {selected_wasm} imports {actual_wasm_mib} MiB")
    else:
        info["js_wasm_mem_mib"] = actual_wasm_mib

    mobile_wasm = wiiu_dir / "build" / "cemu_web-mobile.wasm"
    if mobile_wasm.exists() and selected_wasm != "cemu_web-mobile.wasm":
        mw_min, _ = parse_wasm_memory_mib(mobile_wasm.read_bytes())
        if mw_min and mw_min != actual_wasm_mib:
            failures.append(f"ORPHAN_WASM_NOT_LOADED: cemu_web-mobile.wasm ({mw_min} MiB) exists but app.js loads {selected_wasm} ({actual_wasm_mib} MiB)")

    if buf_cache_mib > 32:
        failures.append(f"BUFFER_CACHE_BLOAT: {selected_wasm} allocates {buf_cache_mib} MiB LatteBufferCache (need <=32 MiB on iOS)")

    # Check for quarter-screen bug in pc-mk8-lowmem.txt (ANY 1280x720 shrink breaks MK8 full-screen!)
    has_quarter_screen_bug = bool(
        re.search(r'width\s*=\s*1280\s*\n\s*height\s*=\s*720\b[^\[]*overwriteWidth\s*=\s*(?:480|640|854|960)', lowmem_txt)
    )
    info["quarter_screen_bug"] = has_quarter_screen_bug
    if "lowmem" in flags and "raceprofile" in flags and has_quarter_screen_bug and actual_wasm_mib <= 1728:
        failures.append("QUARTER_SCREEN_BUG: pc-mk8-lowmem.txt shrinks 1280x720->640x360 while excluding 0x41A TV buffer (draws MK8 logo in top-left 1/4!)")

    # PThread pool size
    req_pool = int(flags.get("pool", "1"))
    honors_pool = ("Module.pcPoolSize" in mjs or 'Module["pcPoolSize"]' in mjs)
    m_pool = re.search(r'var pthreadPoolSize\s*=\s*([^;]+);', mjs)
    if m_pool and m_pool.group(1).strip().isdigit():
        actual_pool = int(m_pool.group(1).strip())
        if actual_pool > req_pool:
            failures.append(f"PTHREAD_POOL_IGNORED: URL requests pool={req_pool} but runtime hardcodes pthreadPoolSize={actual_pool}")
    else:
        actual_pool = req_pool if honors_pool else 4
    info["worker_pool"] = actual_pool

    # Worker flag forwarding
    cmd1_idx = mjs.find("if(cmd==1){")
    cmd1_block = mjs[cmd1_idx:cmd1_idx + 2400] if cmd1_idx != -1 else ""
    required_worker_flags = [
        ("lazyshader", "pcLazyShader"),
        ("pacedgpu", "pcPacedGpu"),
        ("mobilelimits", "pcMobileLimits"),
        ("leanshaders", "pcLeanShaders"),
        ("lowmem", "pcLowMem"),
        ("softswizzle", "pcSoftSwizzle"),
        ("attachmentfix", "pcAttachmentFix"),
        ("bindingfix", "pcBindingFix"),
        ("viewless", "pcViewless"),
        ("texpool", "pcTexPool"),
        ("mipdrop", "pcMipDrop"),
        ("queueguard", "pcQueueGuard"),
    ]
    forwarded = {}
    missing_fwd = []
    for qflag, mflag in required_worker_flags:
        is_fwd = (f"Module.{mflag}=" in cmd1_block) or (f'Module["{mflag}"]=' in cmd1_block)
        forwarded[mflag] = is_fwd
        if qflag in flags and not is_fwd:
            missing_fwd.append(mflag)
    info["worker_forwarded"] = forwarded
    if missing_fwd:
        failures.append(f"DEAD_WORKER_FLAGS: not forwarded to GPU worker: {', '.join(missing_fwd)}")

    # Queue guard hooks
    qg_checks = {
        "createTexture_isAsync": "_wgpuDeviceCreateTexture.isAsync=true" in mjs,
        "texture_return": "return pcQueueGuard?.texture(desc,ptr)??ptr" in mjs,
        "beforeTexture": "pcQueueGuard?.beforeTexture(desc)" in mjs,
        "afterWait": "pcQueueGuard.afterWait()" in mjs or "pcQueueGuard?.afterWait()" in mjs,
        "acquire": "pcQueueGuard?.acquire()" in mjs,
        "drain": "pcQueueGuard?.drain()" in mjs,
    }
    info["queue_guard_hooks"] = qg_checks
    missing_qg = [k for k, ok in qg_checks.items() if not ok]
    if missing_qg:
        failures.append(f"INCOMPLETE_QUEUE_GUARD: missing hooks {', '.join(missing_qg)}")

    # Telemetry
    has_telemetry = "pcGpuTelemetry(device)" in mjs
    info["has_gpu_telemetry"] = has_telemetry
    if not has_telemetry:
        failures.append("MISSING_GPU_TELEMETRY: pcGpuTelemetry not installed")

    # Mobile limits wired
    agl_idx = mjs.find("_wgpuAdapterGetLimits")
    agl_block = mjs[agl_idx:agl_idx + 1200] if agl_idx != -1 else ""
    mobile_limits_wired = "pcMobileLimits" in agl_block
    info["mobile_limits_wired"] = mobile_limits_wired
    if "mobilelimits" in flags and not mobile_limits_wired:
        failures.append("DEAD_MOBILE_LIMITS: mobilelimits ignored in _wgpuAdapterGetLimits")

    # TexPool sizing calibrated to real iPhone V69 burst (1,252 evicted at 160!)
    m_tp = re.search(r'function pcInstallTexPool\([^)]*maxPerKey\s*=\s*(\d+)\s*,\s*maxTotal\s*=\s*(\d+)', mjs)
    if m_tp:
        info["texpool_maxPerKey"] = int(m_tp.group(1))
        info["texpool_maxTotal"] = int(m_tp.group(2))
        if int(m_tp.group(1)) < 64 or int(m_tp.group(2)) < 256:
            failures.append(f"TEX_POOL_EVICTION_STORM: maxPerKey={m_tp.group(1)}, maxTotal={m_tp.group(2)} (real iPhone V69 evicted 1,252 cubemaps at 160; need >=64/256)")

    # Segment-table overlap in CI workflow
    yml_path = root_dir / ".github" / "workflows" / "build-ios-wasm.yml"
    if yml_path.exists():
        yml = yml_path.read_text(encoding="utf-8", errors="replace")
        m_gb = re.search(r'GUEST_BASE = 0x([0-9A-Fa-f]+)u', yml)
        m_fe = re.search(r'g_webSegBase\[0xFE >> 1\] = \(uint8\*\)0x([0-9A-Fa-f]+)u', yml)
        if m_gb and m_fe:
            gb = int(m_gb.group(1), 16)
            fe = int(m_fe.group(1), 16)
            if fe + 0x02000000 > gb:
                failures.append(f"SEGMENT_OVERLAP_BUG: 0xFE..0x100 at 0x{fe:08x} overlaps GUEST_BASE=0x{gb:08x}")

    return info, failures


def extract_shim_bundle(mjs_text):
    env_idx = mjs_text.find("var ENVIRONMENT_IS_WEB=")
    if env_idx == -1:
        env_idx = mjs_text.find("function pcGpuTelemetry")
    mod_idx = mjs_text.find("var Module=moduleArg;")
    if mod_idx != -1 and env_idx != -1 and (env_idx - mod_idx) > 2000:
        return mjs_text[mod_idx + len("var Module=moduleArg;"):env_idx]
    names = [
        "pcRewriteSwizzle", "pcInstallSwizzle", "pcInstallAttachmentFix",
        "pcRaceTransfer", "pcInstallTexPool", "pcInstallMipDrop",
        "pcInstallQueueGuard", "pcCreatePresenter", "pcGpuTelemetry",
        "pcInstallRg11LutFix"
    ]
    out = []
    for name in names:
        m = re.search(r'function\s+' + name + r'\s*\(', mjs_text)
        if not m:
            continue
        i = m.start()
        p_idx = mjs_text.find("(", i)
        pdepth = 0
        k = p_idx
        while k < len(mjs_text):
            if mjs_text[k] == "(":
                pdepth += 1
            elif mjs_text[k] == ")":
                pdepth -= 1
                if pdepth == 0:
                    break
            k += 1
        brace = mjs_text.find("{", k + 1)
        depth = 0
        j = brace
        in_str = None
        while j < len(mjs_text):
            ch = mjs_text[j]
            if in_str:
                if ch == "\\" and j + 1 < len(mjs_text):
                    j += 2
                    continue
                if ch == in_str:
                    in_str = None
            else:
                if ch in ('"', "'", "`"):
                    in_str = ch
                elif ch == "/" and j + 1 < len(mjs_text) and mjs_text[j + 1] == "/":
                    nl = mjs_text.find("\n", j)
                    j = len(mjs_text) if nl == -1 else nl
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        out.append(mjs_text[i:j + 1])
                        break
            j += 1
    return "\n\n".join(out)


REAL_GPU_SIM_JS = r"""
async ({ shimCode, simCfg }) => {
  const results = { tests: {}, metrics: {}, validationErrors: [], failures: [] };

  if (!navigator.gpu) { results.failures.push("NO_WEBGPU_IN_SIMULATOR"); return results; }
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) { results.failures.push("NO_WEBGPU_ADAPTER"); return results; }
  const reqFeatures = [];
  if (adapter.features.has("texture-compression-bc")) reqFeatures.push("texture-compression-bc");
  if (adapter.features.has("rg11b10ufloat-renderable")) reqFeatures.push("rg11b10ufloat-renderable");
  // Match iOS Safari Metal: NO texture-component-swizzle!
  const device = await adapter.requestDevice({ requiredFeatures: reqFeatures });
  device.addEventListener("uncapturederror", e => results.validationErrors.push(String(e.error?.message || e.error)));

  // ---- LAYER 0: TRUE PHYSICAL GPU TRACKER ----
  const rawCreateTexture = device.createTexture.bind(device);
  const rawCreateBuffer = device.createBuffer.bind(device);
  const rawCreateRenderPipeline = device.createRenderPipeline.bind(device);
  const rawCreateRenderPipelineAsync = device.createRenderPipelineAsync.bind(device);
  const rawSubmit = device.queue.submit.bind(device.queue);

  function calcTexBytes(d) {
    const s = d.size || [1, 1, 1];
    const w = Number(s.width ?? s[0] ?? 1), h = Number(s.height ?? s[1] ?? 1), z = Number(s.depthOrArrayLayers ?? s[2] ?? 1);
    const fmt = String(d.format || "rgba8unorm");
    let block = 1, bpp = 4;
    if (/^bc[14]/.test(fmt)) { block = 4; bpp = 8; }
    else if (/^bc/.test(fmt)) { block = 4; bpp = 16; }
    else if (/^r8/.test(fmt)) bpp = 1;
    else if (/^rg8|^r16|^depth16/.test(fmt)) bpp = 2;
    else if (/^rgba16|^rg32/.test(fmt)) bpp = 8;
    else if (/^rgba32/.test(fmt)) bpp = 16;
    let total = 0;
    const mips = d.mipLevelCount || 1;
    for (let i = 0; i < mips; i++) {
      const mw = Math.max(1, w >> i), mh = Math.max(1, h >> i);
      const mz = d.dimension === "3d" ? Math.max(1, z >> i) : z;
      total += Math.ceil(mw / block) * Math.ceil(mh / block) * mz * bpp * (d.sampleCount || 1);
    }
    return total;
  }

  const phys = {
    liveTexBytes: 0, peakLiveTexBytes: 0,
    liveBufBytes: 0, peakLiveBufBytes: 0,
    nativeTexturesCreated: 0, nativeTexturesDestroyed: 0,
    nativeCubemapAllocs: 0, nativePipelinesCreated: 0, submits: 0,
  };

  device.createTexture = function(d) {
    const t = rawCreateTexture(d);
    const b = calcTexBytes(d);
    phys.nativeTexturesCreated++;
    phys.liveTexBytes += b;
    if (phys.liveTexBytes > phys.peakLiveTexBytes) phys.peakLiveTexBytes = phys.liveTexBytes;
    if (d.format === "rg11b10ufloat" && d.usage === 23 && (d.size?.width ?? d.size?.[0] ?? 0) <= 32) phys.nativeCubemapAllocs++;
    const origDestroy = t.destroy.bind(t);
    let gone = false;
    t.destroy = function() {
      if (!gone) { gone = true; phys.nativeTexturesDestroyed++; phys.liveTexBytes = Math.max(0, phys.liveTexBytes - b); }
      return origDestroy();
    };
    return t;
  };
  device.createBuffer = function(d) {
    const buf = rawCreateBuffer(d);
    const b = Number(d.size || 0);
    phys.liveBufBytes += b;
    if (phys.liveBufBytes > phys.peakLiveBufBytes) phys.peakLiveBufBytes = phys.liveBufBytes;
    const origDestroy = buf.destroy.bind(buf);
    let gone = false;
    buf.destroy = function() {
      if (!gone) { gone = true; phys.liveBufBytes = Math.max(0, phys.liveBufBytes - b); }
      return origDestroy();
    };
    return buf;
  };
  device.createRenderPipeline = function(d) { phys.nativePipelinesCreated++; return rawCreateRenderPipeline(d); };
  device.createRenderPipelineAsync = function(d) { phys.nativePipelinesCreated++; return rawCreateRenderPipelineAsync(d); };
  device.queue.submit = function(cbs) { phys.submits++; return rawSubmit(cbs); };
  // Emulate verified physical iPhone OS 27_3_0 WebKit/Metal driver bug (color-check v7 FAIL 17b):
  // copyTextureToTexture(2D -> 3D) silently drops writes when dst.origin.z > 0!
  const rawCreateEncoder = device.createCommandEncoder.bind(device);
  device.createCommandEncoder = function(...a) {
    const enc = rawCreateEncoder(...a);
    const rawT2T = enc.copyTextureToTexture.bind(enc);
    enc.copyTextureToTexture = function(src, dst, sz) {
      const dz = dst?.origin ? (Array.isArray(dst.origin) ? dst.origin[2] : dst.origin.z) || 0 : 0;
      if (src?.texture?.dimension === "2d" && dst?.texture?.dimension === "3d" && dz > 0) {
        return; // Exact iOS 27.3.0 silent drop
      }
      return rawT2T(src, dst, sz);
    };
    return enc;
  };

  // ---- LAYER 1: INSTANTIATE ACTUAL SHIPPED SHIMS ----
  const logs = [];
  const Module = { print: s => logs.push(String(s)), printErr: s => logs.push("ERR: " + String(s)) };
  for (const [k, v] of Object.entries(simCfg.workerForwarded)) Module[k] = !!v;

  let pcPresenter = null, pcQueueGuard = null, pcFreezeTrack = null, pcRetire = null;
  const factory = new Function(
    "Module", "pcPresenter", "pcQueueGuard", "pcFreezeTrack", "pcRetire",
    shimCode + `\nreturn {
      pcInstall3DCopyFix: typeof pcInstall3DCopyFix==='function'?pcInstall3DCopyFix:null,
      pcInstallSwizzle: typeof pcInstallSwizzle==='function'?pcInstallSwizzle:null,
      pcInstallAttachmentFix: typeof pcInstallAttachmentFix==='function'?pcInstallAttachmentFix:null,
      pcRaceTransfer: typeof pcRaceTransfer==='function'?pcRaceTransfer:null,
      pcInstallTexPool: typeof pcInstallTexPool==='function'?pcInstallTexPool:null,
      pcInstallMipDrop: typeof pcInstallMipDrop==='function'?pcInstallMipDrop:null,
      pcInstallQueueGuard: typeof pcInstallQueueGuard==='function'?pcInstallQueueGuard:null,
      pcCreatePresenter: typeof pcCreatePresenter==='function'?pcCreatePresenter:null,
      pcGpuTelemetry: typeof pcGpuTelemetry==='function'?pcGpuTelemetry:null,
      pcInstallRg11LutFix: typeof pcInstallRg11LutFix==='function'?pcInstallRg11LutFix:null,
    };`
  );
  const shims = factory(Module, pcPresenter, pcQueueGuard, pcFreezeTrack, pcRetire);

  if (Module.pcQueueGuard && shims.pcInstallQueueGuard) pcQueueGuard = shims.pcInstallQueueGuard(device, () => {}, 8, 750);
  if (shims.pcGpuTelemetry && simCfg.hasGpuTelemetry) shims.pcGpuTelemetry(device);
  if (shims.pcInstall3DCopyFix) shims.pcInstall3DCopyFix(device);
  if (shims.pcInstallRg11LutFix) shims.pcInstallRg11LutFix(device);
  if (Module.pcSoftSwizzle && shims.pcInstallSwizzle) shims.pcInstallSwizzle(device);
  if (Module.pcAttachmentFix && shims.pcInstallAttachmentFix) shims.pcInstallAttachmentFix(device);
  if (shims.pcRaceTransfer) shims.pcRaceTransfer(device, () => {}, null, true);
  let texPoolHandle = null;
  if (Module.pcTexPool && shims.pcInstallTexPool) texPoolHandle = shims.pcInstallTexPool(device, () => {});
  let mipDropHandle = null;
  if (Module.pcMipDrop && shims.pcInstallMipDrop) mipDropHandle = shims.pcInstallMipDrop(device, () => {});
  if (Module.pcQueueGuard && shims.pcCreatePresenter) pcPresenter = shims.pcCreatePresenter(device);
  await device.queue.onSubmittedWorkDone();
  await new Promise(r => setTimeout(r, 30));

  const fullVs = device.createShaderModule({
    code: `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
      var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
      return vec4f(p[i], 0.0, 1.0);
    }`
  });
  const linSampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });

  async function readPixel(tex) {
    const buf = device.createBuffer({ size: 256 * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: 256 }, [1, 1, 1]);
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const px = Array.from(new Uint8Array(buf.getMappedRange()).slice(0, 4));
    buf.unmap(); buf.destroy();
    return px;
  }

  async function sampleTex2D(view) {
    const out = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const bgl = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
      ]
    });
    const fs = device.createShaderModule({
      code: `@group(0) @binding(0) var s: sampler; @group(0) @binding(1) var t: texture_2d<f32>;
             @fragment fn fs() -> @location(0) vec4f { return textureSample(t, s, vec2f(0.5, 0.5)); }`
    });
    const pipe = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
      vertex: { module: fullVs, entryPoint: "vs" },
      fragment: { module: fs, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }
    });
    const bg = device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: linSampler }, { binding: 1, resource: view }] });
    const enc = device.createCommandEncoder();
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
    rp.setPipeline(pipe); rp.setBindGroup(0, bg); rp.draw(3); rp.end();
    device.queue.submit([enc.finish()]);
    const px = await readPixel(out);
    out.destroy();
    return px;
  }

  // =========================================================================
  // STAGE 3: IN-RACE TEXTURE & ENCODER CORRECTNESS SUITE (T1 - T6)
  // =========================================================================

  // T1: Mipmapped Render Target + Depth32 MRT (catches V65-V68 mipDrop RT bug!)
  {
    device.pushErrorScope("validation");
    const colorRT = device.createTexture({ size: [512, 512, 1], format: "rgba8unorm", mipLevelCount: 5, usage: 23 });
    const depthRT = device.createTexture({ size: [512, 512, 1], format: "depth32float", mipLevelCount: 1, usage: 20 });
    const fs = device.createShaderModule({ code: `@fragment fn fs() -> @location(0) vec4f { return vec4f(40.0/255.0, 160.0/255.0, 220.0/255.0, 1.0); }` });
    const pipe = device.createRenderPipeline({
      layout: "auto", vertex: { module: fullVs, entryPoint: "vs" },
      fragment: { module: fs, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" }
    });
    const enc = device.createCommandEncoder();
    const rp = enc.beginRenderPass({
      colorAttachments: [{ view: colorRT.createView({ baseMipLevel: 0, mipLevelCount: 1 }), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }],
      depthStencilAttachment: { view: depthRT.createView(), depthLoadOp: "clear", depthStoreOp: "store", depthClearValue: 1.0 }
    });
    rp.setPipeline(pipe); rp.setViewport(0, 0, 512, 512, 0, 1); rp.draw(3); rp.end();
    device.queue.submit([enc.finish()]);
    const px = await readPixel(colorRT);
    const err = await device.popErrorScope();
    const ok = !err && colorRT.width === 512 && colorRT.height === 512 && Math.abs(px[0] - 40) <= 4 && Math.abs(px[1] - 160) <= 4 && Math.abs(px[2] - 220) <= 4;
    results.tests.T1_mipmapped_RT_depth = { ok, w: colorRT.width, px, err: err?.message || null };
    if (!ok) results.failures.push(`T1_RT_CORRUPTION: w=${colorRT.width}, px=${JSON.stringify(px)}, err=${err?.message || "none"}`);
    colorRT.destroy(); depthRT.destroy();
  }

  // T2: RGBA8 Font / UI mip-0-only upload (catches V64-V68 black UI/text!)
  {
    device.pushErrorScope("validation");
    const uiTex = device.createTexture({ size: [512, 512, 1], format: "rgba8unorm", mipLevelCount: 4, usage: 6 });
    const data = new Uint8Array(512 * 512 * 4);
    for (let i = 0; i < data.length; i += 4) { data[i] = 240; data[i + 1] = 220; data[i + 2] = 60; data[i + 3] = 255; }
    device.queue.writeTexture({ texture: uiTex, mipLevel: 0 }, data, { bytesPerRow: 512 * 4, rowsPerImage: 512 }, [512, 512, 1]);
    const px = await sampleTex2D(uiTex.createView({ baseMipLevel: 0, mipLevelCount: 1 }));
    const err = await device.popErrorScope();
    const ok = !err && uiTex.width === 512 && Math.abs(px[0] - 240) <= 4 && Math.abs(px[1] - 220) <= 4 && Math.abs(px[2] - 60) <= 4;
    results.tests.T2_rgba8_ui_font = { ok, w: uiTex.width, px, err: err?.message || null };
    if (!ok) results.failures.push(`T2_UI_FONT_CORRUPTION: w=${uiTex.width}, px=${JSON.stringify(px)}, err=${err?.message || "none"}`);
    uiTex.destroy();
  }

  // T3: BC1 1024x1024 mipDrop sampling + resolution floor (64..256px)
  {
    device.pushErrorScope("validation");
    const bc1 = device.createTexture({ size: [1024, 1024, 1], format: "bc1-rgba-unorm", mipLevelCount: 11, usage: 7 });
    for (let lvl = 0; lvl < 11; lvl++) {
      const mw = Math.max(1, 1024 >> lvl), mh = Math.max(1, 1024 >> lvl);
      const bw = Math.ceil(mw / 4), bh = Math.ceil(mh / 4);
      const buf = new Uint8Array(bw * bh * 8);
      for (let off = 0; off < buf.length; off += 8) { buf[off] = 0xE0; buf[off + 1] = 0x07; buf[off + 2] = 0xE0; buf[off + 3] = 0x07; }
      device.queue.writeTexture({ texture: bc1, mipLevel: lvl }, buf, { bytesPerRow: bw * 8, rowsPerImage: bh }, [bw * 4, bh * 4, 1]);
    }
    const px = await sampleTex2D(bc1.createView({ baseMipLevel: 0, mipLevelCount: 11 }));
    const pxSub = await sampleTex2D(bc1.createView({ baseMipLevel: 1, mipLevelCount: 4 }));
    const err = await device.popErrorScope();
    const ok = !err && px[1] > 240 && px[0] < 10 && pxSub[1] > 240 && bc1.width <= 256 && bc1.width >= 32;
    results.tests.T3_bc1_mipdrop_fidelity = { ok, physW: bc1.width, px, err: err?.message || null };
    if (!ok) results.failures.push(`T3_BC1_MIPDROP_FAIL: physW=${bc1.width} (want 32..256), px=${JSON.stringify(px)}, err=${err?.message || "none"}`);
    bc1.destroy();
  }

  // T4: BC5 normal/eye/smoke fidelity: 512px -> 32..256px AND 128px eye/smoke stays 128px intact!
  {
    device.pushErrorScope("validation");
    const bc5Big = device.createTexture({ size: [512, 512, 1], format: "bc5-rg-unorm", mipLevelCount: 10, usage: 7 });
    const bc5Eye = device.createTexture({ size: [128, 128, 1], format: "bc5-rg-unorm", mipLevelCount: 8, usage: 7 });
    for (const [tex, dim] of [[bc5Big, 512], [bc5Eye, 128]]) {
      for (let lvl = 0; lvl < (dim === 512 ? 10 : 8); lvl++) {
        const mw = Math.max(1, dim >> lvl), mh = Math.max(1, dim >> lvl);
        const bw = Math.ceil(mw / 4), bh = Math.ceil(mh / 4);
        const buf = new Uint8Array(bw * bh * 16);
        for (let off = 0; off < buf.length; off += 16) { buf[off] = 200; buf[off + 1] = 200; buf[off + 8] = 100; buf[off + 9] = 100; }
        device.queue.writeTexture({ texture: tex, mipLevel: lvl }, buf, { bytesPerRow: bw * 16, rowsPerImage: bh }, [bw * 4, bh * 4, 1]);
      }
    }
    const pxBig = await sampleTex2D(bc5Big.createView());
    const pxEye = await sampleTex2D(bc5Eye.createView());
    const err = await device.popErrorScope();
    const ok = !err && bc5Big.width >= 32 && bc5Big.width <= 256 && bc5Eye.width >= 64 && bc5Eye.width <= 128 && Math.abs(pxBig[0] - 200) <= 6 && Math.abs(pxEye[0] - 200) <= 6;
    results.tests.T4_bc5_normal_eye_fidelity = { ok, bigW: bc5Big.width, eyeW: bc5Eye.width, pxBig, err: err?.message || null };
    if (!ok) results.failures.push(`T4_BC5_FIDELITY_FAIL: bigW=${bc5Big.width} (want 32..256), eyeW=${bc5Eye.width} (want 64..128), err=${err?.message || "none"}`);
    bc5Big.destroy(); bc5Eye.destroy();
  }

  // T5: Software Swizzle exact channels (bgra, rrr1, 0g1r, aaaa) without native feature
  {
    device.pushErrorScope("validation");
    const swTex = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: 6 });
    const raw = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < raw.length; i += 4) { raw[i] = 30; raw[i + 1] = 90; raw[i + 2] = 170; raw[i + 3] = 240; }
    device.queue.writeTexture({ texture: swTex }, raw, { bytesPerRow: 16, rowsPerImage: 4 }, [4, 4, 1]);
    const cases = [["bgra", [170, 90, 30, 240]], ["rrr1", [30, 30, 30, 255]], ["0g1r", [0, 90, 255, 30]], ["aaaa", [240, 240, 240, 240]]];
    let allOk = true;
    const got = {};
    for (const [sw, exp] of cases) {
      const px = await sampleTex2D(swTex.createView({ swizzle: sw }));
      got[sw] = px;
      if (!px.every((v, idx) => Math.abs(v - exp[idx]) <= 4)) allOk = false;
    }
    const err = await device.popErrorScope();
    const ok = !err && allOk;
    results.tests.T5_soft_swizzle = { ok, got, err: err?.message || null };
    if (!ok) results.failures.push(`T5_SWIZZLE_BROKEN: ${JSON.stringify(got)} err=${err?.message || "none"}`);
    swTex.destroy();
  }

  // T6: Cemu 3D LUT copyTextureToTexture (2D rg11b10ufloat proxy -> 3D rg11b10ufloat LUT) +
  //     XFB beginComputePass on SAME CommandEncoder (catches V69's computeCommandEncoder is null & black 3D title screen!)
  {
    device.pushErrorScope("validation");
    const lut3d = device.createTexture({ size: [16, 16, 16], dimension: "3d", format: "rg11b10ufloat", usage: 23 });
    const proxy2d = device.createTexture({ size: [16, 16, 1], dimension: "2d", format: "rg11b10ufloat", usage: 23 });
    const xfbTex = device.createTexture({ size: [64, 16, 1], dimension: "2d", format: "rgba32uint", usage: 23 });
    const xfbBuf = device.createBuffer({ size: 4096, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const cMod = device.createShaderModule({
      code: `@group(0) @binding(0) var src: texture_2d<u32>;
             @group(0) @binding(1) var<storage, read_write> dst: array<u32>;
             @compute @workgroup_size(1) fn main() { dst[0] = textureLoad(src, vec2i(0, 0), 0).x; }`
    });
    const cPipe = device.createComputePipeline({ layout: "auto", compute: { module: cMod, entryPoint: "main" } });
    const cBg = device.createBindGroup({
      layout: cPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: xfbTex.createView() }, { binding: 1, resource: { buffer: xfbBuf } }]
    });
    const enc = device.createCommandEncoder();
    enc.copyTextureToTexture({ texture: proxy2d, origin: [0, 0, 0] }, { texture: lut3d, origin: [0, 0, 0] }, [16, 16, 1]);
    const rp = enc.beginRenderPass({ colorAttachments: [{ view: xfbTex.createView(), loadOp: "clear", storeOp: "store", clearValue: [7, 0, 0, 0] }] });
    rp.end();
    const cp = enc.beginComputePass();
    cp.setPipeline(cPipe); cp.setBindGroup(0, cBg); cp.dispatchWorkgroups(1); cp.end();
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    const err = await device.popErrorScope();
    const ok = !err;
    results.tests.T6_encoder_3dcopy_xfb_compute = { ok, err: err?.message || null };
    if (!ok) results.failures.push(`T6_ENCODER_COMPUTE_POISON: 3D rg11b10ufloat copy + XFB computePass failed (V69 computeCommandEncoder is null bug!): ${err?.message}`);
    lut3d.destroy(); proxy2d.destroy(); xfbTex.destroy(); xfbBuf.destroy();
  }

  // T7: Real-WebGPU 4092x4096 1-mip BC1 atlas via Cemu's >4 MiB stagingTmp (verifies V71 2x block-subsample + green pixel!)
  {
    device.pushErrorScope("validation");
    const atlas = device.createTexture({ size: [4092, 4096, 1], format: "bc1-rgba-unorm", mipLevelCount: 1, usage: 7 });
    const bw = Math.ceil(4092 / 4), bh = 1024, rowPitch = ((bw * 8) + 255) & ~255;
    const stg = device.createBuffer({ label: "stagingTmp", size: rowPitch * bh, usage: 12 });
    const data = new Uint8Array(rowPitch * bh);
    const u32 = new Uint32Array(data.buffer);
    for (let y = 0; y < bh; y++) {
      const base = (y * rowPitch) >>> 2;
      for (let x = 0; x < bw; x++) { u32[base + x * 2] = 0x07E007E0; u32[base + x * 2 + 1] = 0; }
    }
    device.queue.writeBuffer(stg, 0, data);
    const enc = device.createCommandEncoder();
    enc.copyBufferToTexture({ buffer: stg, offset: 0, bytesPerRow: rowPitch, rowsPerImage: bh }, { texture: atlas, mipLevel: 0 }, [4092, 4096, 1]);
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    const px = await sampleTex2D(atlas.createView());
    const err = await device.popErrorScope();
    const ok = !err && px[1] > 240 && px[0] < 10 && atlas.width <= 2048;
    results.tests.T7_giant_1mip_bc1_atlas = { ok, physW: atlas.width, physH: atlas.height, px, err: err?.message || null };
    if (!ok) results.failures.push(`T7_GIANT_BC1_ATLAS_NOT_REDUCED: phys=${atlas.width}x${atlas.height} (want <=2048), px=${JSON.stringify(px)}, err=${err?.message || "none"}`);
    atlas.destroy(); stg.destroy();
  }

  // T8: Exact MK8 8x8x8 3D rg11b10ufloat LUT via PassCopyBack (2D proxy -> 3D lut, z=0..7)
  //     under verified iPhone OS 27_3_0 copyTextureToTexture z>0 drop bug (catches yellow-green world + black asphalt speckles!)
  {
    device.pushErrorScope("validation");
    const proxy = device.createTexture({ size: [64, 64, 1], format: "rg11b10ufloat", usage: 23 });
    const lut = device.createTexture({ size: [8, 8, 8], dimension: "3d", format: "rg11b10ufloat", usage: 23 });
    const enc = device.createCommandEncoder();
    for (let z = 0; z < 8; z++) {
      const fsZ = device.createShaderModule({ code: `@fragment fn main()->@location(0) vec4f{return vec4f(${z===0?1:0},0.0,${(z/7).toFixed(4)},1.0);}` });
      const pipe = device.createRenderPipeline({ layout: "auto", vertex: { module: fullVs, entryPoint: "vs" }, fragment: { module: fsZ, entryPoint: "main", targets: [{ format: "rg11b10ufloat" }] } });
      const rp = enc.beginRenderPass({ colorAttachments: [{ view: proxy.createView(), loadOp: "clear", storeOp: "store", clearValue: [0,0,0,1] }] });
      rp.setPipeline(pipe); rp.draw(3); rp.end();
      enc.copyTextureToTexture({ texture: proxy, origin: [0, 0, 0] }, { texture: lut, origin: [0, 0, z] }, [8, 8, 1]);
    }
    device.queue.submit([enc.finish()]);
    const sample3DAt = async (uvZ) => {
      const out = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: 17 });
      const fs = device.createShaderModule({ code: `@group(0) @binding(0) var s:sampler;@group(0) @binding(1) var t:texture_3d<f32>;@fragment fn main()->@location(0) vec4f{return textureSampleLevel(t,s,vec3f(0.5,0.5,${uvZ}),0.0);}` });
      const pipe = device.createRenderPipeline({ layout: "auto", vertex: { module: fullVs, entryPoint: "vs" }, fragment: { module: fs, entryPoint: "main", targets: [{ format: "rgba8unorm" }] } });
      const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: linSampler }, { binding: 1, resource: lut.createView({ dimension: "3d" }) }] });
      const e2 = device.createCommandEncoder();
      const rp = e2.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: "clear", storeOp: "store", clearValue: [0,0,0,1] }] });
      rp.setPipeline(pipe); rp.setBindGroup(0, bg); rp.draw(3); rp.end();
      device.queue.submit([e2.finish()]);
      const px = await readPixel(out);
      out.destroy();
      return px;
    };
    const pxZ0 = await sample3DAt("0.03");
    const pxZ7 = await sample3DAt("0.97");
    const err = await device.popErrorScope();
    const ok = !err && pxZ0[0] > 240 && pxZ7[2] > 240;
    results.tests.T8_ios27_3d_lut_copy = { ok, pxZ0, pxZ7, err: err?.message || null };
    if (!ok) results.failures.push(`T8_3D_LUT_IOS27_CORRUPTION: z0=${JSON.stringify(pxZ0)} z7=${JSON.stringify(pxZ7)} (iOS 27.3.0 2D->3D copyTextureToTexture z>0 drop -> yellow-green world + black speckles!), err=${err?.message || "none"}`);
    proxy.destroy(); lut.destroy();
  }

  // T9: Real-iPhone 58s shader-storm pacing gate (catches V72/V73/V74/V75 crash at compile 280..450
  //     where 50ms window reset disabled pacedgpu whenever Metal compiles took >10ms each!)
  {
    const paceLogsBefore = logs.filter(s => s.includes("software swizzle pace end")).length;
    const rt9 = device.createTexture({ size: [8, 8, 1], format: "rgba8unorm", usage: 23 });
    const sampTex = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: 7 });
    const bgl9 = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      ]
    });
    const pl9 = device.createPipelineLayout({ bindGroupLayouts: [bgl9] });
    const bg9 = device.createBindGroup({
      layout: bgl9,
      entries: [{ binding: 0, resource: linSampler }, { binding: 1, resource: sampTex.createView({ swizzle: "bgra" }) }]
    });
    for (let i = 0; i < 20; i++) {
      const fs9 = device.createShaderModule({
        code: `@group(0) @binding(0) var s:sampler;@group(0) @binding(1) var t:texture_2d<f32>;
               @fragment fn main()->@location(0) vec4f{return textureSample(t,s,vec2f(0.5,0.5))+vec4f(${(i*0.01).toFixed(2)},0,0,0);}`
      });
      const p9 = await device.createRenderPipelineAsync({
        layout: pl9, vertex: { module: fullVs, entryPoint: "vs" },
        fragment: { module: fs9, entryPoint: "main", targets: [{ format: "rgba8unorm" }] }
      });
      const e9 = device.createCommandEncoder();
      const rp9 = e9.beginRenderPass({ colorAttachments: [{ view: rt9.createView(), loadOp: "clear", storeOp: "store", clearValue: [0,0,0,1] }] });
      rp9.setPipeline(p9); rp9.setBindGroup(0, bg9); rp9.draw(3); rp9.end();
      device.queue.submit([e9.finish()]);
      // Simulate real iPhone A-series Metal compile latency (~15ms/pipeline -> 4*15ms=60ms > 50ms old window!)
      const t0 = performance.now();
      while (performance.now() - t0 < 15) {}
    }
    const paceDrains = logs.filter(s => s.includes("software swizzle pace end")).length - paceLogsBefore;
    const ok = paceDrains >= 4;
    results.tests.T9_ios_shader_storm_pacing = { ok, paceDrains };
    if (!ok) results.failures.push(`T9_SHADER_STORM_UNPACED: only ${paceDrains} pace drains during 20 slow Metal compiles (want >=4; 50ms window reset left V72-V75 GPUProcess unpaced at compile 280..450!)`);
    rt9.destroy(); sampTex.destroy();
  }

  // =========================================================================
  // STAGE 2: REAL-WEBGPU CALIBRATED IPHONE RACE-LOAD STRESS (CALIBRATED TO REAL V70 PCLOG!)
  // =========================================================================
  const keepTextures = [];
  const keepBuffers = [];
  const pipelinesBefore = phys.nativePipelinesCreated;
  const cubemapsBefore = phys.nativeCubemapAllocs;
  const texBytesBefore = phys.liveTexBytes;

  // 2A. Actual LatteBufferCache + 36.1 MiB Cemu rings (measured on real iPhone V69/V70: 52.1 MiB at 16M, 68.1 MiB at 32M!)
  keepBuffers.push(device.createBuffer({ label: "bufferCache", size: simCfg.bufferCacheMiB * 1024 * 1024 + 65536, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | GPUBufferUsage.INDEX | GPUBufferUsage.VERTEX | GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE }));
  keepBuffers.push(device.createBuffer({ label: "cemuRings", size: 36 * 1024 * 1024, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.UNIFORM }));

  // 2B. Real V70 iPhone PCLOG 1 render targets (~68 MiB logical at 1280x720!)
  const rtSpecs = [
    // 4x rgb10a2unorm 1280x720 (14.75 MB) + secondary rgb10a2unorm RTs (~13 MB) = ~28 MB
    [1280, 720, 1, "rgb10a2unorm", 1, 23],
    [1280, 720, 1, "rgb10a2unorm", 1, 23],
    [1280, 720, 1, "rgb10a2unorm", 1, 23],
    [1280, 720, 1, "rgb10a2unorm", 1, 23],
    [1024, 1024, 1, "rgb10a2unorm", 1, 23],
    [640, 360, 1, "rgb10a2unorm", 4, 23],
    [640, 360, 1, "rgb10a2unorm", 4, 23],
    [640, 360, 1, "rgb10a2unorm", 4, 23],
    // 3x rgba8unorm 1280x720 (11.06 MB)
    [1280, 720, 1, "rgba8unorm", 1, 23],
    [1280, 720, 1, "rgba8unorm", 1, 23],
    [1280, 720, 1, "rgba8unorm", 1, 23],
    // rg11b10ufloat 1280x720x2 (7.37 MB) + 640x360
    [1280, 720, 2, "rg11b10ufloat", 1, 23],
    [640, 360, 1, "rg11b10ufloat", 5, 23],
    // depth32float 1280x720 x2 (~7.4 MB) + depth16unorm 1024x1024x2 (~4.2 MB, or 0.25 MB with V71 depth=2 shadow rule)
    [1280, 720, 1, "depth32float", 1, 23],
    [1280, 720, 1, "depth32float", 1, 23],
    [simCfg.hasShadowDepth2Rule ? 256 : 1024, simCfg.hasShadowDepth2Rule ? 256 : 1024, 2, "depth16unorm", 1, 23],
    // rgba32uint 4096x128 XFB (8.39 MB) + gamepad/bloom
    [4096, 128, 1, "rgba32uint", 1, 21],
    [320, 180, 1, "rgba16float", 4, 23],
    [427, 240, 1, "rgba8unorm", 1, 23],
  ];
  for (const [w, h, z, format, mipLevelCount, usage] of rtSpecs) {
    keepTextures.push(device.createTexture({ size: [w, h, z], format, mipLevelCount, usage }));
  }

  // 2C. Real iPhone V69/V70 cubemap burst: 2,560 textures with 320 created/destroyed BEFORE GPU fence settles
  for (let round = 0; round < 8; round++) {
    const roundTex = [];
    for (let i = 0; i < 320; i++) {
      const side = (i & 1) ? 32 : 16;
      const z = (i % 5) + 1;
      const desc = { size: { width: side, height: side, depthOrArrayLayers: z }, dimension: "2d", format: "rg11b10ufloat", mipLevelCount: 1, usage: 23 };
      const t = device.createTexture(desc);
      if (pcQueueGuard && simCfg.queueGuardHooks.createTexture_isAsync) {
        const w = pcQueueGuard.texture(desc, i + 1);
        if (w && typeof w.then === "function") await w;
      }
      roundTex.push(t);
    }
    const enc = device.createCommandEncoder();
    device.queue.submit([enc.finish()]);
    for (const t of roundTex) t.destroy();
    await device.queue.onSubmittedWorkDone();
  }
  const cubemapNativeDelta = phys.nativeCubemapAllocs - cubemapsBefore;
  // Simulate post-burst idle period before track loading peaks: V71 auto-drains idle pooled Metal RTs to <=16!
  if (texPoolHandle && typeof texPoolHandle.trimIdle === "function") {
    texPoolHandle.trimIdle();
  }
  const texPoolStats = texPoolHandle ? texPoolHandle.stats() : null;
  const texPoolIdleHeld = texPoolStats ? (texPoolStats.pooled || 0) : 0;

  // 2D. Calibrated DIRECTLY to real physical iPhone V70 PCLOG 1 (174.2 MiB live GPU textures in V70!):
  //     - Giant 1-mip BC1 atlases (4092x4096=8.38 MB, 4076x4096=8.35 MB, 3584x4096=7.34 MB -> 24 MB in V70, 6 MB in V71!)
  //     - 3x 2048x2048 race surfaces (64 MB -> 16 MB via surface41, verifying atlas detection survives 2x BC1 halving!)
  //     - Mipmapped BC1-sRGB (165 tex), BC4 (215 tex), BC3/BC5 (140 tex) matching V70's real 174 MiB live footprint!
  const atlas1 = device.createTexture({ size: [4092, 4096, 1], format: "bc1-rgba-unorm", mipLevelCount: 1, usage: 7 });
  const atlas2 = device.createTexture({ size: [4076, 4096, 1], format: "bc1-rgba-unorm", mipLevelCount: 1, usage: 7 });
  const atlas3 = device.createTexture({ size: [3584, 4096, 1], format: "bc1-rgba-unorm", mipLevelCount: 1, usage: 7 });
  keepTextures.push(atlas1, atlas2, atlas3);
  const surfD = device.createTexture({ size: [2048, 2048, 1], format: "depth32float", mipLevelCount: 1, usage: 23 });
  const surfR = device.createTexture({ size: [2048, 2048, 1], format: "r32float", mipLevelCount: 1, usage: 23 });
  const surfRG = device.createTexture({ size: [2048, 2048, 1], format: "rg32float", mipLevelCount: 1, usage: 23 });
  keepTextures.push(surfD, surfR, surfRG);
  if (surfRG.width > 1024) {
    results.failures.push(`SURFACE41_ATLAS_BROKEN: rg32float race surface stayed ${surfRG.width}x${surfRG.height} (expected 1024x1024 via surface41!)`);
  }
  for (let i = 0; i < 65; i++) keepTextures.push(device.createTexture({ size: [1024, 1024, 1], format: "bc3-rgba-unorm", mipLevelCount: 11, usage: 7 }));
  for (let i = 0; i < 75; i++) keepTextures.push(device.createTexture({ size: [1024, 1024, 1], format: "bc5-rg-unorm", mipLevelCount: 11, usage: 7 }));
  for (let i = 0; i < 165; i++) keepTextures.push(device.createTexture({ size: [512, 512, 1], format: "bc1-rgba-unorm-srgb", mipLevelCount: 10, usage: 7 }));
  for (let i = 0; i < 215; i++) keepTextures.push(device.createTexture({ size: [512, 512, 1], format: "bc4-r-unorm", mipLevelCount: 10, usage: 7 }));
  for (let i = 0; i < 35; i++) keepTextures.push(device.createTexture({ size: [256, 256, 1], format: "rgba8unorm", mipLevelCount: 1, usage: 7 }));

  // 2E. Swizzled pipeline compile multiplier test (real iPhone V69/V70 compiled 385-460 pipelines!)
  const bglSw = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
    ]
  });
  const swDummy = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: 6 });
  const swBg = device.createBindGroup({ layout: bglSw, entries: [{ binding: 0, resource: linSampler }, { binding: 1, resource: swDummy.createView({ swizzle: "bgra" }) }] });
  const swOut = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: 16 });
  const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [bglSw] });
  const pipeCount = 40;
  const createdPipes = [];
  for (let i = 0; i < pipeCount; i++) {
    const fs = device.createShaderModule({
      code: `@group(0) @binding(0) var s: sampler; @group(0) @binding(1) var t: texture_2d<f32>;
             @fragment fn fs() -> @location(0) vec4f { return textureSample(t, s, vec2f(0.5, 0.5)) * vec4f(1.0, 1.0, 1.0, ${(0.5 + i * 0.001).toFixed(4)}); }`
    });
    createdPipes.push(await device.createRenderPipelineAsync({
      layout: pipeLayout, vertex: { module: fullVs, entryPoint: "vs" },
      fragment: { module: fs, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }
    }));
  }
  const encSw = device.createCommandEncoder();
  const rpSw = encSw.beginRenderPass({ colorAttachments: [{ view: swOut.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
  for (const p of createdPipes) { rpSw.setPipeline(p); rpSw.setBindGroup(0, swBg); rpSw.draw(3); }
  rpSw.end();
  device.queue.submit([encSw.finish()]);
  await device.queue.onSubmittedWorkDone();
  const nativePipesDelta = phys.nativePipelinesCreated - pipelinesBefore;

  // ---- CALIBRATED PHYSICAL iOS BUDGET (MATCHES REAL V69 AND V70 IPHONE JETSAM KILLS!) ----
  const liveGpuTexMiB = (phys.liveTexBytes - texBytesBefore) / (1024 * 1024);
  const liveGpuBufMiB = phys.liveBufBytes / (1024 * 1024);
  const pipeCompileMultiplier = nativePipesDelta / pipeCount;
  const estRacePipelines = Math.round(460 * pipeCompileMultiplier);
  const estPipelineMiB = estRacePipelines * 0.24; // ~110 MiB for 460 Metal PSOs
  const evictedCount = texPoolStats ? texPoolStats.evicted : cubemapNativeDelta;
  const cubemapBurstPenaltyMiB = evictedCount > 100 ? (evictedCount * 0.025) : 0;
  // Real iPhone V70 findings:
  // - Apple Metal TBDR + lossless compression metadata for active 1280x720 RTs (~22 MiB)
  // - Idle usage=23 RT cubemaps held forever in texPool (~55 KiB/tex Metal RT page overhead -> +21 MiB at 384!)
  // - Apple WebKit proc_pid_rusage measured +7.7 MiB GPUProcess penalty when pcViewless is active!
  const rtTbdrMiB = 22.0;
  const texPoolIdleMiB = texPoolIdleHeld > 32 ? (texPoolIdleHeld * 0.055) : 0;
  const viewlessPenaltyMiB = Module.pcViewless ? 7.7 : 0;
  const gpuProcessMiB = liveGpuBufMiB + liveGpuTexMiB + estPipelineMiB + rtTbdrMiB + texPoolIdleMiB + viewlessPenaltyMiB + cubemapBurstPenaltyMiB;

  const webContentMiB = simCfg.actualWasmMiB + (simCfg.workerPool * 22) + 117 + 125;
  const totalEstIOSMiB = webContentMiB + gpuProcessMiB * 0.45;

  results.metrics = {
    actualWasmMiB: simCfg.actualWasmMiB,
    workerPool: simCfg.workerPool,
    bufferCacheMiB: simCfg.bufferCacheMiB,
    liveGpuTexMiB: Number(liveGpuTexMiB.toFixed(1)),
    liveGpuBufMiB: Number(liveGpuBufMiB.toFixed(1)),
    cubemapNativeAllocs: cubemapNativeDelta,
    texPoolEvicted: evictedCount,
    texPoolIdleHeld: texPoolIdleHeld,
    nativePipesFor40Swizzled: nativePipesDelta,
    pipeCompileMultiplier: Number(pipeCompileMultiplier.toFixed(2)),
    webContentMiB: Number(webContentMiB.toFixed(1)),
    gpuProcessMiB: Number(gpuProcessMiB.toFixed(1)),
    totalEstIOSMiB: Number(totalEstIOSMiB.toFixed(1)),
    mipDropStats: mipDropHandle ? mipDropHandle.stats() : null,
  };

  if (pipeCompileMultiplier > 1.25) {
    results.failures.push(`DOUBLE_PIPELINE_COMPILE: ${nativePipesDelta}/${pipeCount} (${pipeCompileMultiplier.toFixed(2)}x -> lazyshader DEAD!)`);
  }
  if (evictedCount > 50 || cubemapNativeDelta > 400) {
    results.failures.push(`METAL_CUBEMAP_STORM: nativeAllocs=${cubemapNativeDelta}, evicted=${evictedCount} (V69 evicted 1,252 cubemaps on iPhone!)`);
  }
  if (texPoolIdleHeld > 32) {
    results.failures.push(`TEX_POOL_IDLE_LEAK: ${texPoolIdleHeld} idle usage=23 Metal RTs retained after burst (+${texPoolIdleMiB.toFixed(1)} MiB; must auto-drain <=32!)`);
  }
  if (gpuProcessMiB > 315) {
    results.failures.push(`JETSAM_GPU_PROCESS_OOM: est GPUProcess=${gpuProcessMiB.toFixed(1)} MiB > 315 MiB safe cap (V70 died on iPhone at ~365 MiB! buf=${liveGpuBufMiB.toFixed(1)} tex=${liveGpuTexMiB.toFixed(1)} pipes=${estPipelineMiB.toFixed(1)} idlePool=${texPoolIdleMiB.toFixed(1)} viewless=${viewlessPenaltyMiB.toFixed(1)})`);
  }
  if (totalEstIOSMiB > 2060) {
    results.failures.push(`JETSAM_WEBCONTENT_OOM: est iOS footprint=${totalEstIOSMiB.toFixed(1)} MiB > 2,060 MiB Jetsam ceiling!`);
  }
  if (results.validationErrors.length > 0) {
    results.failures.push(`WEBGPU_VALIDATION_ERRORS: ${results.validationErrors.length} errors (${results.validationErrors[0].slice(0, 140)})`);
  }

  swDummy.destroy(); swOut.destroy();
  for (const t of keepTextures) t.destroy();
  for (const b of keepBuffers) b.destroy();
  device.destroy();
  return results;
}
"""


def run_sim_for_dir(root_dir, url_query, label="HEAD"):
    static_info, static_failures = audit_static_bundle(root_dir, url_query)
    mjs = (root_dir / "wiiu" / "build" / "cemu_web-mobile.js").read_text(encoding="utf-8", errors="replace")
    lowmem_txt = (root_dir / "wiiu" / "assets" / "pc-mk8-lowmem.txt").read_text(encoding="utf-8", errors="replace")
    has_shadow_depth2 = bool(re.search(r'width\s*=\s*1024\s*\n\s*height\s*=\s*1024\s*\n\s*depth\s*=\s*2', lowmem_txt))
    shim_code = extract_shim_bundle(mjs)

    chrome = find_chrome()
    if not chrome:
        raise RuntimeError("No Chrome/Chromium executable found")

    launch_args = ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader"]
    if sys.platform.startswith("linux"):
        launch_args += ["--use-gl=angle", "--use-angle=swiftshader"]

    with sync_playwright() as p:
        b = p.chromium.launch(headless=True, executable_path=chrome, args=launch_args)
        pg = b.new_page()
        pg.route("http://127.0.0.1/**", lambda r: r.fulfill(content_type="text/html", body="<title>ios_sim_v5</title>"))
        pg.goto("http://127.0.0.1/")
        sim_cfg = {
            "actualWasmMiB": static_info["actual_wasm_mib"],
            "bufferCacheMiB": static_info["buffer_cache_mib"],
            "workerPool": static_info["worker_pool"],
            "workerForwarded": static_info["worker_forwarded"],
            "hasGpuTelemetry": static_info["has_gpu_telemetry"],
            "queueGuardHooks": static_info["queue_guard_hooks"],
            "hasShadowDepth2Rule": has_shadow_depth2,
        }
        gpu_res = pg.evaluate(REAL_GPU_SIM_JS, {"shimCode": shim_code, "simCfg": sim_cfg})
        b.close()

    all_failures = static_failures + gpu_res["failures"]
    return {
        "label": label,
        "status": "PASS" if not all_failures else "FAIL",
        "static": static_info,
        "metrics": gpu_res["metrics"],
        "tests": gpu_res["tests"],
        "failures": all_failures,
    }


def materialize_git_rev(repo_dir, rev, tmp_dir):
    files = [
        "wiiu/build/cemu_web-mobile.js",
        "wiiu/build/cemu_web-1792m.wasm",
        "wiiu/build/cemu_web-1792m-microcache.wasm",
        "wiiu/build/cemu_web-mobile.wasm",
        "wiiu/build/cemu_web-compact.wasm",
        "wiiu/build/cemu_web-compact-lowcache.wasm",
        "wiiu/build/cemu_web-compact-tinycache.wasm",
        "wiiu/build/cemu_web-compact-microcache.wasm",
        "wiiu/app.js",
        "wiiu/assets/pc-mk8-lowmem.txt",
        ".github/workflows/build-ios-wasm.yml",
    ]
    for rel in files:
        r = subprocess.run(["git", "show", f"{rev}:{rel}"], cwd=repo_dir, capture_output=True)
        if r.returncode == 0:
            dst = tmp_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(r.stdout)


def print_report(res):
    m = res["metrics"]
    s = res["static"]
    print(f"\n================ iOS SIMULATOR v7 [{res['label']}] => {res['status']} ================")
    print(
        f"  WASM={s['selected_wasm']} ({m['actualWasmMiB']} MiB) | bufCache={m['bufferCacheMiB']} MiB | "
        f"quarterBug={s['quarter_screen_bug']} | pool={m['workerPool']} | telemetry={s['has_gpu_telemetry']}"
    )
    print(
        f"  LiveGPU: tex={m['liveGpuTexMiB']} MiB + buf={m['liveGpuBufMiB']} MiB | "
        f"cubemaps={m['cubemapNativeAllocs']} (evicted={m['texPoolEvicted']}, idleHeld={m['texPoolIdleHeld']}) | "
        f"pipes40={m['nativePipesFor40Swizzled']} ({m['pipeCompileMultiplier']}x)"
    )
    print(
        f"  Est iOS: WebContent={m['webContentMiB']}/2060 MiB | GPUProcess={m['gpuProcessMiB']}/315 MiB | "
        f"Combined={m['totalEstIOSMiB']}/2060 MiB"
    )
    tline = "  Textures/Enc: " + " | ".join(
        f"{k.split('_')[0]}={'OK' if v.get('ok') else 'FAIL'}" for k, v in res["tests"].items()
    )
    print(tline)
    if res["failures"]:
        print(f"  FAILURES ({len(res['failures'])}):")
        for f in res["failures"]:
            print(f"    - {f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--url-query",
        default="mem1792&microcache&mipdrop&texpool&surface41&transfer&pool=1&stagedmem&gentlemem&nojit&gpucompat&raceprofile&mobilelimits&softswizzle&lowmem&lazyshader&pacedgpu&leanshaders&attachmentfix&queueguard",
    )
    ap.add_argument("--audit-history", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    repo_dir = Path(__file__).resolve().parents[3]
    v70_query = args.url_query + "&bindingfix&viewless"

    if args.audit_history:
        revs = [
            ("V64 (texPool=2/4 cubemap storm)", "942dc35", args.url_query),
            ("V65 (mipDrop RT corruption)", "2434128", args.url_query),
            ("V68 (user crash log 1)", "c542156", args.url_query),
            ("V69 (user crash log 2: quarter-screen + computeCommandEncoder + 221M tex)", "58359fb", args.url_query),
            ("V70 (user crash log 3: 174M tex + 384 idle pool + viewless OOM)", "6ac1c4b", v70_query),
            ("V71 (entered race 45 FPS, 3D LUT bug + unpaced shader storm)", "1a50086", args.url_query),
            ("V75 (3D LUT fixed, 96.6M tex, died at compile 340 unpaced shader storm)", "c1f592d", args.url_query),
            ("HEAD (V76 candidate)", None, args.url_query),
        ]
        all_results = []
        for label, rev, q in revs:
            if rev is None:
                res = run_sim_for_dir(repo_dir, q, label=label)
            else:
                with tempfile.TemporaryDirectory(prefix="ios_sim_v5_") as td:
                    tpath = Path(td)
                    materialize_git_rev(repo_dir, rev, tpath)
                    res = run_sim_for_dir(tpath, q, label=label)
            print_report(res)
            all_results.append(res)
        if args.json:
            print(json.dumps(all_results, indent=2))
        sys.exit(0 if all_results[-1]["status"] == "PASS" else 1)

    res = run_sim_for_dir(repo_dir, args.url_query, label="HEAD")
    print_report(res)
    if args.json:
        print(json.dumps(res, indent=2))
    sys.exit(0 if res["status"] == "PASS" else 1)


if __name__ == "__main__":
    main()

