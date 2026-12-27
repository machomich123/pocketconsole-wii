"""Synchronize wiiu/build/cemu_web-mobile.js with ALL canonical wiiu/pc-*.js shims and
iOS Safari / Metal stability hooks (V69).

Eliminates manual drift between wiiu/pc-*.js and wiiu/build/cemu_web-mobile.js so every
unit test and iOS Metal protection stays 100% intact across builds.
"""
from pathlib import Path
import re
import subprocess

SHIM_FILES = [
    "pc-shader-store.js",
    "pc-presenter.js",
    "pc-retirement-queue.js",
    "pc-gpu-telemetry.js",
    "pc-3d-copy-fix.js",
    "pc-freeze-inspector.js",
    "pc-color-probe.js",
    "pc-soft-swizzle.js",
    "pc-attachment-fix.js",
    "pc-race-transfer.js",
    "pc-tex-pool.js",
    "pc-mip-drop.js",
    "pc-queue-guard.js",
]

ALL_WORKER_FLAGS = [
    ("pcCanvasPace", "!!Module.pcCanvasPace"),
    ("pcSmoothGate", "Module[\"pcSmoothGate\"]||null"),
    ("pcGrandPrixPacing", "!!Module[\"pcGrandPrixPacing\"]"),
    ("pcShaderTitle", "Module[\"pcShaderTitle\"]||null"),
    ("pcSmooth", "!!Module[\"pcSmooth\"]"),
    ("pcGpuTrace", "!!Module[\"pcGpuTrace\"]"),
    ("pcAlignmentTest", "!!Module[\"pcAlignmentTest\"]"),
    ("pcReplayProfile", "Module[\"pcReplayProfile\"]||null"),
    ("pcMobileLimits", "!!Module[\"pcMobileLimits\"]"),
    ("pcSoftSwizzle", "!!Module[\"pcSoftSwizzle\"]"),
    ("pcLowMem", "!!Module[\"pcLowMem\"]"),
    ("pcLazyShader", "!!Module[\"pcLazyShader\"]"),
    ("pcLoadPace", "!!Module[\"pcLoadPace\"]"),
    ("pcPresent30", "!!Module[\"pcPresent30\"]"),
    ("pcReusePipelines", "!!Module.pcReusePipelines"),
    ("pcIsolatedPace", "!!Module.pcIsolatedPace"),
    ("pcPacedGpu", "!!Module[\"pcPacedGpu\"]"),
    ("pcCompactShaderCache", "!!Module.pcCompactShaderCache"),
    ("pcLeanShaders", "!!Module[\"pcLeanShaders\"]"),
    ("pcShaderTrace", "!!Module[\"pcShaderTrace\"]"),
    ("pcAttachmentFix", "!!Module[\"pcAttachmentFix\"]"),
    ("pcRaceLoadSerial", "!!Module.pcRaceLoadSerial"),
    ("pcSerialCompile", "!!Module[\"pcSerialCompile\"]"),
    ("pcBindingFix", "!!Module[\"pcBindingFix\"]"),
    ("pcViewless", "!!Module[\"pcViewless\"]"),
    ("pcSurface", "!!Module.pcSurface"),
    ("pcTexPool", "!!Module.pcTexPool"),
    ("pcMipDrop", "!!Module.pcMipDrop"),
    ("pcColorProbe", "!!Module.pcColorProbe"),
    ("pcNoRg11", "!!Module.pcNoRg11"),
    ("pcTransfer", "!!Module.pcTransfer"),
    ("pcDrawProbe", "!!Module.pcDrawProbe"),
    ("pcQueueGuard", "!!Module.pcQueueGuard"),
    ("pcRetireAfterFence", "!!Module.pcRetireAfterFence"),
    ("pcFrameProbe", "Module.pcFrameProbe||null"),
    ("pcFreezeShared", "Module.pcFreezeShared||null"),
    ("pcCaptureOps", "!!Module.pcCaptureOps"),
    ("pcBurstGuard", "!!Module[\"pcBurstGuard\"]"),
]

PC_LIMIT_HELPER = """
function pcEffectiveLimit(key, val, replay, mobile) {
  let out = val;
  if (replay && replay.limits && typeof replay.limits[key] === "number") {
    out = /Alignment$/.test(key) ? Math.max(out, replay.limits[key]) : Math.min(out, replay.limits[key]);
  }
  if (mobile) {
    if (key === "maxDynamicUniformBuffersPerPipelineLayout") out = Math.min(out, 10);
    if (key === "maxDynamicStorageBuffersPerPipelineLayout") out = Math.min(out, 8);
  }
  if (key === "minUniformBufferOffsetAlignment" || key === "minStorageBufferOffsetAlignment") {
    out = Math.max(256, out || 256);
  }
  return out;
}
""".strip()

def main():
    wiiu = Path(__file__).resolve().parents[2]
    mjs_path = wiiu / "build" / "cemu_web-mobile.js"
    s = mjs_path.read_text(encoding="utf-8")

    # 0. Prepend the network tap so it covers every worker context.
    tap = (wiiu / "pc-net-tap.js").read_text(encoding="utf-8").strip()
    tap_open = "/* pc-net-tap.js */" + "\n"
    tap_close = "/* end pc-net-tap */" + "\n"
    if s.startswith(tap_open):
        end_i = s.find(tap_close)
        if end_i >= 0: s = s[end_i + len(tap_close):]
    s = tap_open + tap + "\n" + tap_close + s

    # 1. Replace everything between `var Module=moduleArg;` and `var ENVIRONMENT_IS_WEB=` with canonical shims!
    start_marker = "var Module=moduleArg;"
    end_marker = "var ENVIRONMENT_IS_WEB="
    i0 = s.index(start_marker) + len(start_marker)
    i1 = s.index(end_marker)

    parts = [
        "\nvar pcPresenter=null,pcRetire=null,pcQueueGuard=null,pcFreezeTrack=null;\n",
        PC_LIMIT_HELPER + "\n",
    ]
    for fn in SHIM_FILES:
        src = (wiiu / fn).read_text(encoding="utf-8").strip()
        parts.append(f"\n/* {fn} */\n{src}\n")
    s = s[:i0] + "".join(parts) + "\n" + s[i1:]

    # Keep the synchronous WASM ABI. Only consult the local store when ready.
    import hashlib
    naga = (wiiu/"build"/"naga_shim.wasm").read_bytes()
    assert "pc-race1-"+hashlib.sha256(naga).hexdigest()[:16] in s, "Update Naga cache namespace"
    marker = "function wgr_naga_translate(src,len,stage,isError){"
    if "function pcTranslateUncached(" not in s:
        assert s.count(marker)==1
        s=s.replace(marker,marker+"return pcTranslateShader(src,len,stage,isError)}function pcTranslateUncached(src,len,stage,isError){")
    assert s.count("function pcTranslateUncached(")==1 and marker+"return pcTranslateShader" in s

    # 2. Honor Module.pcPoolSize in PThread.initMainThread()
    s, n = re.subn(
        r'initMainThread\(\)\{var pthreadPoolSize=[^;]+;',
        'initMainThread(){var pthreadPoolSize=Module["pcPoolSize"]||4;',
        s, count=1
    )
    assert n == 1, "Failed to patch PThread.initMainThread pthreadPoolSize"

    # 3. Forward ALL Module.pc* flags from main thread -> worker (cmd:1)
    send_props = ",".join(f"{k}:{expr}" for k, expr in ALL_WORKER_FLAGS)
    s, n = re.subn(
        r'worker\.postMessage\(\{cmd:1,handlers,wasmMemory,wasmModule,pcLocalFile:[^}]+\}\)',
        f'worker.postMessage({{cmd:1,handlers,wasmMemory,wasmModule,pcLocalFile:globalThis.__pcLocalFile||null,{send_props}}})',
        s, count=1
    )
    assert n == 1, "Failed to patch worker.postMessage cmd:1"

    recv_assigns = "".join(
        f'Module["{k}"]=msgData.{k};' if "null" in expr else f'Module["{k}"]=!!msgData.{k};'
        for k, expr in ALL_WORKER_FLAGS
    )
    s, n = re.subn(
        r'if\(cmd==1\)\{if\(msgData\.pcLocalFile\)globalThis\.__pcLocalFile=msgData\.pcLocalFile;[^;]*(?:Module(?:\.\w+|\["\w+"\])=[^;]+;)+',
        f'if(cmd==1){{if(msgData.pcLocalFile)globalThis.__pcLocalFile=msgData.pcLocalFile;{recv_assigns}',
        s, count=1
    )
    assert n == 1, "Failed to patch worker cmd==1 receiver"

    # 4. Wire pcMobileLimits + 256B alignment in _wgpuAdapterGetLimits (idempotent)
    if 'pcEffectiveLimit(String(key)' not in s:
        s, n = re.subn(
            r'var _wgpuAdapterGetLimits=\(adapterPtr,limitsOutPtr\)=>\{[^}]+\};',
            (
                'var _wgpuAdapterGetLimits=(adapterPtr,limitsOutPtr)=>{'
                'var adapter=WebGPU.getJsObject(adapterPtr);'
                'var pcReplay=Module["pcReplayProfile"];'
                'var pcLimits=new Proxy(adapter.limits,{get(target,key){'
                'var v=Reflect.get(target,key,target);'
                'return typeof v==="number"?pcEffectiveLimit(String(key),v,pcReplay,!!Module["pcMobileLimits"]):v;'
                '}});'
                'if(Module["pcMobileLimits"])Module["print"]?.("[PCGPU] dynamic binding cap uniform="+pcLimits.maxDynamicUniformBuffersPerPipelineLayout+" storage="+pcLimits.maxDynamicStorageBuffersPerPipelineLayout);'
                'WebGPU.fillLimitStruct(pcLimits,limitsOutPtr);return 1};'
            ),
            s, count=1
        )
        assert n == 1, "Failed to patch _wgpuAdapterGetLimits"

    # 5. Wire ALL shims on device ready in the exact composable order (telemetry innermost -> rg11LutFix -> swizzle -> attachmentFix -> transfer -> texPool -> mipDrop outermost)
    shim_install_block = (
        'if(Module["pcQueueGuard"]&&typeof pcInstallQueueGuard==="function"){'
        'try{pcQueueGuard=pcInstallQueueGuard(device,v=>Module["print"]?.("[PCGPU] queue guard "+v),8,750);}catch(e){err("[pcShim queueguard] "+e);}}'
        'if(Module["pcFreezeShared"]&&!pcFreezeTrack&&typeof pcMakeFreezeTracker==="function"){'
        'try{pcFreezeTrack=pcMakeFreezeTracker(Module["pcFreezeShared"],(kind,profile)=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind,profile})));pcInstallFreezeTracker(device,pcFreezeTrack,!!Module["pcCaptureOps"]);}catch(e){err("[pcShim freeze] "+e);}}'
        'try{if(typeof pcGpuTelemetry==="function")pcGpuTelemetry(device);}catch(e){err("[pcShim telemetry] "+e);}'
        'try{if(typeof pcInstall3DCopyFix==="function")pcInstall3DCopyFix(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"copy3dFix",profile:p})));}catch(e){err("[pcShim copy3dfix] "+e);}'
        'try{if(Module["pcSoftSwizzle"]&&typeof pcInstallSwizzle==="function")pcInstallSwizzle(device);}catch(e){err("[pcShim softswizzle] "+e);}'
        'try{if(Module["pcColorProbe"]&&typeof pcInstallColorProbe==="function")pcInstallColorProbe(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"colorProbe",profile:p})));}catch(e){err("[pcShim colorprobe] "+e);}'
        'try{if(Module["pcAttachmentFix"]&&typeof pcInstallAttachmentFix==="function")pcInstallAttachmentFix(device);}catch(e){err("[pcShim attachmentfix] "+e);}'
        'try{if(Module["pcTransfer"]&&typeof pcRaceTransfer==="function")pcRaceTransfer(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"transfer",profile:p})),(Module["pcCaptureOps"]||Module["pcSmooth"])?p=>{if(Module["pcCaptureOps"]||p.part<=1)Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"transferStep",profile:p}));}:null,!!Module["pcSurface"]);}catch(e){err("[pcShim transfer] "+e);}'
        'try{if(Module["pcTexPool"]&&typeof pcInstallTexPool==="function")pcInstallTexPool(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"texPool",profile:p})));}catch(e){err("[pcShim texpool] "+e);}'
        'try{if(Module["pcMipDrop"]&&typeof pcInstallMipDrop==="function")pcInstallMipDrop(device,p=>Module["print"]?.("[PCPROFILE] "+JSON.stringify({kind:"mipDrop",profile:p})));}catch(e){err("[pcShim mipdrop] "+e);}'
        'if(Module["pcQueueGuard"]){'
        'try{if(typeof pcCreatePresenter==="function")pcPresenter=pcCreatePresenter(device);if(Module["pcRetireAfterFence"]&&typeof pcCreateRetirementQueue==="function")pcRetire=pcCreateRetirementQueue(device.queue);}catch(e){err("[pcShim presenter] "+e);}}'
    )
    # Replace the existing try{if(Module.pcSoftSwizzle ... }catch(e){err('[pcShim queueguard] '+e);} block
    pat_dev = re.compile(
        r"try\{if\(Module\.pcSoftSwizzle&&typeof pcInstallSwizzle==='function'\).*?catch\(e\)\{err\('\[pcShim queueguard\] '\+e\);\}",
        re.S
    )
    if pat_dev.search(s):
        s, n = pat_dev.subn(lambda _: shim_install_block, s, count=1)
    else:
        pat_dev2 = re.compile(
            r'if\(Module\["pcQueueGuard"\]&&typeof pcInstallQueueGuard==="function"\)\{.*?err\("\[pcShim presenter\] "\+e\);\}\}',
            re.S
        )
        s, n = pat_dev2.subn(lambda _: shim_install_block, s, count=1)
    assert n == 1, "Failed to patch device-ready shim install block"

    # Also enforce mobilelimits & 256B alignment in adapter.requestDevice(desc)
    req_patch = (
        'if(Module["pcSoftSwizzle"]&&desc.requiredFeatures)desc.requiredFeatures=desc.requiredFeatures.filter(f=>f!=="texture-component-swizzle");'
        'if(desc.requiredLimits){'
        'if(Module["pcMobileLimits"]){'
        'if(desc.requiredLimits.maxDynamicUniformBuffersPerPipelineLayout>10)desc.requiredLimits.maxDynamicUniformBuffersPerPipelineLayout=10;'
        'if(desc.requiredLimits.maxDynamicStorageBuffersPerPipelineLayout>8)desc.requiredLimits.maxDynamicStorageBuffersPerPipelineLayout=8;}'
        'if(desc.requiredLimits.minUniformBufferOffsetAlignment!==undefined&&desc.requiredLimits.minUniformBufferOffsetAlignment<256)desc.requiredLimits.minUniformBufferOffsetAlignment=256;'
        'if(desc.requiredLimits.minStorageBufferOffsetAlignment!==undefined&&desc.requiredLimits.minStorageBufferOffsetAlignment<256)desc.requiredLimits.minStorageBufferOffsetAlignment=256;}'
    )
    s, n = re.subn(
        r'if\(Module\.pcSoftSwizzle&&desc\.requiredFeatures\)desc\.requiredFeatures=desc\.requiredFeatures\.filter\(f=>f!=="texture-component-swizzle"\);',
        req_patch, s, count=1
    )
    if n == 0:
        assert 'desc.requiredLimits.maxDynamicUniformBuffersPerPipelineLayout=10' in s, "Failed to patch requestDevice limits"

    # 6. Restore _emwgpuWaitAny with pcQueueGuard.afterWait() (using `function _emwgpuWaitAny(` for test_queue_guard.mjs!)
    wait_any_new = (
        'function _emwgpuWaitAny(futurePtr,futureCount,timeoutMSPtr){'
        'return Asyncify.handleAsync(async()=>{'
        'var promises=[];'
        'if(timeoutMSPtr){var timeoutMS=HEAP32[timeoutMSPtr>>2];promises.length=futureCount+1;promises[futureCount]=new Promise(resolve=>setTimeout(resolve,timeoutMS,0))}'
        'else promises.length=futureCount;'
        'for(var i=0;i<futureCount;++i){var futureId=readI53FromI64(futurePtr+i*8);if(!(futureId in WebGPU.Internals.futures))return futureId;promises[i]=WebGPU.Internals.futures[futureId]}'
        'const pcWait=pcFreezeTrack?.waitBegin(futureCount,timeoutMSPtr);'
        'let firstResolvedFuture;try{firstResolvedFuture=await Promise.race(promises);delete WebGPU.Internals.futures[firstResolvedFuture]}finally{pcFreezeTrack?.waitEnd(pcWait)}'
        'if(!timeoutMSPtr&&pcQueueGuard){const pause=pcQueueGuard.afterWait();if(pause)await pause}'
        'return firstResolvedFuture})}'
        '_emwgpuWaitAny.isAsync=true;'
    )
    s, n = re.subn(
        r'(?:var _emwgpuWaitAny=\(futurePtr,futureCount,timeoutMSPtr\)=>|function _emwgpuWaitAny\(futurePtr,futureCount,timeoutMSPtr\)\{return )Asyncify\.handleAsync\(async\(\)=>\{.*?return firstResolvedFuture\}\)\}?[;]?_emwgpuWaitAny\.isAsync=true;',
        wait_any_new, s, count=1, flags=re.S
    )
    assert n == 1, "Failed to patch _emwgpuWaitAny"

    # 7. Restore _wgpuDeviceCreateTexture with beforeTexture(desc) + texture(desc, ptr) + isAsync=true
    s, n = re.subn(
        r'WebGPU\.Internals\.jsObjectInsert\(ptr,device\.createTexture\(desc\)\);return pcQueueGuard\?\.texture\(desc,ptr\)\?\?ptr\};_wgpuDeviceCreateTexture\.isAsync=true;',
        'const create=()=>{WebGPU.Internals.jsObjectInsert(ptr,device.createTexture(desc));return pcQueueGuard?.texture(desc,ptr)??ptr};const wait=pcQueueGuard?.beforeTexture(desc);return wait?wait.then(create):create()};_wgpuDeviceCreateTexture.isAsync=true;',
        s, count=1
    )
    if n == 0:
        assert 'pcQueueGuard?.beforeTexture(desc)' in s, "Failed to patch _wgpuDeviceCreateTexture"

    # 8. Restore _wgpuRenderPassEncoderDraw & DrawIndexed with pcQueueGuard.skipDraw (using `function` for test_draw_v38.mjs!)
    s, n = re.subn(
        r'var _wgpuRenderPassEncoderDraw=\(passPtr,vertexCount,instanceCount,firstVertex,firstInstance\)=>\{firstVertex>>>=0;firstInstance>>>=0;var pass=WebGPU\.getJsObject\(passPtr\);pass\.draw\(vertexCount,instanceCount,firstVertex,firstInstance\)\};var _wgpuRenderPassEncoderDrawIndexed=\(passPtr,indexCount,instanceCount,firstIndex,baseVertex,firstInstance\)=>\{firstIndex>>>=0;firstInstance>>>=0;var pass=WebGPU\.getJsObject\(passPtr\);pass\.drawIndexed\(indexCount,instanceCount,firstIndex,baseVertex,firstInstance\)\};',
        'function _wgpuRenderPassEncoderDraw(passPtr,vertexCount,instanceCount,firstVertex,firstInstance){if(pcQueueGuard?.skipDraw(false))return;firstVertex>>>=0;firstInstance>>>=0;var pass=WebGPU.getJsObject(passPtr);pass.draw(vertexCount,instanceCount,firstVertex,firstInstance)}function _wgpuRenderPassEncoderDrawIndexed(passPtr,indexCount,instanceCount,firstIndex,baseVertex,firstInstance){if(pcQueueGuard?.skipDraw(true))return;firstIndex>>>=0;firstInstance>>>=0;var pass=WebGPU.getJsObject(passPtr);pass.drawIndexed(indexCount,instanceCount,firstIndex,baseVertex,firstInstance)}',
        s, count=1
    )
    if n == 0:
        assert 'function _wgpuRenderPassEncoderDraw(' in s and 'pcQueueGuard?.skipDraw(true)' in s, "Failed to patch draw imports"

    # 9. Restore pcQueueGuard.drain() in __asyncjs__wgr_yield_vsync as well
    s, n = re.subn(
        r'function __asyncjs__wgr_yield_vsync\(\)\{return Asyncify\.handleAsync\(async\(\)=>\{(?=if\(typeof requestAnimationFrame)',
        'function __asyncjs__wgr_yield_vsync(){return Asyncify.handleAsync(async()=>{const guardWait=pcQueueGuard?.drain();if(guardWait)await guardWait;',
        s, count=1
    )
    if n == 0:
        assert 'function __asyncjs__wgr_yield_vsync(){return pcRenderYield(true)}' in s or 'function __asyncjs__wgr_yield_vsync(){return Asyncify.handleAsync(async()=>{const guardWait=pcQueueGuard?.drain()' in s, "Failed to patch yield_vsync"

    # Keep ordinary yields off the worker macrotask queue.
    yield_helper = """function pcRenderYield(vsync) {
      return Asyncify.handleAsync(async () => {
        const start = performance.now();
        const pending = pcQueueGuard?.renderDrain();
        if (pending) await pending;
        const queueDone = performance.now();
        if (vsync && typeof requestAnimationFrame === "function") {
          await new Promise(resolve => requestAnimationFrame(resolve));
        } else {
          const browserTurn = pcPresenter?.browserTurn();
          if (browserTurn) await browserTurn;
          else await Promise.resolve();
        }
        const end = performance.now();
        pcPresenter?.addWait(queueDone - start, end - queueDone);
        const ya = globalThis.pcYieldAcc ??= {n:0,q:0,b:0};
        ya.n++; ya.q += queueDone - start; ya.b += end - queueDone;
        if (ya.n >= 200) { (typeof Module !== "undefined" && Module.print || console.log)("[Cemu] yieldstats: calls " + ya.n + " queueMsAvg " + (ya.q/ya.n).toFixed(2) + " browserMsAvg " + (ya.b/ya.n).toFixed(2)); ya.n=0; ya.q=0; ya.b=0; }
      });
    }"""
    helper_start = s.find("function pcRenderYield(vsync) {")
    if helper_start >= 0:
        helper_end = s.index("function __asyncjs__wgr_yield()", helper_start)
        s = s[:helper_start] + yield_helper + "\n" + s[helper_end:]
    for name, vsync in (("wgr_yield", "false"), ("wgr_yield_vsync", "true")):
        pattern = rf'function __asyncjs__{name}\(\)\{{return Asyncify\.handleAsync\(async\(\)=>\{{[^\n]*?\}}\)\}}(?=__asyncjs__{name}\.sig)'
        replacement = f"function __asyncjs__{name}(){{return pcRenderYield({vsync})}}"
        prefix = yield_helper + "\n" if name == "wgr_yield" else ""
        s, count = re.subn(pattern, lambda _: prefix + replacement, s, count=1)
        assert count or replacement in s, f"Missing renderer yield {name}"

    s = s.replace('const pending = pcQueueGuard?.drain();', 'const pending = pcQueueGuard?.renderDrain();')
    assert 'const pending = pcQueueGuard?.renderDrain();' in s

    s = re.sub(
        r'pcPresenter=pcCreatePresenter\(device(?:,\{maxFps:[^}]+\})?\);',
        'pcPresenter=pcCreatePresenter(device,{maxFps:Module["pcPresent30"]?30:0,probe:Module.pcFrameProbe,paceCanvas:!!Module.pcCanvasPace});',
        s,
    )

    assert s.count('function pcRenderYield(vsync) {') == 1 and 'paceCanvas:!!Module.pcCanvasPace' in s
    mjs_path.write_text(s, encoding="utf-8")
    # Syntax-check the resulting JS with node --check!
    subprocess.run(["node", "--check", str(mjs_path)], check=True)
    print(f"Synced {mjs_path.name} OK ({len(s)} bytes), node --check PASS")

if __name__ == "__main__":
    main()
