"""Probe the actual runner capabilities; never spoof adapter or report a missing GPU as success."""
import http.server, threading, json
from playwright.sync_api import sync_playwright
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.end_headers()
        self.wfile.write(b'<!doctype html><title>GPU capability probe</title>')
    def log_message(self,*args): pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright() as pw:
        browser=pw.webkit.launch(headless=True)
        page=browser.new_page()
        page.goto(f'http://127.0.0.1:{server.server_port}')
        result=page.evaluate('''async()=>{const r={ua:navigator.userAgent,webgpu:!!navigator.gpu};try{const a=await navigator.gpu?.requestAdapter();r.adapter=!!a;if(!a)return r;r.info={vendor:a.info?.vendor,architecture:a.info?.architecture};r.features=[...a.features];const d=await a.requestDevice();const t=d.createTexture({size:[32,32,6],format:'rgba8unorm',usage:23});t.createView({dimension:'2d-array'});t.destroy();await d.queue.onSubmittedWorkDone();r.smoke=true;d.destroy()}catch(e){r.error=String(e)}return r}''')
        print('WEBKIT_PROBE='+json.dumps(result),flush=True)
        browser.close()
finally:server.shutdown();server.server_close()
