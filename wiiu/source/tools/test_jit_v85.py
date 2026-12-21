"""V85 browser smoke test. Requires Python Playwright and Chromium with WebGPU.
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
            if case == "modules":
                js = js.replace("[12,768,128]", "[1,5120,8]")
            if case == "bytes":
                js = js.replace("[12,768,128]", "[100,1,8]")
            return route.fulfill(body=js, content_type="application/javascript", headers=headers)
        route.fulfill(path=path, headers=headers)

    page.route("**/*", serve)
    page.goto(BASE+"?profile="+profile+"&v=86")
    page.wait_for_function("window.pcShortReport && document.querySelector('#pcLastStage').textContent.includes('Game library loaded')")
    page.locator("#pcDemo").click(force=True)
    page.wait_for_function("window.cemuStats?.frames > 12 && JSON.parse(pcShortReport().slice(8)).submitIntervalsMs?.count > 5",timeout=90000)
    packet = json.loads(page.evaluate("pcShortReport()")[8:])
    jit = packet["jit"]
    assert packet["v"] == "86" and not errors and not packet["firstFault"], (errors, packet["firstFault"])
    assert packet["actualConfig"]["drawdoneSync"] is False
    assert not jit["failed"], jit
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
    print("PASS",profile,case,jit,packet["submitIntervalsMs"],flush=True)
    page.close()

if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-webgpu","--use-angle=swiftshader"])
        run(browser,"safe","modules",[1,5242880,8],"modules")
        run(browser,"safe","bytes",[100,1024,8],"bytes")
        run(browser,"safe","normal",[12,786432,128],"open")
        run(browser,"medium","normal",[180,9437184,4],"open")
        browser.close()
