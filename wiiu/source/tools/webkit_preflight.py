"""Check whether Playwright WebKit can start PocketConsole on this host."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from playwright.sync_api import Error, sync_playwright


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.end_headers()
        self.wfile.write(b"<!doctype html><title>PocketConsole WebKit probe</title>")

    def log_message(self, *args):
        pass


def main():
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as playwright:
                for headless in (True, False):
                    try:
                        with playwright.webkit.launch(headless=headless, timeout=15000) as browser:
                            page = browser.new_page()
                            page.goto("http://127.0.0.1:" + str(server.server_port), timeout=15000)
                            result = page.evaluate("""async () => {
                              const deadline = new Promise(resolve => setTimeout(() => resolve(null), 5000));
                              const gpu = navigator.gpu;
                              const adapter = gpu ? await Promise.race([gpu.requestAdapter(), deadline]) : null;
                              const device = adapter ? await Promise.race([adapter.requestDevice(), deadline]) : null;
                              if (device) device.destroy();
                              return {
                                gpu: !!gpu, adapter: !!adapter, device: !!device,
                                crossOriginIsolated, sharedMemory: typeof SharedArrayBuffer === 'function',
                                wasmSuspending: typeof WebAssembly.Suspending === 'function',
                                wasmPromising: typeof WebAssembly.promising === 'function',
                                userAgent: navigator.userAgent,
                              };
                            }""")
                            print(json.dumps({"headless": headless, "version": browser.version, **result}), flush=True)
                    except Error as error:
                        print(json.dumps({"headless": headless, "error": str(error).splitlines()[0]}), flush=True)
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
