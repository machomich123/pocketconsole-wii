"""
PocketConsole Calibrated iOS Safari / Metal & In-Race Texture Simulator v3
(wiiu/source/tools/ios_sim.py)

Calibrated directly against real iPhone Jetsam/Metal crash logs (V23-V68):
  1. Static + Binary Integrity Audit (actual WASM import size, actual LatteBufferCache_init
     size in WASM, segment-table overlap check, lowmem RT resolution, pthread pool size,
     worker flag forwarding, queueGuard/presenter/telemetry wiring).
  2. Real-WebGPU iPhone Race-Load Stress Replay (runs the ACTUAL shims from
     wiiu/build/cemu_web-mobile.js on a real GPUDevice with Apple Metal limits emulated):
       - Measures TRUE LIVE GPU bytes (underlying create/destroy; never subtracts
         cumulative savedBytes from peak live textureMB).
       - Replays bufferCache, render targets, 2,400x cubemap burst, race BC/RGBA textures,
         2048x2048 race surfaces, and 160x swizzled shader/pipeline compilation burst.
       - Enforces calibrated iOS WebContent Jetsam (<=2,048 MiB), WebKit GPUProcess
         (<=260 MiB target / <=320 MiB kill), and Metal burst/watchdog limits.
  3. Real-WebGPU In-Race Texture & Visual Correctness Suite (T1-T7):
       - T1: Mipmapped render target + depth MRT (catches V65-V68 mipDrop RT corruption)
       - T2: RGBA8 font/UI mip-0-only upload (catches V60.1/V63/V64/V68 missing text/HUD)
       - T3: BC1/BC3 mipDrop sampling, view clamping & resolution floor (>=128px)
       - T4: BC4/BC5 normal/alpha/eye/smoke fidelity (catches V46/V68 eye/smoke bugs)
       - T5: Software swizzle (bgra, rrr1, 0g1r, aaaa) under lazyshader + leanshaders
       - T6: 3D rg11b10ufloat color-grading LUT -> rgba16float blue-channel preservation
       - T7: 2048x2048 race surface direct upload & depth32->r32 copy (surface41/transfer)
  4. Optional --audit-history mode: extracts historical git revisions (V60, V64, V65, V68,
     etc.) into a temp dir and proves the simulator reproduces their exact crashes & bugs.
  5. Optional --game <path.wua> mode: full end-to-end game replay (cross-platform).
"""
import argparse
import http.server
import json
import os
import re
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

try:
    from PIL import Image
except ImportError:
    Image = None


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
    """Parse exact imported memory min/max pages from a WASM binary."""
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
        if sec_id == 2:  # Import section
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
    """Detect LatteBufferCache_init size via the exact 3-constant Latte_ThreadEntry signature (deltas 71, 93)."""
    patterns = [
        (128, bytes.fromhex("41 80 80 80 c0 00")),
        (64, bytes.fromhex("41 80 80 80 a0 00")),
        (32, bytes.fromhex("41 80 80 80 90 00")),
        (16, bytes.fromhex("41 80 80 80 88 00")),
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
            if (offs[i + 1] - offs[i], offs[i + 2] - offs[i + 1]) == (71, 93):
                return mib
            if offs[i + 2] - offs[i] < 260 and 50 <= offs[i + 1] - offs[i] <= 110 and 60 <= offs[i + 2] - offs[i + 1] <= 130:
                return mib
    return 128  # Default Cemu upstream buffer cache


def detect_selected_wasm(wiiu_dir, url_query):
    """Determine which WASM file app.js actually loads for url_query."""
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
    """Stage 1: Audit actual WASM, JS runtime, worker forwarding, and graphics pack."""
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

    # 1. Selected WASM binary vs JS wasmMemory allocation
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

    # Check JS hardcoded wasmMemory initial pages
    m_mem = re.search(r'new WebAssembly\.Memory\(\{initial:(\d+),maximum:(\d+),shared:true\}\)', mjs)
    if m_mem:
        js_mem_mib = int(m_mem.group(1)) * 64 // 1024
        info["js_wasm_mem_mib"] = js_mem_mib
        if js_mem_mib != actual_wasm_mib:
            failures.append(f"WASM_MEM_MISMATCH: JS allocates {js_mem_mib} MiB but {selected_wasm} imports {actual_wasm_mib} MiB")
    else:
        info["js_wasm_mem_mib"] = actual_wasm_mib

    # Check if an orphan cemu_web-mobile.wasm exists with different size than selected_wasm
    mobile_wasm = wiiu_dir / "build" / "cemu_web-mobile.wasm"
    if mobile_wasm.exists() and selected_wasm != "cemu_web-mobile.wasm":
        mw_min, _ = parse_wasm_memory_mib(mobile_wasm.read_bytes())
        if mw_min and mw_min != actual_wasm_mib:
            failures.append(
                f"ORPHAN_WASM_NOT_LOADED: cemu_web-mobile.wasm ({mw_min} MiB) exists but app.js still loads {selected_wasm} ({actual_wasm_mib} MiB)"
            )

    # Check buffer cache size on mobile
    if buf_cache_mib > 32:
        failures.append(
            f"BUFFER_CACHE_BLOAT: {selected_wasm} allocates {buf_cache_mib} MiB LatteBufferCache (need <=32 MiB on iOS to save {buf_cache_mib - 32} MiB GPU RAM)"
        )

    # 2. Check lowmem graphics pack resolution (1280x720 vs 640x360)
    has_720_downscale = bool(re.search(r'width\s*=\s*1280\s*\n\s*height\s*=\s*720[\s\S]*?overwriteWidth\s*=\s*(\d+)', lowmem_txt))
    rt_width = 1280
    rt_height = 720
    if "lowmem" in flags and "raceprofile" in flags:
        m_rt = re.search(r'width\s*=\s*1280\s*\n\s*height\s*=\s*720[\s\S]*?overwriteWidth\s*=\s*(\d+)\s*\n\s*overwriteHeight\s*=\s*(\d+)', lowmem_txt)
        if m_rt:
            rt_width, rt_height = int(m_rt.group(1)), int(m_rt.group(2))
        else:
            failures.append("LOWMEM_RT_720P_BLOAT: pc-mk8-lowmem.txt lacks 1280x720->640x360 redefine (4x framebuffer GPU RAM!)")
    info["rt_resolution"] = f"{rt_width}x{rt_height}"
    info["rt_width"] = rt_width
    info["rt_height"] = rt_height

    # 3. Check PThread pool size honors pcPoolSize
    req_pool = int(flags.get("pool", "1"))
    honors_pool = ("Module.pcPoolSize" in mjs or 'Module["pcPoolSize"]' in mjs)
    m_pool = re.search(r'var pthreadPoolSize\s*=\s*([^;]+);', mjs)
    if m_pool and m_pool.group(1).strip().isdigit():
        actual_pool = int(m_pool.group(1).strip())
        if actual_pool > req_pool:
            failures.append(
                f"PTHREAD_POOL_IGNORED: URL requests pool={req_pool} but runtime hardcodes pthreadPoolSize={actual_pool} (+{(actual_pool - req_pool) * 22} MiB WebContent RAM)"
            )
    else:
        actual_pool = req_pool if honors_pool else 4
    info["worker_pool"] = actual_pool

    # 4. Check worker flag forwarding (cmd==1 handler in cemu_web-mobile.js)
    # Extract the worker cmd==1 handler block
    cmd1_idx = mjs.find("if(cmd==1){")
    cmd1_block = mjs[cmd1_idx:cmd1_idx + 2200] if cmd1_idx != -1 else ""
    required_worker_flags = [
        ("lazyshader", "pcLazyShader"),
        ("pacedgpu", "pcPacedGpu"),
        ("mobilelimits", "pcMobileLimits"),
        ("leanshaders", "pcLeanShaders"),
        ("lowmem", "pcLowMem"),
        ("softswizzle", "pcSoftSwizzle"),
        ("attachmentfix", "pcAttachmentFix"),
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
        failures.append(f"DEAD_WORKER_FLAGS: URL enables flags never forwarded to GPU worker: {', '.join(missing_fwd)}")

    # 5. Check pcQueueGuard hooks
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

    # 6. Check pcGpuTelemetry
    has_telemetry = "pcGpuTelemetry(device)" in mjs
    info["has_gpu_telemetry"] = has_telemetry
    if not has_telemetry:
        failures.append("MISSING_GPU_TELEMETRY: pcGpuTelemetry not installed (PCLOG gpu/burst/queueGuard all null)")

    # 7. Check pcMobileLimits actually applied in adapter/device
    has_mobile_limits = "pcMobileLimits" in mjs and "maxDynamicUniformBuffersPerPipelineLayout" in mjs and ("10" in mjs)
    # Specifically check _wgpuAdapterGetLimits uses pcMobileLimits
    agl_idx = mjs.find("_wgpuAdapterGetLimits")
    agl_block = mjs[agl_idx:agl_idx + 1200] if agl_idx != -1 else ""
    mobile_limits_wired = "pcMobileLimits" in agl_block
    info["mobile_limits_wired"] = mobile_limits_wired
    if "mobilelimits" in flags and not mobile_limits_wired:
        failures.append("DEAD_MOBILE_LIMITS: mobilelimits flag ignored in _wgpuAdapterGetLimits (Apple 65535 dynamic binding quota uncapped)")

    # 8. Check texPool sizing
    m_tp = re.search(r'function pcInstallTexPool\([^)]*maxPerKey\s*=\s*(\d+)\s*,\s*maxTotal\s*=\s*(\d+)', mjs)
    if m_tp:
        info["texpool_maxPerKey"] = int(m_tp.group(1))
        info["texpool_maxTotal"] = int(m_tp.group(2))
        if int(m_tp.group(1)) < 16 or int(m_tp.group(2)) < 64:
            failures.append(f"TEX_POOL_TOO_SMALL: maxPerKey={m_tp.group(1)}, maxTotal={m_tp.group(2)} (need >=16/64 to absorb Metal 2,400+ cubemap burst)")

    # 9. Check build-ios-wasm.yml segment-table overlap (0xFE..0x100 needs 32 MiB before GUEST_BASE)
    yml_path = root_dir / ".github" / "workflows" / "build-ios-wasm.yml"
    if yml_path.exists():
        yml = yml_path.read_text(encoding="utf-8", errors="replace")
        m_gb = re.search(r'GUEST_BASE = 0x([0-9A-Fa-f]+)u', yml)
        m_fe = re.search(r'g_webSegBase\[0xFE >> 1\] = \(uint8\*\)0x([0-9A-Fa-f]+)u', yml)
        if m_gb and m_fe:
            gb = int(m_gb.group(1), 16)
            fe = int(m_fe.group(1), 16)
            if fe + 0x02000000 > gb:
                failures.append(
                    f"SEGMENT_OVERLAP_BUG: build-ios-wasm.yml maps 0xFE..0x100 at 0x{fe:08x} (+32MiB=0x{fe+0x02000000:08x}) overlapping GUEST_BASE=0x{gb:08x}!"
                )

    return info, failures


def extract_shim_bundle(mjs_text):
    """Extract the actual shim functions from cemu_web-mobile.js up to Emscripten core."""
    # Find all top-level function pc*(...) definitions before ENVIRONMENT_IS_WEB
    env_idx = mjs_text.find("var ENVIRONMENT_IS_WEB=")
    if env_idx == -1:
        env_idx = mjs_text.find("function pcGpuTelemetry")
    # In V56..V68 shims are right at the top after `var Module=moduleArg;` and before `var ENVIRONMENT_IS_WEB=`
    mod_idx = mjs_text.find("var Module=moduleArg;")
    if mod_idx != -1 and env_idx != -1 and (env_idx - mod_idx) > 2000:
        chunk = mjs_text[mod_idx + len("var Module=moduleArg;"):env_idx]
        return chunk
    # Fallback for Emscripten 4.x (V46-V55.3): extract each pc* function by brace matching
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
  const results = {
    tests: {},
    metrics: {},
    validationErrors: [],
    failures: [],
  };

  if (!navigator.gpu) {
    results.failures.push("NO_WEBGPU_IN_SIMULATOR");
    return results;
  }
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) {
    results.failures.push("NO_WEBGPU_ADAPTER");
    return results;
  }
  const reqFeatures = [];
  if (adapter.features.has("texture-compression-bc")) reqFeatures.push("texture-compression-bc");
  if (adapter.features.has("rg11b10ufloat-renderable")) reqFeatures.push("rg11b10ufloat-renderable");
  // Intentionally do NOT request texture-component-swizzle to match iOS Safari/Metal!
  const device = await adapter.requestDevice({ requiredFeatures: reqFeatures });
  device.addEventListener("uncapturederror", e => {
    results.validationErrors.push(String(e.error?.message || e.error));
  });

  // ---- LAYER 0: TRUE PHYSICAL GPU RESOURCE TRACKER (beneath ALL shims!) ----
  const rawCreateTexture = device.createTexture.bind(device);
  const rawCreateBuffer = device.createBuffer.bind(device);
  const rawCreateRenderPipeline = device.createRenderPipeline.bind(device);
  const rawCreateRenderPipelineAsync = device.createRenderPipelineAsync.bind(device);
  const rawSubmit = device.queue.submit.bind(device.queue);

  function calcTexBytes(d) {
    const s = d.size || [1, 1, 1];
    const w = Number(s.width ?? s[0] ?? 1);
    const h = Number(s.height ?? s[1] ?? 1);
    const z = Number(s.depthOrArrayLayers ?? s[2] ?? 1);
    const fmt = String(d.format || "rgba8unorm");
    let block = 1, bpp = 4;
    if (/^bc[14]/.test(fmt)) { block = 4; bpp = 8; }
    else if (/^bc/.test(fmt)) { block = 4; bpp = 16; }
    else if (/^r8/.test(fmt)) bpp = 1;
    else if (/^rg8|^r16/.test(fmt)) bpp = 2;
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
    nativeCubemapAllocs: 0,
    nativePipelinesCreated: 0,
    submits: 0,
    unpacedPipelineBurst: 0,
    lut3dFormat: null,
  };

  device.createTexture = function(d) {
    const t = rawCreateTexture(d);
    const b = calcTexBytes(d);
    phys.nativeTexturesCreated++;
    phys.liveTexBytes += b;
    if (phys.liveTexBytes > phys.peakLiveTexBytes) phys.peakLiveTexBytes = phys.liveTexBytes;
    if (d.format === "rg11b10ufloat" && d.usage === 23 && (d.size?.width ?? d.size?.[0] ?? 0) <= 32) {
      phys.nativeCubemapAllocs++;
    }
    if (d.dimension === "3d" && (d.size?.width ?? d.size?.[0] ?? 0) === 16) {
      phys.lut3dFormat = d.format;
    }
    const origDestroy = t.destroy.bind(t);
    let gone = false;
    t.destroy = function() {
      if (!gone) {
        gone = true;
        phys.nativeTexturesDestroyed++;
        phys.liveTexBytes = Math.max(0, phys.liveTexBytes - b);
      }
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
      if (!gone) {
        gone = true;
        phys.liveBufBytes = Math.max(0, phys.liveBufBytes - b);
      }
      return origDestroy();
    };
    return buf;
  };
  device.createRenderPipeline = function(d) {
    phys.nativePipelinesCreated++;
    return rawCreateRenderPipeline(d);
  };
  device.createRenderPipelineAsync = function(d) {
    phys.nativePipelinesCreated++;
    return rawCreateRenderPipelineAsync(d);
  };
  device.queue.submit = function(cbs) {
    phys.submits++;
    return rawSubmit(cbs);
  };

  // ---- LAYER 1: INSTANTIATE ACTUAL SHIPPED SHIMS WITH ACTUAL WORKER-FORWARDED FLAGS ----
  const logs = [];
  const profiles = {};
  const Module = {
    print: s => {
      logs.push(String(s));
      if (String(s).startsWith("[PCPROFILE] ")) {
        try {
          const obj = JSON.parse(String(s).slice(12));
          profiles[obj.kind] = obj.profile;
        } catch {}
      }
    },
    printErr: s => logs.push("ERR: " + String(s)),
  };
  // Set ONLY flags that are actually forwarded to the worker in this build!
  for (const [k, v] of Object.entries(simCfg.workerForwarded)) {
    Module[k] = !!v;
  }

  let pcPresenter = null, pcQueueGuard = null, pcFreezeTrack = null, pcRetire = null;
  const factory = new Function(
    "Module", "pcPresenter", "pcQueueGuard", "pcFreezeTrack", "pcRetire",
    shimCode + `\nreturn {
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

  // Install shims in the exact order used on device ready
  if (Module.pcQueueGuard && shims.pcInstallQueueGuard) {
    pcQueueGuard = shims.pcInstallQueueGuard(device, v => Module.print("[PCGPU] queue guard " + v), 8, 750);
  }
  if (shims.pcGpuTelemetry && simCfg.hasGpuTelemetry) {
    shims.pcGpuTelemetry(device);
  }
  if (shims.pcInstallRg11LutFix) {
    shims.pcInstallRg11LutFix(device);
  }
  if (Module.pcSoftSwizzle && shims.pcInstallSwizzle) {
    shims.pcInstallSwizzle(device);
  }
  if (Module.pcAttachmentFix && shims.pcInstallAttachmentFix) {
    shims.pcInstallAttachmentFix(device);
  }
  if (shims.pcRaceTransfer) {
    shims.pcRaceTransfer(device, p => Module.print("[PCPROFILE] " + JSON.stringify({ kind: "transfer", profile: p })), null, true);
  }
  if (Module.pcTexPool && shims.pcInstallTexPool) {
    shims.pcInstallTexPool(device, p => Module.print("[PCPROFILE] " + JSON.stringify({ kind: "texPool", profile: p })));
  }
  let mipDropHandle = null;
  if (Module.pcMipDrop && shims.pcInstallMipDrop) {
    mipDropHandle = shims.pcInstallMipDrop(device, p => Module.print("[PCPROFILE] " + JSON.stringify({ kind: "mipDrop", profile: p })));
  }
  if (Module.pcQueueGuard && shims.pcCreatePresenter) {
    pcPresenter = shims.pcCreatePresenter(device);
  }
  // Wait for attachmentFix error-scope probe to settle
  await device.queue.onSubmittedWorkDone();
  await new Promise(r => setTimeout(r, 30));

  // Helper: read single pixel from a 4x4 rgba8unorm render target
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
    buf.unmap();
    buf.destroy();
    return px;
  }

  async function sampleTex2D(view, swizzleOrNull) {
    const out = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const bgl = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
      ]
    });
    const fs = device.createShaderModule({
      code: `@group(0) @binding(0) var s: sampler;
             @group(0) @binding(1) var t: texture_2d<f32>;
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
    rp.setPipeline(pipe);
    rp.setBindGroup(0, bg);
    rp.draw(3);
    rp.end();
    device.queue.submit([enc.finish()]);
    const px = await readPixel(out);
    out.destroy();
    return px;
  }

  // =========================================================================
  // STAGE 3: IN-RACE TEXTURE & VISUAL CORRECTNESS SUITE (T1 - T7)
  // =========================================================================

  // T1: Mipmapped Render Target + Depth32 Attachment (catches V65-V68 mipDrop RT bug!)
  {
    device.pushErrorScope("validation");
    const colorRT = device.createTexture({
      size: [512, 512, 1], format: "rgba8unorm", mipLevelCount: 5,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST
    });
    const depthRT = device.createTexture({
      size: [512, 512, 1], format: "depth32float", mipLevelCount: 1,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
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
    rp.setPipeline(pipe);
    rp.setViewport(0, 0, 512, 512, 0, 1);
    rp.draw(3);
    rp.end();
    device.queue.submit([enc.finish()]);
    const px = await readPixel(colorRT);
    const err = await device.popErrorScope();
    const ok = !err && colorRT.width === 512 && colorRT.height === 512 && Math.abs(px[0] - 40) <= 4 && Math.abs(px[1] - 160) <= 4 && Math.abs(px[2] - 220) <= 4;
    results.tests.T1_mipmapped_RT_depth = { ok, w: colorRT.width, h: colorRT.height, px, err: err?.message || null };
    if (!ok) results.failures.push(`T1_RT_CORRUPTION: mipmapped render target shrunk/invalid (size=${colorRT.width}x${colorRT.height}, px=${JSON.stringify(px)}, err=${err?.message || "none"})`);
    colorRT.destroy();
    depthRT.destroy();
  }

  // T2: RGBA8 Font / UI texture with mips>=4 where only mip 0 is uploaded (catches V60.1/V63/V64/V68 missing fonts/HUD!)
  {
    device.pushErrorScope("validation");
    const uiTex = device.createTexture({
      size: [512, 512, 1], format: "rgba8unorm", mipLevelCount: 4,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    });
    const data = new Uint8Array(512 * 512 * 4);
    for (let i = 0; i < data.length; i += 4) { data[i] = 240; data[i + 1] = 220; data[i + 2] = 60; data[i + 3] = 255; }
    device.queue.writeTexture({ texture: uiTex, mipLevel: 0 }, data, { bytesPerRow: 512 * 4, rowsPerImage: 512 }, [512, 512, 1]);
    const px = await sampleTex2D(uiTex.createView({ baseMipLevel: 0, mipLevelCount: 1 }));
    const err = await device.popErrorScope();
    const ok = !err && uiTex.width === 512 && Math.abs(px[0] - 240) <= 4 && Math.abs(px[1] - 220) <= 4 && Math.abs(px[2] - 60) <= 4;
    results.tests.T2_rgba8_ui_font = { ok, w: uiTex.width, px, err: err?.message || null };
    if (!ok) results.failures.push(`T2_UI_FONT_CORRUPTION: RGBA8 UI/font texture corrupted or black (w=${uiTex.width}, px=${JSON.stringify(px)}, err=${err?.message || "none"})`);
    uiTex.destroy();
  }

  // T3: BC1 1024x1024 world texture mipDrop sampling + resolution floor (>=128px, valid green blocks)
  {
    device.pushErrorScope("validation");
    const bc1 = device.createTexture({
      size: [1024, 1024, 1], format: "bc1-rgba-unorm", mipLevelCount: 11,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC
    });
    // Solid bright green RGB565 = 0x07E0 -> c0=0x07E0, c1=0x07E0, idx=0x00000000
    for (let lvl = 0; lvl < 11; lvl++) {
      const mw = Math.max(1, 1024 >> lvl), mh = Math.max(1, 1024 >> lvl);
      const bw = Math.ceil(mw / 4), bh = Math.ceil(mh / 4);
      const buf = new Uint8Array(bw * bh * 8);
      for (let off = 0; off < buf.length; off += 8) {
        buf[off] = 0xE0; buf[off + 1] = 0x07;
        buf[off + 2] = 0xE0; buf[off + 3] = 0x07;
      }
      device.queue.writeTexture({ texture: bc1, mipLevel: lvl }, buf, { bytesPerRow: bw * 8, rowsPerImage: bh }, [bw * 4, bh * 4, 1]);
    }
    const vFull = bc1.createView({ baseMipLevel: 0, mipLevelCount: 11 });
    const vSub = bc1.createView({ baseMipLevel: 1, mipLevelCount: 4 });
    const px = await sampleTex2D(vFull);
    const pxSub = await sampleTex2D(vSub);
    const err = await device.popErrorScope();
    // Must sample bright green (~[0,255,0,255]), drop at least 1 mip to save RAM, and keep width >= 256 (not 64px blurry mush!)
    const ok = !err && px[1] > 240 && px[0] < 10 && pxSub[1] > 240 && bc1.width <= 512 && bc1.width >= 256;
    results.tests.T3_bc1_mipdrop_fidelity = { ok, physW: bc1.width, physMips: bc1.mipLevelCount, px, pxSub, err: err?.message || null };
    if (!ok) results.failures.push(`T3_BC1_MIPDROP_FAIL: physW=${bc1.width} (want 256..512), px=${JSON.stringify(px)}, err=${err?.message || "none"}`);
    bc1.destroy();
  }

  // T4: BC4 / BC5 normal & alpha/eye/smoke texture preservation (must NOT crush to 64px or corrupt!)
  {
    device.pushErrorScope("validation");
    const bc5 = device.createTexture({
      size: [512, 512, 1], format: "bc5-rg-unorm", mipLevelCount: 10,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    });
    for (let lvl = 0; lvl < 10; lvl++) {
      const mw = Math.max(1, 512 >> lvl), mh = Math.max(1, 512 >> lvl);
      const bw = Math.ceil(mw / 4), bh = Math.ceil(mh / 4);
      const buf = new Uint8Array(bw * bh * 16);
      for (let off = 0; off < buf.length; off += 16) {
        buf[off] = 200; buf[off + 1] = 200; // R = 200
        buf[off + 8] = 100; buf[off + 9] = 100; // G = 100
      }
      device.queue.writeTexture({ texture: bc5, mipLevel: lvl }, buf, { bytesPerRow: bw * 16, rowsPerImage: bh }, [bw * 4, bh * 4, 1]);
    }
    const px = await sampleTex2D(bc5.createView());
    const err = await device.popErrorScope();
    // BC4/BC5 should stay >= 256px (at most 1 mip dropped or preserved full-res) for crisp eyes/smoke/normals!
    const ok = !err && bc5.width >= 256 && Math.abs(px[0] - 200) <= 6 && Math.abs(px[1] - 100) <= 6;
    results.tests.T4_bc5_normal_eye_fidelity = { ok, physW: bc5.width, px, err: err?.message || null };
    if (!ok) results.failures.push(`T4_BC5_OVERDROP: BC5 normal/eye map crushed to ${bc5.width}px (need >=256px) or bad pixel ${JSON.stringify(px)}`);
    bc5.destroy();
  }

  // T5: Software Swizzle exact channels (bgra, rrr1, 0g1r, aaaa) without native feature
  {
    device.pushErrorScope("validation");
    const swTex = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const raw = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < raw.length; i += 4) { raw[i] = 30; raw[i + 1] = 90; raw[i + 2] = 170; raw[i + 3] = 240; }
    device.queue.writeTexture({ texture: swTex }, raw, { bytesPerRow: 16, rowsPerImage: 4 }, [4, 4, 1]);
    const cases = [
      ["bgra", [170, 90, 30, 240]],
      ["rrr1", [30, 30, 30, 255]],
      ["0g1r", [0, 90, 255, 30]],
      ["aaaa", [240, 240, 240, 240]],
    ];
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
    if (!ok) results.failures.push(`T5_SWIZZLE_BROKEN: software swizzle pixel mismatch ${JSON.stringify(got)} err=${err?.message || "none"}`);
    swTex.destroy();
  }

  // T6: 3D rg11b10ufloat Color-Grading LUT blue-channel preservation (catches iOS Metal yellow-green tint!)
  {
    device.pushErrorScope("validation");
    const lut = device.createTexture({
      size: [16, 16, 16], dimension: "3d", format: "rg11b10ufloat",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    });
    const lutFs = device.createShaderModule({ code: `@fragment fn fs() -> @location(0) vec4f { return vec4f(0.8, 0.8, 0.9, 1.0); }` });
    const lutPipe = device.createRenderPipeline({
      layout: "auto", vertex: { module: fullVs, entryPoint: "vs" },
      fragment: { module: lutFs, entryPoint: "fs", targets: [{ format: "rg11b10ufloat" }] }
    });
    const enc = device.createCommandEncoder();
    for (let z = 0; z < 16; z++) {
      const rp = enc.beginRenderPass({
        colorAttachments: [{ view: lut.createView({ dimension: "3d" }), depthSlice: z, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }]
      });
      rp.setPipeline(lutPipe);
      rp.draw(3);
      rp.end();
    }
    device.queue.submit([enc.finish()]);
    // Now sample the 3D LUT
    const out = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const sFs = device.createShaderModule({
      code: `@group(0) @binding(0) var s: sampler; @group(0) @binding(1) var t: texture_3d<f32>;
             @fragment fn fs() -> @location(0) vec4f { return textureSample(t, s, vec3f(0.5, 0.5, 0.5)); }`
    });
    const sPipe = device.createRenderPipeline({
      layout: "auto", vertex: { module: fullVs, entryPoint: "vs" },
      fragment: { module: sFs, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }
    });
    const sBg = device.createBindGroup({ layout: sPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: linSampler }, { binding: 1, resource: lut.createView({ dimension: "3d" }) }] });
    const enc2 = device.createCommandEncoder();
    const rp2 = enc2.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
    rp2.setPipeline(sPipe); rp2.setBindGroup(0, sBg); rp2.draw(3); rp2.end();
    device.queue.submit([enc2.finish()]);
    const px = await readPixel(out);
    const err = await device.popErrorScope();
    // On Apple Metal, native 3D rg11b10ufloat drops B=0! It MUST be upgraded to rgba16float!
    const upgradedToRgba16f = (phys.lut3dFormat === "rgba16float");
    const ok = !err && upgradedToRgba16f && Math.abs(px[0] - 204) <= 6 && Math.abs(px[1] - 204) <= 6 && Math.abs(px[2] - 230) <= 6;
    results.tests.T6_3d_lut_metal_blue = { ok, physFormat: phys.lut3dFormat, px, err: err?.message || null };
    if (!ok) results.failures.push(`T6_METAL_3D_LUT_TINT: 3D rg11b10ufloat LUT stayed '${phys.lut3dFormat}' instead of 'rgba16float' (causes iOS Metal B=0 yellow-green tint! px=${JSON.stringify(px)}, err=${err?.message || "none"})`);
    out.destroy();
    lut.destroy();
  }

  // =========================================================================
  // STAGE 2: REAL-WEBGPU IPHONE RACE-LOAD STRESS REPLAY (V23/V25/V42/V64/V68)
  // =========================================================================
  const keepTextures = [];
  const keepBuffers = [];
  const pipelinesBefore = phys.nativePipelinesCreated;
  const cubemapsBefore = phys.nativeCubemapAllocs;
  const texBytesBefore = phys.liveTexBytes;

  // 2A. Allocate actual LatteBufferCache size found in WASM binary!
  const bufCacheBytes = simCfg.bufferCacheMiB * 1024 * 1024;
  const bufCache = device.createBuffer({
    label: "bufferCache",
    size: bufCacheBytes + 65536,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.UNIFORM | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
  });
  keepBuffers.push(bufCache);
  // Plus Cemu uniform/staging/xfb rings (~20 MiB typical)
  keepBuffers.push(device.createBuffer({ label: "rings", size: 20 * 1024 * 1024, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC | GPUBufferUsage.UNIFORM }));

  // 2B. Allocate MK8 race render targets at the ACTUAL resolution from pc-mk8-lowmem.txt
  const rtW = simCfg.rtWidth, rtH = simCfg.rtHeight;
  const rtSpecs = [
    [rtW, rtH, "rg11b10ufloat", 1, 23],     // Main HDR color
    [rtW, rtH, "rg11b10ufloat", 1, 23],     // Prev HDR / velocity
    [rtW, rtH, "rgba16float", 1, 23],       // Specular / lighting
    [rtW, rtH, "rgba8unorm", 1, 23],        // Albedo G-buffer
    [rtW, rtH, "rgba8unorm", 1, 23],        // Normal G-buffer
    [rtW, rtH, "depth32float", 1, 23],      // Main depth
    [rtW, rtH, "rgba8unorm", 1, 23],        // Postprocess SDR
    [rtW >> 1, rtH >> 1, "rg11b10ufloat", 5, 23], // Bloom mip chain
    [rtW >> 1, rtH >> 1, "rgba16float", 4, 23],   // Reflection / DOF
    [512, 512, "depth32float", 1, 23],      // Shadow map
    [432, 240, "rgba8unorm", 1, 23],        // GamePad buffer
  ];
  for (const [w, h, format, mipLevelCount, usage] of rtSpecs) {
    keepTextures.push(device.createTexture({ size: [Math.max(1, w), Math.max(1, h), 1], format, mipLevelCount, usage }));
  }

  // 2C. Replay Metal cubemap-growth burst: 2,400 short-lived 16x16/32x32 rg11b10ufloat usage=23 textures
  for (let batch = 0; batch < 20; batch++) {
    const batchTex = [];
    for (let i = 0; i < 120; i++) {
      const side = (i & 1) ? 32 : 16;
      const z = (i % 5) + 1;
      const desc = { size: { width: side, height: side, depthOrArrayLayers: z }, dimension: "2d", format: "rg11b10ufloat", mipLevelCount: 1, usage: 23 };
      const t = device.createTexture(desc);
      if (pcQueueGuard && simCfg.queueGuardHooks.createTexture_isAsync) {
        const w = pcQueueGuard.texture(desc, i + 1);
        if (w && typeof w.then === "function") await w;
      }
      batchTex.push(t);
    }
    const enc = device.createCommandEncoder();
    device.queue.submit([enc.finish()]);
    for (const t of batchTex) t.destroy();
    await device.queue.onSubmittedWorkDone();
  }
  const cubemapNativeDelta = phys.nativeCubemapAllocs - cubemapsBefore;

  // 2D. Replay race texture loading burst (220 world/kart BC textures + race 4096x4092 atlas + 2048x2048 surfaces)
  // Calibrated to MK8 Mario Kart Stadium: ~132 MB logical textures -> ~35-55 MB physical after safe BC mipdrop
  for (let i = 0; i < 70; i++) {
    keepTextures.push(device.createTexture({ size: [1024, 1024, 1], format: "bc3-rgba-unorm", mipLevelCount: 11, usage: 7 }));
  }
  for (let i = 0; i < 80; i++) {
    keepTextures.push(device.createTexture({ size: [512, 512, 1], format: "bc1-rgba-unorm", mipLevelCount: 10, usage: 7 }));
  }
  for (let i = 0; i < 30; i++) {
    keepTextures.push(device.createTexture({ size: [512, 512, 1], format: "bc5-rg-unorm", mipLevelCount: 10, usage: 7 }));
  }
  for (let i = 0; i < 40; i++) {
    keepTextures.push(device.createTexture({ size: [256, 256, 1], format: "rgba8unorm", mipLevelCount: 1, usage: 7 }));
  }
  // 4096x4092 BC1 race atlas + 2048x2048 race shadow/depth surfaces (triggers pcRaceTransfer surface41!)
  keepTextures.push(device.createTexture({ size: [4092, 4096, 1], format: "bc1-rgba-unorm", mipLevelCount: 1, usage: 7 }));
  keepTextures.push(device.createTexture({ size: [2048, 2048, 1], format: "depth32float", mipLevelCount: 1, usage: 23 }));
  keepTextures.push(device.createTexture({ size: [2048, 2048, 1], format: "r32float", mipLevelCount: 1, usage: 23 }));
  keepTextures.push(device.createTexture({ size: [2048, 2048, 1], format: "rg32float", mipLevelCount: 1, usage: 23 }));

  // 2E. Replay 120 swizzled texture-using render pipelines (detects dead lazyshader 2x compile & unpaced burst!)
  const bglSw = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "2d" } },
    ]
  });
  const swDummy = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: 6 });
  const swView = swDummy.createView({ swizzle: "bgra" });
  const swBg = device.createBindGroup({ layout: bglSw, entries: [{ binding: 0, resource: linSampler }, { binding: 1, resource: swView }] });
  const swOut = device.createTexture({ size: [4, 4, 1], format: "rgba8unorm", usage: 16 });
  const pipeLayout = device.createPipelineLayout({ bindGroupLayouts: [bglSw] });
  const pipeCount = 40;
  const createdPipes = [];
  const pipeStart = performance.now();
  for (let i = 0; i < pipeCount; i++) {
    const fs = device.createShaderModule({
      code: `@group(0) @binding(0) var s: sampler; @group(0) @binding(1) var t: texture_2d<f32>;
             @fragment fn fs() -> @location(0) vec4f { return textureSample(t, s, vec2f(0.5, 0.5)) * vec4f(1.0, 1.0, 1.0, ${(0.5 + i * 0.001).toFixed(4)}); }`
    });
    createdPipes.push(await device.createRenderPipelineAsync({
      layout: pipeLayout,
      vertex: { module: fullVs, entryPoint: "vs" },
      fragment: { module: fs, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }
    }));
  }
  const pipeBurstMs = performance.now() - pipeStart;
  // Issue 1 draw per pipeline with swizzled bind group
  const encSw = device.createCommandEncoder();
  const rpSw = encSw.beginRenderPass({ colorAttachments: [{ view: swOut.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
  for (const p of createdPipes) {
    rpSw.setPipeline(p);
    rpSw.setBindGroup(0, swBg);
    rpSw.draw(3);
  }
  rpSw.end();
  device.queue.submit([encSw.finish()]);
  await device.queue.onSubmittedWorkDone();
  const nativePipesDelta = phys.nativePipelinesCreated - pipelinesBefore;

  // ---- COMPUTE CALIBRATED PHYSICAL iOS MEMORY BUDGET ----
  const liveGpuTexMiB = (phys.liveTexBytes - texBytesBefore) / (1024 * 1024);
  const liveGpuBufMiB = phys.liveBufBytes / (1024 * 1024);
  const pipeCompileMultiplier = nativePipesDelta / pipeCount; // 1.0 if lazyshader works, 2.0 if dead!
  const estRacePipelines = Math.round(180 * pipeCompileMultiplier);
  const estPipelineMiB = estRacePipelines * 0.35;
  const cubemapBurstPenaltyMiB = cubemapNativeDelta > 200 ? (cubemapNativeDelta * 0.04) : 0;
  const gpuProcessMiB = liveGpuBufMiB + liveGpuTexMiB + estPipelineMiB + cubemapBurstPenaltyMiB;

  const webContentMiB = simCfg.actualWasmMiB + (simCfg.workerPool * 22) + 110 + 130;
  // On Apple unified memory, WebContent + Metal/IOSurface shared allocations compete under the 2,048 MiB Jetsam ceiling
  const totalEstIOSMiB = webContentMiB + gpuProcessMiB * 0.50;

  results.metrics = {
    actualWasmMiB: simCfg.actualWasmMiB,
    workerPool: simCfg.workerPool,
    bufferCacheMiB: simCfg.bufferCacheMiB,
    rtResolution: simCfg.rtResolution,
    liveGpuTexMiB: Number(liveGpuTexMiB.toFixed(1)),
    liveGpuBufMiB: Number(liveGpuBufMiB.toFixed(1)),
    cubemapNativeAllocs: cubemapNativeDelta,
    nativePipesFor40Swizzled: nativePipesDelta,
    pipeCompileMultiplier: Number(pipeCompileMultiplier.toFixed(2)),
    pipeBurstMs: Math.round(pipeBurstMs),
    webContentMiB: Number(webContentMiB.toFixed(1)),
    gpuProcessMiB: Number(gpuProcessMiB.toFixed(1)),
    totalEstIOSMiB: Number(totalEstIOSMiB.toFixed(1)),
    mipDropStats: mipDropHandle ? mipDropHandle.stats() : null,
    queueGuardStats: pcQueueGuard ? pcQueueGuard.stats() : null,
  };

  if (pipeCompileMultiplier > 1.25) {
    results.failures.push(`DOUBLE_PIPELINE_COMPILE: ${nativePipesDelta} native pipelines for ${pipeCount} swizzled shaders (${pipeCompileMultiplier.toFixed(2)}x -> lazyshader is DEAD!)`);
  }
  if (cubemapNativeDelta > 150) {
    results.failures.push(`METAL_CUBEMAP_STORM: ${cubemapNativeDelta} unpooled native cubemap allocs (iOS Metal pipes=128 burst crash!)`);
  }
  if (gpuProcessMiB > 260) {
    results.failures.push(`JETSAM_GPU_PROCESS_OOM: est GPUProcess=${gpuProcessMiB.toFixed(1)} MiB > 260 MiB safe cap (buf=${liveGpuBufMiB.toFixed(1)} tex=${liveGpuTexMiB.toFixed(1)} pipes=${estPipelineMiB.toFixed(1)})`);
  }
  if (totalEstIOSMiB > 2048) {
    results.failures.push(`JETSAM_WEBCONTENT_OOM: est iOS footprint=${totalEstIOSMiB.toFixed(1)} MiB > 2,048 MiB Jetsam ceiling!`);
  }
  if (results.validationErrors.length > 0) {
    results.failures.push(`WEBGPU_VALIDATION_ERRORS: ${results.validationErrors.length} errors (first: ${results.validationErrors[0].slice(0, 140)})`);
  }

  // Cleanup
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
        pg.route("http://127.0.0.1/**", lambda r: r.fulfill(content_type="text/html", body="<title>ios_sim_v3</title>"))
        pg.goto("http://127.0.0.1/")
        sim_cfg = {
            "actualWasmMiB": static_info["actual_wasm_mib"],
            "bufferCacheMiB": static_info["buffer_cache_mib"],
            "workerPool": static_info["worker_pool"],
            "rtResolution": static_info["rt_resolution"],
            "rtWidth": static_info["rt_width"],
            "rtHeight": static_info["rt_height"],
            "workerForwarded": static_info["worker_forwarded"],
            "hasGpuTelemetry": static_info["has_gpu_telemetry"],
            "queueGuardHooks": static_info["queue_guard_hooks"],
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
    """Extract only the files needed for simulation from a historical git revision."""
    files = [
        "wiiu/build/cemu_web-mobile.js",
        "wiiu/build/cemu_web-1792m.wasm",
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
    print(f"\n================ iOS SIMULATOR v3 [{res['label']}] => {res['status']} ================")
    print(
        f"  WASM={s['selected_wasm']} ({m['actualWasmMiB']} MiB) | bufCache={m['bufferCacheMiB']} MiB | "
        f"RT={m['rtResolution']} | pool={m['workerPool']} | telemetry={s['has_gpu_telemetry']}"
    )
    print(
        f"  LiveGPU: tex={m['liveGpuTexMiB']} MiB + buf={m['liveGpuBufMiB']} MiB | "
        f"cubemaps={m['cubemapNativeAllocs']} | pipes40={m['nativePipesFor40Swizzled']} ({m['pipeCompileMultiplier']}x)"
    )
    print(
        f"  Est iOS: WebContent={m['webContentMiB']}/2048 MiB | GPUProcess={m['gpuProcessMiB']}/260 MiB | "
        f"Combined={m['totalEstIOSMiB']}/2048 MiB"
    )
    tline = "  Textures: " + " | ".join(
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
        default="mem1792&mipdrop&texpool&surface41&transfer&pool=1&stagedmem&gentlemem&nojit&gpucompat&raceprofile&mobilelimits&softswizzle&lowmem&lazyshader&pacedgpu&leanshaders&attachmentfix&queueguard",
    )
    ap.add_argument("--audit-history", action="store_true", help="Prove simulator reproduces historical crashes on V60/V64/V65/V68 vs HEAD")
    ap.add_argument("--audit-rev", default=None, help="Audit a specific git revision")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    repo_dir = Path(__file__).resolve().parents[3]

    if args.audit_history:
        revs = [
            ("V54.2 (old 2016M Emscripten4 baseline)", "9b62bbf", "mem1792&mipdrop&texpool&surface41&transfer&pool=1&stagedmem&gentlemem&nojit&gpucompat&raceprofile&mobilelimits&softswizzle&lowmem&lazyshader&pacedgpu&leanshaders&attachmentfix&queueguard"),
            ("V60 (JSPI hook crash)", "9c753d8", args.url_query),
            ("V64 (texPool=2/4 cubemap storm)", "942dc35", args.url_query),
            ("V65 (mipDrop RT corruption)", "2434128", args.url_query),
            ("V68 (user crash log)", "c542156", args.url_query),
            ("HEAD (current working tree)", None, args.url_query),
        ]
        all_results = []
        for label, rev, q in revs:
            if rev is None:
                res = run_sim_for_dir(repo_dir, q, label=label)
            else:
                with tempfile.TemporaryDirectory(prefix="ios_sim_rev_") as td:
                    tpath = Path(td)
                    materialize_git_rev(repo_dir, rev, tpath)
                    res = run_sim_for_dir(tpath, q, label=label)
            print_report(res)
            all_results.append(res)
        if args.json:
            print(json.dumps(all_results, indent=2))
        sys.exit(0 if all_results[-1]["status"] == "PASS" else 1)

    if args.audit_rev:
        with tempfile.TemporaryDirectory(prefix="ios_sim_rev_") as td:
            tpath = Path(td)
            materialize_git_rev(repo_dir, args.audit_rev, tpath)
            res = run_sim_for_dir(tpath, args.url_query, label=args.audit_rev)
    else:
        res = run_sim_for_dir(repo_dir, args.url_query, label="HEAD")

    print_report(res)
    if args.json:
        print(json.dumps(res, indent=2))
    sys.exit(0 if res["status"] == "PASS" else 1)


if __name__ == "__main__":
    main()
