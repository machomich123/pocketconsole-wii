"""Check the installed start URL, icons and shared-memory service worker."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from threading import Thread
from pathlib import Path
from playwright.sync_api import sync_playwright
import json
from urllib.parse import urlsplit

root=Path(__file__).resolve().parents[2]
manifest=json.loads((root/"manifest.webmanifest").read_text())
class Local(SimpleHTTPRequestHandler):
    def log_message(self,*args):
        pass
    def translate_path(self,path):
        url=urlsplit(path).path
        if url=="/coi-sw.js":
            return str(root.parent/"coi-sw.js")
        if url.startswith("/wiiu/"):
            file=(root/url[6:]).resolve()
            if file.is_relative_to(root):
                return str(file)
        return str(root/"missing-test-route")
server=ThreadingHTTPServer(("127.0.0.1",0),Local)
Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright() as pw:
        browser=pw.chromium.launch(args=["--enable-unsafe-webgpu","--use-angle=swiftshader"])
        page=browser.new_page()
        page.goto(f"http://127.0.0.1:{server.server_port}/wiiu/"+manifest["start_url"])
        page.wait_for_function("crossOriginIsolated && navigator.serviceWorker.controller && document.querySelector('#pcLastStage')?.textContent.includes('Game library loaded')",timeout=45000)
        result=page.evaluate("""async()=>{
          const m=await (await fetch(document.querySelector('[rel=manifest]').href)).json();
          const dims=[];
          for(const icon of [...m.icons,{src:document.querySelector('[rel=apple-touch-icon]').href}]){
            const img=new Image();img.src=icon.src;await img.decode();dims.push([img.naturalWidth,img.naturalHeight]);
          }
          return [dims,new URL(location).searchParams.get('profile'),navigator.serviceWorker.controller.scriptURL]
        }""")
        assert result[0]==[[192,192],[512,512],[180,180]] and result[1]=="smooth" and result[2].endswith("/coi-sw.js"),result
        print("PASS shared-memory isolation, existing service worker, manifest start and icon sizes",result)
        browser.close()
finally:
    server.shutdown()
    server.server_close()
