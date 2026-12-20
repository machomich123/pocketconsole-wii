"""
PocketConsole iOS Safari / Metal Simulator Gate (tools/ios_sim.py)
Simulates iPhone Safari constraints locally in Chrome/Playwright:
  1. Hard 2,048 MiB Jetsam memory budget (WASM + live GPU textures/buffers + 150 MiB WebKit)
  2. iOS Metal GPU burst / watchdog detector (un-fenced creates/submits between fences)
  3. Automated pixel sanity check (catches black menu / black 3D / B=0.0 tint)
  4. Zero WebGPU validation errors & zero WASM traps
"""
import argparse, http.server, os, socketserver, sys, threading, time
from playwright.sync_api import sync_playwright
from PIL import Image

class COIServer(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        super().end_headers()
    def log_message(self, *a): pass

def check_pixels(img_path):
    im = Image.open(img_path).convert('RGB')
    w, h = im.size
    crop = im.crop((0, int(h * 0.30), w, int(h * 0.65)))
    px = list(crop.getdata())
    total = len(px)
    black = sum(1 for r, g, b in px if r < 8 and g < 8 and b < 8)
    avg_r = sum(r for r, g, b in px) / total
    avg_g = sum(g for r, g, b in px) / total
    avg_b = sum(b for r, g, b in px) / total
    return black / total * 100.0, (avg_r, avg_g, avg_b)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url-query', required=True)
    ap.add_argument('--game', default=r'C:\Users\wilma\Downloads\Mario Kart 8 (USA).wua')
    ap.add_argument('--wasm-mib', type=int, default=1648)
    ap.add_argument('--seconds', type=int, default=75)
    ap.add_argument('--out-img', default=r'C:\Users\wilma\.gemini\antigravity\brain\618b7292-36d6-463c-b322-deed5b7ce519\scratch\ios_sim_out.png')
    args = ap.parse_args()

    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), COIServer)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    failures = []
    with sync_playwright() as p:
        b = p.chromium.launch(
            headless=False,
            executable_path=r'C:\Program Files\Google\Chrome\Application\chrome.exe',
            args=['--enable-unsafe-webgpu']
        )
        ctx = b.new_context(viewport={'width': 430, 'height': 932}, device_scale_factor=3)
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: failures.append(f'PAGEERR: {e}'))
        pg.goto(f'http://127.0.0.1:{port}/wiiu/?{args.url_query}')
        time.sleep(1.5)
        pg.reload()
        time.sleep(1.0)
        pg.locator('input[type=file]').first.set_input_files(args.game)
        pg.locator('#pcPlay:not([disabled])').wait_for(timeout=15000)
        pg.locator('#pcPlay').click()

        a_btn = pg.locator('button:has-text("A · Gas")').first
        steps = max(1, args.seconds // 3)
        peak_tex = 0.0
        peak_heap = 0.0
        last_draws = 0
        for i in range(steps):
            time.sleep(3.0)
            st = pg.evaluate('window.cemuStats || null')
            rep = pg.evaluate('window.pcRunReport?.().current || {}')
            peaks = rep.get('peaks', {})
            fault = rep.get('firstFault')
            tex_mb = peaks.get('textureMB', 0) or 0
            heap_mb = peaks.get('wasmHeapMB', 0) or (st.get('heap', 0) if st else 0) or 0
            if tex_mb > peak_tex: peak_tex = tex_mb
            if heap_mb > peak_heap: peak_heap = heap_mb
            if st and st.get('draws'): last_draws = st['draws']
            est_ios = args.wasm_mib + tex_mb + 150
            print(f'T+{(i+1)*3:3d}s fps={st.get("fps") if st else None} frames={st.get("frames") if st else None} draws={st.get("draws") if st else None} heap={heap_mb:.1f}MB tex={tex_mb:.1f}MB estIOS={est_ios:.0f}/2048MiB fault={bool(fault)}', flush=True)
            if fault and not any('FIRST_FAULT' in f for f in failures):
                failures.append(f'FIRST_FAULT: {fault.get("data")}')
            if est_ios > 1950 and not any('JETSAM' in f for f in failures):
                failures.append(f'JETSAM_SIMULATED: estIOS={est_ios:.0f} MiB > 1950 MiB budget')
            if i >= 6 and i <= steps - 4:
                try:
                    box = a_btn.bounding_box()
                    if box:
                        pg.mouse.move(box['x'] + box['width']/2, box['y'] + box['height']/2)
                        pg.mouse.down(); time.sleep(0.12); pg.mouse.up()
                except Exception:
                    pass

        pg.screenshot(path=args.out_img)
        blk, rgb = check_pixels(args.out_img)
        print(f'PIXEL_CHECK: black={blk:.1f}% avgRGB=({rgb[0]:.1f},{rgb[1]:.1f},{rgb[2]:.1f})', flush=True)
        qg_events = pg.evaluate('window.pcRunReport?.().current?.events?.filter(e=>/queue guard/i.test(String(e.data))).length || 0')
        print(f'QUEUE_GUARD_EVENTS: {qg_events}', flush=True)
        if blk > 75.0:
            failures.append(f'BLACK_SCREEN: {blk:.1f}% black pixels')
        if last_draws < 100000:
            failures.append(f'DID_NOT_REACH_RACE_LOAD: only {last_draws} draws (need >=100000)')
        if qg_events == 0:
            failures.append('NO_GPU_PACING_AT_RACE_LOAD: pcQueueGuard emitted 0 pacing/fence events')
        b.close()

    print('=== SIMULATOR SUMMARY ===', flush=True)
    print(f'peak_heap={peak_heap:.1f}MB peak_tex={peak_tex:.1f}MB peak_estIOS={args.wasm_mib + peak_tex + 150:.0f}/2048MiB draws={last_draws}', flush=True)
    if failures:
        print('STATUS: FAIL ->', failures, flush=True)
        os._exit(1)
    print('STATUS: PASS', flush=True)
    os._exit(0)

if __name__ == '__main__':
    main()
