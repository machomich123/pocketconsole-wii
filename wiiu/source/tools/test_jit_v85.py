"""Mobile browser smoke test. Requires Python Playwright and Chromium with WebGPU.
Only the isolated test origin enables JIT on the bundled homebrew demo.
"""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
BASE = "http://127.0.0.1:38485/wiiu/"

def run(browser, profile, case, limits, expected):
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))

    def serve(route):
        url = route.request.url.split("?")[0]
        if not url.startswith(BASE):
            return route.abort()
        path = (ROOT / (url[len(BASE):] or "index.html")).resolve()
        if not path.is_relative_to(ROOT) or not path.is_file():
            return route.fulfill(status=404)
        headers = {"Cross-Origin-Opener-Policy":"same-origin",
                   "Cross-Origin-Embedder-Policy":"require-corp"}
        if path == ROOT / "app.js":
            js = path.read_text(encoding="utf8")
            js = js.replace("forceInterpreter:true","forceInterpreter:false")
            js = js.replace("Play pressed: 66 kB homebrew","Play pressed")
            if profile=="safe" and case!="nojit":
                # Exercise legacy gated JIT only on the isolated test origin.
                js = js.replace('const noJit = preset==="safe" || ', 'const noJit = ')
            if profile=="smooth":
                js = js.replace('name:"PocketConsole controller test"', 'name:"PocketConsole controller test",titleId:"00050000abcdef89"')
            # The demo has no Latte pipeline load. Exercise the same real
            # stability gate with the zero-pipeline homebrew threshold.
            if profile in ("safe","smooth") and case not in ("waiting","nojit"):
                js = js.replace('(smooth||preset==="safe") ? 200 : null','(smooth||preset==="safe") ? 0 : null')
            if case == "modules":
                js = js.replace("[12,768,128]", "[1,5120,8]")
            if case == "bytes":
                js = js.replace("[12,768,128]", "[100,1,8]")
            return route.fulfill(body=js, content_type="application/javascript", headers=headers)
        route.fulfill(path=path, headers=headers)

    page.route("**/*", serve)
    page.goto(BASE+"?profile="+profile+"&v=113")
    page.wait_for_function("window.pcShortReport && document.querySelector('#pcLastStage').textContent.includes('Game library loaded')")
    page.locator("#pcDemo").click(force=True)
    # Sample both safe profiles after 90 emulated frames for a heap comparison.
    frames = 90 if profile=="safe" and case in ("normal","nojit") else 13
    page.wait_for_function(f"window.cemuStats?.frames >= {frames} && JSON.parse(pcShortReport().slice(8)).submitIntervalsMs?.count > 5",timeout=90000)
    if case not in ("waiting","nojit"):
        page.wait_for_function("JSON.parse(pcShortReport().slice(8)).jit?.gate?.phase==='active'",timeout=60000)
        page.wait_for_function("(()=>{const j=JSON.parse(pcShortReport().slice(8)).jit;return j.modules>0 || j.cap==='bytes'})()",timeout=60000)
        before=page.evaluate('window.cemuStats.frames')
        page.wait_for_function(f"window.cemuStats.frames > {before}+10",timeout=60000)
    print("workers",case,len(page.workers),flush=True)
    packet = json.loads(page.evaluate("pcShortReport()")[8:])
    jit = packet["jit"]
    assert packet["v"] == "113" and not errors and not packet["firstFault"], (errors, packet["firstFault"])
    assert packet["actualConfig"]["drawdoneSync"] is False
    assert not jit["failed"], jit
    if profile=="smooth":
        if case=="waiting":
            assert packet["shaderCache"]=={"state":"waiting","writes":0,"bytes":0,"hits":0}
        else:
            page.wait_for_function("JSON.parse(pcShortReport().slice(8)).shaderCache?.state==='ready'",timeout=15000)
    if case=="waiting":
        assert jit["gate"]["phase"]=="waiting" and jit["gate"]["threshold"]==200
        assert jit["modules"]==jit["jumpPages"]==jit["funcs"]==0
        print("PASS",profile,case,jit,packet["peaks"],flush=True)
        page.close()
        return
    if case=="nojit":
        assert jit["gate"]["phase"]=="off"
        assert not packet["actualConfig"]["jit"] and not packet["actualConfig"]["loadPace"]
        assert jit["modules"] == jit["jumpPages"] == jit["jumpKiB"] == 0
        print("PASS",profile,case,packet["peaks"],flush=True)
        page.close()
        return packet["peaks"]["wasmHeapMB"]
    assert packet["actualConfig"]["jit"]
    assert jit["gate"]["phase"]=="active"
    if profile=="safe":
        assert jit["gate"]["stable"]>=3 and jit["gate"]["activeMs"]>=3000
    assert 0 < jit["jumpPages"] <= 65536 and jit["jumpKiB"] == 256+4*jit["jumpPages"], jit
    # Batch sizes depend on worker scheduling. A normal run can exhaust slots first.
    if case == "normal" and jit["cap"] == "modules":
        assert jit["modules"] == limits[0]
    else:
        assert jit["cap"] == expected, jit
    assert [jit["limits"][k] for k in ("modules","bytes","hot")] == limits
    assert jit["modules"] <= limits[0] and jit["kb"]*1024 <= limits[1]
    if case == "bytes":
        assert jit["modules"] == 0 and jit["rejected"] > 0
    else:
        assert jit["funcs"] > 0
    print("PASS",profile,case,jit,packet["peaks"],flush=True)
    page.close()
    return packet["peaks"]["wasmHeapMB"]

if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-webgpu","--use-angle=swiftshader"])
        run(browser,"smooth","waiting",None,None)
        run(browser,"smooth","normal",[12,786432,128],"open")
        run(browser,"safe","waiting",None,None)
        active=run(browser,"safe","normal",[12,786432,128],"open")
        disabled=run(browser,"safe","nojit",None,None)
        print("WASM heap delta at 90 frames (MB)",round(active-disabled,1),flush=True)
        run(browser,"safe","modules",[1,5242880,8],"modules")
        run(browser,"safe","bytes",[100,1024,8],"bytes")
        run(browser,"medium","normal",[180,9437184,4],"open")
        browser.close()
